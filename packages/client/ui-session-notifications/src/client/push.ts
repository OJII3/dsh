/** Browser Web Push subscription lifecycle synchronized with the Host Session push service. */
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { TypertClientRemote } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-client-ui-session-notifications/remote'
import type { PushSubscriptionInput } from '../types.ts'
import type { SessionNotificationSource } from './source.ts'

/** Service Worker message announcing that its push subscription changed and pages should resync. */
export const PUSH_SUBSCRIPTION_CHANGED_EVENT = 'dsh:push-subscription-changed'

/** Stored endpoint of the last subscription accepted by the Host. */
const STORAGE_KEY = 'dsh.session-notifications.push-endpoint.v1'
/** Stored endpoints whose Host removal failed and must be retried. */
const PENDING_REMOVALS_KEY = 'dsh.session-notifications.pending-removals.v1'
/** Initial retry delay after a transient push handoff failure. */
export const PUSH_RETRY_INITIAL_MS = 1000
/** Maximum retry delay after repeated transient failures. */
export const PUSH_RETRY_MAX_MS = 60_000
/** Interval for revalidating an active Host subscription setup. */
export const PUSH_REVALIDATE_MS = 60_000
/** Maximum pending Host removals retained in browser storage. */
const MAX_PENDING_REMOVALS = 64

/** Browser Web Push support observed by the notification row. */
export type SessionPushState = 'unsupported' | 'unavailable' | 'inactive' | 'syncing' | 'active' | 'retrying' | 'error'

/** Browser push subscription state rendered beside the notification preference. */
export interface SessionPushSnapshot {
  /** Current subscription handoff state. */
  state: SessionPushState
  /** Whether this browser needs the iOS Home Screen installation hint. */
  installHint: boolean
}

/** Generated Remote methods consumed by the browser push coordinator. */
export type SessionPushRemote = TypertClientRemote['sessionPush']

/** Browser and locale access required by {@link SessionPushSync}. */
export interface SessionPushTarget {
  readonly document: Document
  readonly navigator: Omit<Navigator, 'serviceWorker'> & {
    readonly serviceWorker?: ServiceWorkerContainer
    readonly standalone?: boolean
  }
  readonly localStorage?: Storage
  readonly PushManager?: typeof PushManager
  readonly isSecureContext?: boolean
  readonly matchMedia?: Window['matchMedia']
}

/** Construction inputs for {@link SessionPushSync}. */
export interface SessionPushSyncOptions {
  /** Browser window supplying the Service Worker and storage. */
  readonly target: SessionPushTarget
  /** Local preference, permission, and notification support owner. */
  readonly source: Pick<SessionNotificationSource, 'store'>
  /** Generated Host push methods. */
  readonly remote: SessionPushRemote
  /** Active UI locale. */
  readonly currentLocale: () => string
  /** Subscribe to active locale changes; returns an unsubscribe function. */
  readonly subscribeLocale: (listener: () => void) => () => void
  /** Safe diagnostic sink for push handoff failures. */
  readonly warn?: (message: string, error?: unknown) => void
}

/** Why a local subscription could not be retained by the Host. */
type PushFailure = 'host' | 'subscribe' | 'sync' | 'unavailable'

function storageOf(target: SessionPushTarget): Storage | undefined {
  try {
    return target.localStorage
  } catch (_storageUnavailable: unknown) {
    // Browsers that block site storage keep the last endpoint in memory only.
    return undefined
  }
}

function readStoredEndpoint(storage: Storage | undefined): string | undefined {
  if (storage === undefined) return undefined
  try {
    const value = storage.getItem(STORAGE_KEY)
    return value === null || value === '' ? undefined : value
  } catch (_storageUnavailable: unknown) {
    // A refused storage read leaves reconciliation to the in-memory subscription.
    return undefined
  }
}

function writeStoredEndpoint(storage: Storage | undefined, endpoint: string | undefined): void {
  if (storage === undefined) return
  try {
    if (endpoint === undefined) storage.removeItem(STORAGE_KEY)
    else storage.setItem(STORAGE_KEY, endpoint)
  } catch (_storageUnavailable: unknown) {
    // A refused storage write retains the endpoint for this page's lifetime only.
  }
}

