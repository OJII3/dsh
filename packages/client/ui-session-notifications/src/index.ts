/**
 * Host Session notifications: tracks live turn completions and pending input
 * requests, owns persisted Web Push subscriptions and VAPID keys, and delivers
 * localized Web Push messages through the generated `sessionPush` namespace.
 * @module @deepseek-ai/dsh-client-ui-session-notifications
 */
import { basename, resolve } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { Session } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-app-boot'
import type {} from '@deepseek-ai/dsh-session-title'
import type {} from '@deepseek-ai/dsh-user-approval'
import { dshPath, expandHomePath, resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { SessionPushError } from './errors.ts'
import { PushDelivery, type PushNotificationDraft } from './push-delivery.ts'
import { PushSubscriptionStore, VapidKeyStore, invalidPushSubscriptionField, isValidPushEndpoint, isValidPushLocale, isValidVapidKeys, isValidVapidSubject, type VapidKeys } from './push-store.ts'
import { createWebPushTransport, generateVapidKeys, type PushTransport } from './push-transport.ts'
import { requestedQuestionKind } from './question-kind.ts'
import { SessionNotificationTriggers } from './triggers.ts'
import type { SessionPushInfo, SessionPushSubscribeRequest } from './types.ts'

export type * from './types.ts'
export type { SessionPushErrorCode } from './errors.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host Session notification triggers and Web Push subscription owner. */
    sessionPush: SessionPushService
  }
}

/** Default VAPID contact claimed by generated keys. */
const DEFAULT_SUBJECT = 'https://github.com/deepseek-ai/deepseek-harness'
/** Default maximum retained browser subscriptions. */
const DEFAULT_MAX_SUBSCRIPTIONS = 32
/** Default maximum UTF-8 bytes retained from a Session title in a payload. */
const DEFAULT_TITLE_MAX_BYTES = 120
/** Default push-service message retention in seconds. */
const DEFAULT_TTL_SECONDS = 86_400
/** Default per-request push-service timeout in milliseconds. */
const DEFAULT_SEND_TIMEOUT_MS = 10_000

/** Deployment policy for Host Session Web Push notifications. */
export interface Config {
  /** Accept subscriptions and deliver Web Push notifications. Defaults to true. */
  readonly enabled?: boolean
  /** VAPID contact claim; `mailto:` or `https:` URL. Defaults to the project repository URL. */
  readonly subject?: string
  /** Explicit VAPID public key override; pair with {@link privateKey}, otherwise generated and persisted. */
  readonly publicKey?: string
  /** Explicit VAPID private key override; pair with {@link publicKey}. */
  readonly privateKey?: string
  /** Directory holding VAPID keys and subscriptions. Defaults to `$DSH_HOME/state/client-ui-session-notifications`. */
  readonly storageDir?: string
  /** Maximum retained browser subscriptions. Defaults to 32. */
  readonly maxSubscriptions?: number
  /** Maximum UTF-8 bytes of a Session title included in a push payload. Defaults to 120. */
  readonly titleMaxBytes?: number
  /** Push-service message retention in seconds. Defaults to 86400. */
  readonly ttlSeconds?: number
  /** Push-service request timeout in milliseconds. Defaults to 10000. */
  readonly sendTimeoutMs?: number
}

interface ResolvedConfig {
  readonly enabled: boolean
  readonly subject: string
  readonly overrideKeys: VapidKeys | undefined
  readonly storageDir: string
  readonly maxSubscriptions: number
  readonly titleMaxBytes: number
  readonly ttlSeconds: number
  readonly sendTimeoutMs: number
}

function positiveInteger(name: string, value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new SessionPushError(`${name} must be a positive integer`, 'CONFIG_INVALID')
  }
  return value
}

