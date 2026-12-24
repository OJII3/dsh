/** Builds localized Web Push payloads and delivers them to retained subscriptions. */
import { createHash } from 'node:crypto'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { notificationEventCopy, type NotificationEventCopyKey } from './locales/notification.ts'
import type { PushSubscriptionRecord, PushSubscriptionStore, VapidKeys } from './push-store.ts'
import type { PushSendOptions, PushTransport } from './push-transport.ts'

/** Maximum plaintext Web Push payload accepted by the encryption implementation, in bytes. */
const MAX_PUSH_PAYLOAD_BYTES = 3993
/** Maximum UTF-8 bytes retained for a notification tag before hashing the Session identity. */
const MAX_TAG_BYTES = 128

/** One Session event that may produce a push notification. */
export type PushNotificationEvent =
  | {
    /** A turn ended in the Session. */
    readonly kind: 'turn'
    /** Whether the turn ended with an execution error. */
    readonly failed: boolean
  }
  | {
    /** The Session began waiting for user input. */
    readonly kind: 'input'
    /** Domain interaction kind, such as approval, question, or plan-review. */
    readonly interactionKind: string
  }

/** Content required to construct one localized push notification. */
export interface PushNotificationDraft {
  /** Session the notification opens. */
  readonly sessionId: SessionId
  /** Latest Session display title, or undefined when none is available. */
  readonly sessionTitle: string | undefined
  /** Event to describe in the payload body. */
  readonly event: PushNotificationEvent
}

/** Payload fields interpreted by the Service Worker push handler. */
interface PushPayload {
  readonly version: 1
  readonly sessionId: string
  readonly title: string
  readonly body: string
  readonly tag: string
}

/** Delivery limits and dependencies resolved by the Host service. */
export interface PushDeliveryOptions {
  /** Retained subscription owner; reads the current persisted file for each delivery. */
  readonly store: Pick<PushSubscriptionStore, 'list' | 'prune'>
  /** Network boundary, replaced in tests. */
  readonly transport: PushTransport
  /** Validated VAPID and request policy, or undefined while push is unavailable. */
  readonly configuration: () => {
    readonly keys: VapidKeys
    readonly subject: string
    readonly ttlSeconds: number
    readonly timeoutMs: number
  } | undefined
  /** Maximum UTF-8 bytes retained from one Session title. */
  readonly titleMaxBytes: number
  /** Safe diagnostic sink; never receives titles, payloads, endpoints, or keys. */
  readonly warn: (message: string) => void
}

/**
 * Localized body key for one interaction kind.
 * @param kind - domain interaction kind.
 * @returns shared event copy key.
 */
function interactionCopyKey(kind: string): NotificationEventCopyKey {
  switch (kind) {
    case 'approval': return 'notification.approval'
    case 'plan-review': return 'notification.planReview'
    case 'question': return 'notification.question'
    default: return 'notification.input'
  }
}

/**
 * Localized body key for a Session event.
 * @param event - event being delivered.
 * @returns shared event copy key.
 */
function eventCopyKey(event: PushNotificationEvent): NotificationEventCopyKey {
  if (event.kind === 'turn') {
    return event.failed ? 'notification.turnFailed' : 'notification.turnCompleted'
  }
  return interactionCopyKey(event.interactionKind)
}

/**
 * Truncate text to a UTF-8 byte budget without splitting code points.
 * @param text - text to truncate.
 * @param maxBytes - maximum encoded bytes retained.
 * @returns truncated prefix that fits the budget.
 */
function truncateUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return ''
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text
  let retained = ''
  let bytes = 0
  for (const character of text) {
    const size = Buffer.byteLength(character, 'utf8')
    if (bytes + size > maxBytes) break
    retained += character
    bytes += size
  }
  return retained
}

/**
 * Build a bounded notification tag for one Session identity.
 * @param sessionId - Session identity retained in the payload data.
 * @returns a tag within the tag byte budget.
 */
function tagFor(sessionId: string): string {
  const plain = `dsh-session-${sessionId}`
  if (Buffer.byteLength(plain, 'utf8') <= MAX_TAG_BYTES) return plain
  const digest = createHash('sha256').update(sessionId).digest('base64url').slice(0, 32)
  return `dsh-session-${digest}`
}