function readPendingRemovals(storage: Storage | undefined): string[] {
  if (storage === undefined) return []
  try {
    const raw = storage.getItem(PENDING_REMOVALS_KEY)
    if (raw === null || raw === '') return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const endpoints = parsed.filter((value): value is string => typeof value === 'string' && value !== '')
    return [...new Set(endpoints)].slice(-MAX_PENDING_REMOVALS)
  } catch (_storageUnavailable: unknown) {
    // Malformed or refused storage drops the retry list; the browser subscription still stops delivery.
    return []
  }
}

function writePendingRemovals(storage: Storage | undefined, endpoints: readonly string[]): void {
  if (storage === undefined) return
  try {
    if (endpoints.length === 0) storage.removeItem(PENDING_REMOVALS_KEY)
    else storage.setItem(PENDING_REMOVALS_KEY, JSON.stringify(endpoints.slice(-MAX_PENDING_REMOVALS)))
  } catch (_storageUnavailable: unknown) {
    // A refused storage write keeps the pending removal only for this page's lifetime.
  }
}

function addPendingRemoval(storage: Storage | undefined, endpoint: string): void {
  const pending = readPendingRemovals(storage)
  if (pending.includes(endpoint)) return
  writePendingRemovals(storage, [...pending, endpoint])
}

function removePendingRemoval(storage: Storage | undefined, endpoint: string): void {
  const pending = readPendingRemovals(storage)
  if (!pending.includes(endpoint)) return
  writePendingRemovals(storage, pending.filter(value => value !== endpoint))
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '')
}

function base64UrlDecode(value: string): Uint8Array<ArrayBuffer> | undefined {
  if (!/^[A-Za-z0-9_-]+$/u.test(value)) return undefined
  const padded = value.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(value.length / 4) * 4, '=')
  try {
    const binary = atob(padded)
    const bytes = new Uint8Array(new ArrayBuffer(binary.length))
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
    return bytes
  } catch (_invalidEncoding: unknown) {
    return undefined
  }
}

function pushSupported(target: SessionPushTarget): boolean {
  if (target.isSecureContext === false) return false
  if (target.navigator.serviceWorker === undefined) return false
  return typeof target.PushManager === 'function'
}