function resolveConfig(ctx: Context, config: Config): ResolvedConfig {
  const enabled = config.enabled ?? true
  const subject = config.subject ?? DEFAULT_SUBJECT
  if (!isValidVapidSubject(subject)) {
    throw new SessionPushError('session-push subject must be a mailto: address or https: URL', 'CONFIG_INVALID')
  }
  if ((config.publicKey === undefined) !== (config.privateKey === undefined)) {
    throw new SessionPushError('session-push publicKey and privateKey must be configured together', 'CONFIG_INVALID')
  }
  let overrideKeys: VapidKeys | undefined
  if (config.publicKey !== undefined && config.privateKey !== undefined) {
    overrideKeys = { publicKey: config.publicKey, privateKey: config.privateKey }
    if (!isValidVapidKeys(overrideKeys)) {
      throw new SessionPushError('session-push VAPID key pair is invalid', 'CONFIG_INVALID')
    }
  }
  const profile = ctx.get('profileContext')
  const storageDir = config.storageDir === undefined
    ? dshPath({ category: 'state', dshHome: resolveDshHome(profile?.home) }, 'client-ui-session-notifications')
    : resolve(expandHomePath(config.storageDir))
  return {
    enabled,
    subject,
    overrideKeys,
    storageDir,
    maxSubscriptions: positiveInteger('maxSubscriptions', config.maxSubscriptions ?? DEFAULT_MAX_SUBSCRIPTIONS),
    titleMaxBytes: positiveInteger('titleMaxBytes', config.titleMaxBytes ?? DEFAULT_TITLE_MAX_BYTES),
    ttlSeconds: positiveInteger('ttlSeconds', config.ttlSeconds ?? DEFAULT_TTL_SECONDS),
    sendTimeoutMs: positiveInteger('sendTimeoutMs', config.sendTimeoutMs ?? DEFAULT_SEND_TIMEOUT_MS),
  }
}

/** Host Session notification triggers and Web Push subscription owner. */
export class SessionPushService extends TypertRemoteService {
  static Config: z<Config> = z.object({
    enabled: z.boolean().default(true),
    subject: z.string().min(1).default(DEFAULT_SUBJECT),
    publicKey: z.string().min(1),
    privateKey: z.string().min(1),
    storageDir: z.string().min(1),
    maxSubscriptions: z.natural().min(1).default(DEFAULT_MAX_SUBSCRIPTIONS),
    titleMaxBytes: z.natural().min(1).default(DEFAULT_TITLE_MAX_BYTES),
    ttlSeconds: z.natural().min(1).default(DEFAULT_TTL_SECONDS),
    sendTimeoutMs: z.natural().min(1).default(DEFAULT_SEND_TIMEOUT_MS),
  })

  private readonly resolved: ResolvedConfig
  private readonly subscriptions: PushSubscriptionStore
  private readonly vapid: VapidKeyStore
  private readonly delivery: PushDelivery
  private readonly triggers: SessionNotificationTriggers
  private readonly pending = new Set<Promise<void>>()
  private keys: VapidKeys | undefined
  private keyLoad: Promise<VapidKeys | undefined> | undefined
  private subscriptionsReady = false
  private subscriptionsLoad: Promise<boolean> | undefined
  private closing = false

  /**
   * @param ctx - Host context supplying sessions, events, profile location, and logging.
   * @param config - validated deployment policy.
   * @param transport - push service boundary, replaced in tests.
   */
  constructor(ctx: Context, config: Config = {}, transport: PushTransport = createWebPushTransport()) {
    super(ctx, 'sessionPush', { namespace: 'sessionPush' })
    this.resolved = resolveConfig(ctx, config)
    this.vapid = new VapidKeyStore(this.resolved.storageDir)
    this.subscriptions = new PushSubscriptionStore(this.resolved.storageDir, (message) => { this.ctx.logger.warn(message) })
    this.delivery = new PushDelivery({
      store: this.subscriptions,
      transport,
      configuration: () => {
        if (!this.resolved.enabled || this.keys === undefined || !this.subscriptionsReady) return undefined
        return {
          keys: this.keys,
          subject: this.resolved.subject,
          ttlSeconds: this.resolved.ttlSeconds,
          timeoutMs: this.resolved.sendTimeoutMs,
        }
      },
      titleMaxBytes: this.resolved.titleMaxBytes,
      warn: (message) => { this.ctx.logger.warn(message) },
    })
    this.triggers = new SessionNotificationTriggers({
      turn: (session, _turn, failed) => {
        this.deliver({ sessionId: session.id, sessionTitle: this.titleOf(session), event: { kind: 'turn', failed } })
      },
      input: (session, interactionKind) => {
        this.deliver({ sessionId: session.id, sessionTitle: this.titleOf(session), event: { kind: 'input', interactionKind } })
      },
    })
  }