/**
 * Build the complete JSON payload for one subscription locale.
 * @param draft - Session identity, title, and event.
 * @param locale - stored browser locale.
 * @param titleMaxBytes - configured title budget.
 * @returns JSON string within the Web Push payload limit, or undefined when even the minimum payload cannot fit.
 */
function buildPayload(draft: PushNotificationDraft, locale: string, titleMaxBytes: number): string | undefined {
  const copy = notificationEventCopy(locale)
  const body = copy[eventCopyKey(draft.event)]
  const sessionId = String(draft.sessionId)
  const tag = tagFor(sessionId)
  const fallbackTitle = copy['notification.fallbackTitle']
  const titleBudget = Math.max(1, Math.min(titleMaxBytes, MAX_PUSH_PAYLOAD_BYTES))
  let titleSource = draft.sessionTitle?.trim() ?? ''
  if (titleSource === '') titleSource = fallbackTitle
  let title = truncateUtf8(titleSource, titleBudget)
  if (title === '') title = truncateUtf8(fallbackTitle, titleBudget)
  let payload: PushPayload = {
    version: 1,
    sessionId,
    title,
    body,
    tag,
  }
  let json = JSON.stringify(payload)
  while (Buffer.byteLength(json, 'utf8') > MAX_PUSH_PAYLOAD_BYTES && title.length > 0) {
    title = truncateUtf8(title, Math.max(0, Buffer.byteLength(title, 'utf8') - 8))
    payload = { ...payload, title }
    json = JSON.stringify(payload)
  }
  if (Buffer.byteLength(json, 'utf8') > MAX_PUSH_PAYLOAD_BYTES) return undefined
  return json
}

/**
 * Extract an HTTP push service status code from a transport failure.
 * @param error - thrown value from the transport.
 * @returns numeric status code when the transport exposed one.
 */
function pushStatusCode(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('statusCode' in error)) return undefined
  const status = error.statusCode
  return typeof status === 'number' && Number.isFinite(status) ? status : undefined
}

/** Delivers notification drafts to every retained subscription and prunes permanently gone endpoints. */
export class PushDelivery {
  /** @param options - store, transport, VAPID configuration, limits, and logger. */
  constructor(private readonly options: PushDeliveryOptions) {}

  /**
   * Send one Session notification draft to every subscription in its stored locale.
   * Failures for one subscription do not stop others, and dead endpoints are pruned.
   * @param draft - Session identity, title, and event.
   */
  async deliver(draft: PushNotificationDraft): Promise<void> {
    const configuration = this.options.configuration()
    if (configuration === undefined) return
    let subscriptions: readonly PushSubscriptionRecord[]
    try {
      subscriptions = await this.options.store.list()
    } catch (_subscriptionReadFailed: unknown) {
      this.options.warn('session-push: could not read stored subscriptions for delivery')
      return
    }
    if (subscriptions.length === 0) return
    const dead: string[] = []
    const sendOptions: PushSendOptions = {
      subject: configuration.subject,
      keys: configuration.keys,
      ttlSeconds: configuration.ttlSeconds,
      timeoutMs: configuration.timeoutMs,
    }
    await Promise.all(subscriptions.map(async (subscription) => {
      const json = buildPayload(draft, subscription.locale, this.options.titleMaxBytes)
      if (json === undefined) {
        this.options.warn('session-push: notification payload exceeds the Web Push size limit')
        return
      }
      try {
        await this.options.transport.send(subscription, json, sendOptions)
      } catch (error) {
        const status = pushStatusCode(error)
        if (status === 404 || status === 410) {
          dead.push(subscription.endpoint)
          return
        }
        this.options.warn(status === undefined
          ? 'session-push: push delivery failed without a push-service status code'
          : `session-push: push delivery failed with status ${String(status)}`)
      }
    }))
    if (dead.length > 0) {
      try {
        await this.options.store.prune(dead)
      } catch (_pruneFailed: unknown) {
        this.options.warn('session-push: could not persist pruned subscriptions')
      }
    }
  }
}