function installHintOf(target: SessionPushTarget): boolean {
  const navigator = target.navigator
  const userAgent = navigator.userAgent
  const iOS = /iPad|iPhone|iPod/u.test(userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  if (!iOS) return false
  if (navigator.standalone === true) return false
  return target.matchMedia?.('(display-mode: standalone)').matches !== true
}

function applicationServerKeyOf(subscription: PushSubscription): string | undefined {
  const key = subscription.options.applicationServerKey
  if (key === null) return undefined
  return base64UrlEncode(new Uint8Array(key))
}

function subscriptionInputOf(subscription: PushSubscription): PushSubscriptionInput | undefined {
  let json: PushSubscriptionJSON
  try {
    json = subscription.toJSON()
  } catch (_serializeFailed: unknown) {
    return undefined
  }
  const endpoint = json.endpoint ?? subscription.endpoint
  const keys = json.keys
  if (typeof endpoint !== 'string' || endpoint === '' || keys === undefined) return undefined
  if (typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string') return undefined
  const expirationTime = typeof json.expirationTime === 'number' ? json.expirationTime : subscription.expirationTime
  return {
    endpoint,
    expirationTime: expirationTime ?? null,
    keys: { p256dh: keys.p256dh, auth: keys.auth },
  }
}

type PushRegistration = Omit<ServiceWorkerRegistration, 'pushManager'> & { readonly pushManager?: PushManager }

async function registrationOf(target: SessionPushTarget): Promise<PushRegistration | undefined> {
  const container = target.navigator.serviceWorker
  if (container === undefined) return undefined
  const existing = await container.getRegistration()
  if (existing !== undefined) return existing
  return await container.register(
    new URL('sw.js', target.document.baseURI),
    { scope: new URL('./', target.document.baseURI).href },
  )
}

/** Owns this browser's PushManager subscription and keeps the Host's retained copy in sync. */
export class SessionPushSync {
  /** Current push handoff state read by the settings row and local delivery suppression. */
  readonly store: SnapshotStore<SessionPushSnapshot>
  private readonly storage: Storage | undefined
  private readonly supported: boolean
  private listening = false
  private disposed = false
  private running = false
  private dirty = false
  private settle: Promise<void> = Promise.resolve()
  private subscription: PushSubscription | undefined
  private publicKey: string | undefined
  private lastEndpoint: string | undefined
  private releaseListeners: (() => void) | undefined
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private revalidateTimer: ReturnType<typeof setTimeout> | undefined
  private retryDelayMs = PUSH_RETRY_INITIAL_MS

  /** @param options - browser, preference, Host remote, locale, and logging inputs. */
  constructor(private readonly options: SessionPushSyncOptions) {
    this.storage = storageOf(options.target)
    this.supported = pushSupported(options.target)
    this.store = createSnapshotStore<SessionPushSnapshot>({
      state: this.supported ? 'inactive' : 'unsupported',
      installHint: installHintOf(options.target),
    }, { flush: 'sync' })
  }

  /**
   * Attach preference, locale, visibility, network, and Service Worker listeners and start reconciliation.
   * @returns disposer detaching listeners; an active subscription stays registered with the Host.
   */
  attach(): () => void {
    if (this.disposed) return () => {}
    if (this.listening) return this.releaseListeners ?? (() => {})
    this.listening = true
    const stopSource = this.options.source.store.subscribe(() => { void this.requestReconcile() })
    const stopLocale = this.options.subscribeLocale(() => { void this.syncLocale() })
    const container = this.options.target.navigator.serviceWorker
    const onMessage = (event: MessageEvent<unknown>): void => {
      if (typeof event.data === 'object' && event.data !== null && 'type' in event.data && event.data.type === PUSH_SUBSCRIPTION_CHANGED_EVENT) {
        void this.requestReconcile()
      }
    }
    container?.addEventListener('message', onMessage)
    const shouldRefresh = (): boolean => this.needsRetry() || this.store.getSnapshot().state === 'active'
    const onVisibility = (): void => {
      if (this.options.target.document.visibilityState === 'visible' && shouldRefresh()) this.retryNow()
    }
    this.options.target.document.addEventListener('visibilitychange', onVisibility)
    const view = this.options.target.document.defaultView
    const onOnline = (): void => { if (shouldRefresh()) this.retryNow() }
    const onFocus = (): void => { if (shouldRefresh()) this.retryNow() }
    view?.addEventListener('online', onOnline)
    view?.addEventListener('focus', onFocus)
    const release = (): void => {
      if (!this.listening || this.releaseListeners !== release) return
      stopSource()
      stopLocale()
      container?.removeEventListener('message', onMessage)
      this.options.target.document.removeEventListener('visibilitychange', onVisibility)
      view?.removeEventListener('online', onOnline)
      view?.removeEventListener('focus', onFocus)
      this.clearRetry()
      this.clearRevalidate()
      this.releaseListeners = undefined
      this.listening = false
    }
    this.releaseListeners = release
    void this.requestReconcile()
    return release
  }

  /** Detach listeners and wait for an in-flight reconciliation; the Host keeps its subscription. */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.releaseListeners?.()
    this.clearRetry()
    this.clearRevalidate()
    await this.settle.catch(() => undefined)
  }

  /**
   * Synchronize the Host's stored locale when the active UI locale changes.
   * @returns after the queued reconciliation settles; failures keep the previous Host locale and retry.
   */
  async syncLocale(): Promise<void> {
    if (!this.canReconcile()) return
    await this.requestReconcile()
  }

  private isActiveState(): boolean {
    const state = this.store.getSnapshot().state
    return state === 'active' || state === 'retrying'
  }

  private canReconcile(): boolean {
    return this.listening && !this.disposed
  }

  private needsRetry(): boolean {
    const state = this.store.getSnapshot().state
    return state === 'error' || state === 'retrying' || state === 'unavailable'
      || this.retryTimer !== undefined
      || readPendingRemovals(this.storage).length > 0
  }

  private retryNow(): void {
    if (!this.canReconcile()) return
    this.clearRetry()
    this.clearRevalidate()
    void this.requestReconcile()
  }

  private clearRetry(): void {
    if (this.retryTimer !== undefined) {
      clearTimeout(this.retryTimer)
      this.retryTimer = undefined
    }
    this.retryDelayMs = PUSH_RETRY_INITIAL_MS
  }

  private clearRevalidate(): void {
    if (this.revalidateTimer === undefined) return
    clearTimeout(this.revalidateTimer)
    this.revalidateTimer = undefined
  }

  private scheduleRetry(): void {
    if (!this.canReconcile() || this.retryTimer !== undefined) return
    const delay = this.retryDelayMs
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined
      this.retryDelayMs = Math.min(this.retryDelayMs * 2, PUSH_RETRY_MAX_MS)
      if (this.canReconcile()) void this.requestReconcile()
    }, delay)
  }

  private scheduleRevalidate(): void {
    if (!this.canReconcile() || this.revalidateTimer !== undefined) return
    this.revalidateTimer = setTimeout(() => {
      this.revalidateTimer = undefined
      if (!this.canReconcile()) return
      if (this.store.getSnapshot().state === 'active') void this.requestReconcile()
    }, PUSH_REVALIDATE_MS)
  }

  private requestReconcile(): Promise<void> {
    if (!this.canReconcile()) return this.settle
    this.dirty = true
    if (this.running) return this.settle
    this.running = true
    const run = async (): Promise<void> => {
      try {
        while (this.dirty && this.canReconcile()) {
          this.dirty = false
          await this.reconcileOnce()
        }
      } catch (error: unknown) {
        this.transientFailure('unavailable', error, this.isActiveState())
      } finally {
        this.running = false
      }
    }
    this.settle = run()
    return this.settle
  }

  private async reconcileOnce(): Promise<void> {
    if (!this.canReconcile()) return
    if (!this.supported) {
      this.setState('unsupported')
      return
    }
    await this.flushPendingRemovals()
    if (!this.canReconcile()) return
    const preference = this.options.source.store.getSnapshot()
    if (!preference.supported || !preference.enabled || preference.permission !== 'granted') {
      await this.unsubscribeCurrent()
      if (!this.canReconcile()) return
      this.setState('inactive')
      return
    }
    const wasActive = this.isActiveState()
    if (!wasActive) this.setState('syncing')
    if (!this.canReconcile()) return
    const info = await this.options.remote.info()
    if (!this.canReconcile()) return
    if (!info.ok) {
      this.transientFailure('host', info.error, wasActive)
      return
    }
    if (!info.value.enabled || info.value.publicKey === null) {
      if (info.value.reason === 'disabled') {
        await this.unsubscribeCurrent()
        if (!this.canReconcile()) return
        this.setState('unavailable')
        return
      }
      this.transientFailure('host', 'The Host push service is temporarily unavailable', wasActive)
      return
    }
    let registration: PushRegistration | undefined
    try {
      registration = await registrationOf(this.options.target)
    } catch (error: unknown) {
      this.transientFailure('subscribe', error, wasActive)
      return
    }
    if (!this.canReconcile()) return
    if (registration === undefined || registration.pushManager === undefined) {
      this.transientFailure('subscribe', 'The Service Worker registration is unavailable', wasActive)
      return
    }
    let subscription = await registration.pushManager.getSubscription()
    if (!this.canReconcile()) return
    if (subscription !== null && applicationServerKeyOf(subscription) !== info.value.publicKey) {
      await this.removeLocalSubscription(subscription)
      if (!this.canReconcile()) return
      subscription = null
    }
    if (subscription === null) {
      const applicationServerKey = base64UrlDecode(info.value.publicKey)
      if (applicationServerKey === undefined) {
        this.transientFailure('host', 'The Host VAPID public key is malformed', wasActive)
        return
      }
      try {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey,
        })
      } catch (error: unknown) {
        this.transientFailure('subscribe', error, wasActive)
        return
      }
      if (!this.canReconcile()) return
    }
    const input = subscriptionInputOf(subscription)
    if (input === undefined) {
      this.transientFailure('subscribe', 'The push subscription could not be serialized', wasActive)
      return
    }
    const locale = this.options.currentLocale()
    const result = await this.options.remote.subscribe({ subscription: input, locale })
    if (!this.canReconcile()) return
    if (!result.ok) {
      const preferenceNow = this.options.source.store.getSnapshot()
      const stillWanted = preferenceNow.supported && preferenceNow.enabled && preferenceNow.permission === 'granted'
      if (!stillWanted) return
      const sameActive = this.isActiveState()
        && this.subscription?.endpoint === input.endpoint
        && this.publicKey === info.value.publicKey
      this.transientFailure('sync', result.error, sameActive)
      return
    }
    const previous = this.lastEndpoint ?? readStoredEndpoint(this.storage)
    if (previous !== undefined && previous !== input.endpoint) {
      await this.removeHostEndpoint(previous)
      if (!this.canReconcile()) return
    }
    removePendingRemoval(this.storage, input.endpoint)
    this.lastEndpoint = input.endpoint
    writeStoredEndpoint(this.storage, input.endpoint)
    this.subscription = subscription
    this.publicKey = info.value.publicKey
    this.setState('active')
    this.clearRevalidate()
    this.scheduleRevalidate()
  }

  private async flushPendingRemovals(): Promise<void> {
    const pending = readPendingRemovals(this.storage)
    if (pending.length === 0) return
    const activeEndpoint = this.subscription?.endpoint ?? this.lastEndpoint
    for (const endpoint of pending) {
      if (!this.canReconcile()) return
      if (endpoint === activeEndpoint) {
        removePendingRemoval(this.storage, endpoint)
        continue
      }
      const result = await this.options.remote.unsubscribe(endpoint)
      if (!this.canReconcile()) return
      if (result.ok || result.error.code === 'session-push/invalid-subscription') {
        removePendingRemoval(this.storage, endpoint)
      } else {
        this.warn('session-notifications: could not remove the pending push subscription', result.error)
      }
    }
  }

  private async removeHostEndpoint(endpoint: string): Promise<void> {
    const result = await this.options.remote.unsubscribe(endpoint)
    if (result.ok || result.error.code === 'session-push/invalid-subscription') {
      removePendingRemoval(this.storage, endpoint)
      return
    }
    addPendingRemoval(this.storage, endpoint)
    this.warn('session-notifications: could not remove the push subscription', result.error)
  }

  private async unsubscribeCurrent(): Promise<void> {
    const endpoints = new Set<string>()
    if (this.lastEndpoint !== undefined) endpoints.add(this.lastEndpoint)
    const stored = readStoredEndpoint(this.storage)
    if (stored !== undefined) endpoints.add(stored)
    if (this.subscription !== undefined) endpoints.add(this.subscription.endpoint)
    let subscription = this.subscription
    if (this.supported) {
      try {
        const registration = await registrationOf(this.options.target)
        const current = await registration?.pushManager?.getSubscription()
        if (current !== null && current !== undefined) {
          endpoints.add(current.endpoint)
          subscription = current
        }
      } catch (error: unknown) {
        this.warn('session-notifications: could not read the current push subscription', error)
      }
    }
    if (!this.canReconcile()) return
    if (endpoints.size === 0) {
      this.publicKey = undefined
      return
    }
    for (const endpoint of endpoints) {
      if (!this.canReconcile()) return
      await this.removeHostEndpoint(endpoint)
      if (!this.canReconcile()) return
    }
    if (subscription !== undefined) {
      try {
        await subscription.unsubscribe()
      } catch (error: unknown) {
        this.warn('session-notifications: could not unsubscribe the browser push subscription', error)
      }
    }
    if (!this.canReconcile()) return
    this.subscription = undefined
    this.publicKey = undefined
    this.lastEndpoint = undefined
    writeStoredEndpoint(this.storage, undefined)
  }

  private async removeLocalSubscription(subscription: PushSubscription): Promise<void> {
    await this.removeHostEndpoint(subscription.endpoint)
    if (!this.canReconcile()) return
    try {
      await subscription.unsubscribe()
    } catch (error: unknown) {
      this.warn('session-notifications: could not unsubscribe the stale browser push subscription', error)
    }
    if (!this.canReconcile()) return
    if (this.lastEndpoint === subscription.endpoint) this.lastEndpoint = undefined
    if (readStoredEndpoint(this.storage) === subscription.endpoint) writeStoredEndpoint(this.storage, undefined)
  }

  private setState(state: SessionPushState): void {
    if (!this.canReconcile()) return
    if (state !== 'active') this.clearRevalidate()
    if (state === 'active' || state === 'inactive' || state === 'unsupported' || state === 'unavailable') {
      this.clearRetry()
    }
    if (this.store.getSnapshot().state === state) return
    this.store.update((snapshot) => { snapshot.state = state })
  }

  private transientFailure(reason: PushFailure, error: unknown, keepActive: boolean): void {
    if (!this.canReconcile()) return
    let diagnostic = 'session-notifications: browser push subscription setup failed'
    if (reason === 'host') diagnostic = 'session-notifications: the Host rejected or failed the push subscription'
    else if (reason === 'sync') diagnostic = 'session-notifications: the Host could not update the push subscription locale'
    this.warn(diagnostic, error)
    this.clearRevalidate()
    if (reason === 'sync' && keepActive) this.setState('active')
    else if (keepActive) this.setState('retrying')
    else this.setState('error')
    this.scheduleRetry()
  }

  private warn(message: string, error?: unknown): void {
    if (this.options.warn !== undefined) {
      this.options.warn(message, error)
      return
    }
    if (error === undefined) console.warn(message)
    else console.warn(message, error)
  }
}