  protected async [Service.init](): Promise<void> {
    this.ctx.effect(() => () => this.shutdown(), 'session-push: in-flight notifications')
    this.ctx.on('session/event', (session, event) => {
      if (event.type !== 'turn/end') return
      this.triggers.onTurnEnd(session, event.data.turn, event.data.reason.kind === 'error')
    })
    this.ctx.on('session/disposed', (session) => { this.triggers.forget(session.id) })
    this.ctx.on('approval/request', (request, next) => {
      return this.observeWaterfall(request.agent.session, 'approval', next)
    }, { prepend: true })
    this.ctx.on('user-questions/request', (request, next) => {
      const agent = request.agent
      if (agent === undefined) return next()
      return this.observeWaterfall(agent.session, requestedQuestionKind(request.questions), next)
    }, { prepend: true })
    if (this.resolved.enabled) {
      const keys = await this.ensureKeys()
      if (keys !== undefined) await this.ensureSubscriptions()
    }
  }

  /**
   * Report whether this Host can deliver Web Push and its VAPID public key.
   * @returns capability, public key, and whether push is disabled or transiently unavailable.
   */
  @Remote
  async info(): Promise<SessionPushInfo> {
    if (!this.resolved.enabled) return { enabled: false, publicKey: null, reason: 'disabled' }
    if (this.closing) return { enabled: false, publicKey: null, reason: 'unavailable' }
    const keys = await this.ensureKeys()
    if (keys === undefined || !(await this.ensureSubscriptions())) {
      return { enabled: false, publicKey: null, reason: 'unavailable' }
    }
    try {
      await this.subscriptions.list()
    } catch (_subscriptionReadError: unknown) {
      this.subscriptionsReady = false
      this.ctx.logger.warn('session-push: stored subscriptions could not be read; push notifications are unavailable')
      return { enabled: false, publicKey: null, reason: 'unavailable' }
    }
    return { enabled: true, publicKey: keys.publicKey }
  }

  /**
   * Register or refresh one browser push subscription and its notification locale.
   * @param request - validated browser subscription and active locale.
   * @throws RemoteError when push is disabled or unavailable, input is invalid, capacity is full, or storage fails.
   */
  @Remote
  async subscribe(request: SessionPushSubscribeRequest): Promise<void> {
    if (!this.resolved.enabled || this.closing) {
      throw new RemoteError('session-push/unavailable', 'Push notifications are unavailable on this Host.', {})
    }
    const keys = await this.ensureKeys()
    if (keys === undefined || !(await this.ensureSubscriptions())) {
      throw new RemoteError('session-push/unavailable', 'Push notifications are unavailable on this Host.', {})
    }
    const field = invalidPushSubscriptionField(request.subscription)
    if (field !== undefined) {
      throw new RemoteError('session-push/invalid-subscription', `Push subscription ${field} is invalid.`, { field })
    }
    if (!isValidPushLocale(request.locale)) {
      throw new RemoteError('session-push/invalid-subscription', 'Push subscription locale is invalid.', { field: 'locale' })
    }
    try {
      await this.subscriptions.upsert(request.subscription, request.locale, this.resolved.maxSubscriptions, Date.now())
    } catch (error) {
      if (error instanceof SessionPushError && error.code === 'STORAGE_UNAVAILABLE') this.subscriptionsReady = false
      throw this.remoteError(error)
    }
  }

  /**
   * Remove one browser subscription so this device no longer receives push notifications, even while push is disabled.
   * @param endpoint - validated subscription endpoint previously registered by the browser.
   * @throws RemoteError when the endpoint is invalid or storage fails.
   */
  @Remote
  async unsubscribe(endpoint: string): Promise<void> {
    if (this.closing) {
      throw new RemoteError('session-push/unavailable', 'Push notifications are unavailable on this Host.', {})
    }
    if (!isValidPushEndpoint(endpoint)) {
      throw new RemoteError('session-push/invalid-subscription', 'Push subscription endpoint is invalid.', { field: 'endpoint' })
    }
    try {
      await this.subscriptions.remove(endpoint)
    } catch (error) {
      throw this.remoteError(error)
    }
  }

  private async ensureKeys(): Promise<VapidKeys | undefined> {
    if (!this.resolved.enabled) return undefined
    if (this.keys !== undefined) return this.keys
    if (this.resolved.overrideKeys !== undefined) {
      this.keys = this.resolved.overrideKeys
      return this.keys
    }
    if (this.keyLoad === undefined) {
      const attempt = (async () => {
        try {
          const keys = await this.vapid.loadOrCreate(generateVapidKeys)
          this.keys = keys
          return keys
        } catch (_keyStorageError: unknown) {
          this.ctx.logger.warn('session-push: VAPID key storage is unavailable; push notifications are disabled')
          return undefined
        }
      })()
      this.keyLoad = attempt
      void attempt.finally(() => {
        if (this.keyLoad === attempt) this.keyLoad = undefined
      })
    }
    return this.keyLoad
  }

  private ensureSubscriptions(): Promise<boolean> {
    if (!this.resolved.enabled) return Promise.resolve(false)
    if (this.subscriptionsReady) return Promise.resolve(true)
    if (this.subscriptionsLoad === undefined) {
      const attempt = (async () => {
        try {
          await this.subscriptions.load()
          this.subscriptionsReady = true
          return true
        } catch (_subscriptionStorageError: unknown) {
          this.ctx.logger.warn('session-push: stored subscriptions are unavailable; push notifications are disabled')
          return false
        }
      })()
      this.subscriptionsLoad = attempt
      void attempt.finally(() => {
        if (this.subscriptionsLoad === attempt) this.subscriptionsLoad = undefined
      })
    }
    return this.subscriptionsLoad
  }

  private titleOf(session: Session): string | undefined {
    const service = this.ctx.get('sessionTitle')
    const title = service?.get(session)?.title
    if (title !== undefined && title.trim() !== '') return title
    const cwd = session.header.cwd
    if (cwd !== undefined && cwd !== '') {
      const base = basename(cwd)
      if (base !== '') return base
    }
    return undefined
  }

  private observeWaterfall<T>(session: Session, interactionKind: string, next: () => Promise<T>): Promise<T> {
    const settle = this.triggers.observeInput(session, interactionKind)
    try {
      return Promise.resolve(next()).finally(settle)
    } catch (error) {
      settle()
      throw error
    }
  }

  private deliver(draft: PushNotificationDraft): void {
    if (this.closing || !this.resolved.enabled) return
    const task = (async () => {
      const keys = await this.ensureKeys()
      if (keys === undefined || !(await this.ensureSubscriptions())) return
      try {
        await this.subscriptions.list()
      } catch (_subscriptionReadError: unknown) {
        this.subscriptionsReady = false
        this.ctx.logger.warn('session-push: could not read stored subscriptions for delivery')
        return
      }
      await this.delivery.deliver(draft)
    })().catch((error: unknown) => {
      this.ctx.logger.warn(`session-push: delivery failed (${error instanceof Error ? error.name : 'unknown'})`)
    })
    const tracked = task.finally(() => { this.pending.delete(tracked) })
    this.pending.add(tracked)
  }

  private async shutdown(): Promise<void> {
    this.closing = true
    await Promise.allSettled([...this.pending])
  }

  private remoteError(error: unknown): RemoteError {
    if (error instanceof SessionPushError) {
      if (error.code === 'SUBSCRIPTION_LIMIT') {
        return new RemoteError('session-push/subscription-limit', error.message, { max: this.resolved.maxSubscriptions }, { cause: error })
      }
      if (error.code === 'STORAGE_UNAVAILABLE') {
        return new RemoteError('session-push/storage-unavailable', 'Push subscription storage is unavailable.', {}, { cause: error })
      }
    }
    return new RemoteError('session-push/unavailable', 'Push notifications are unavailable on this Host.', {}, { cause: error })
  }
}

export default SessionPushService
