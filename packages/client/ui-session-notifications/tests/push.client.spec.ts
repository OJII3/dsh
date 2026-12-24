// @vitest-environment jsdom
/** Browser PushManager subscription lifecycle, retries, Host sync, locale updates, and fallback behavior. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionPushSync, PUSH_RETRY_INITIAL_MS, PUSH_REVALIDATE_MS, PUSH_SUBSCRIPTION_CHANGED_EVENT, type SessionPushRemote, type SessionPushTarget } from '../src/client/push.ts'
import type { SessionNotificationSnapshot } from '../src/client/source.ts'
import type { SessionPushInfo, SessionPushSubscribeRequest } from '../src/types.ts'

const PENDING_REMOVALS_KEY = 'dsh.session-notifications.pending-removals.v1'
const restorers: (() => void)[] = []

async function flush(): Promise<void> {
  for (let index = 0; index < 16; index += 1) await Promise.resolve()
}

function defineProperty(target: object, key: string, value: unknown): void {
  const previous = Object.getOwnPropertyDescriptor(target, key)
  Object.defineProperty(target, key, { configurable: true, writable: true, value })
  restorers.push(() => {
    if (previous === undefined) Reflect.deleteProperty(target, key)
    else Object.defineProperty(target, key, previous)
  })
}

function notificationSnapshot(overrides: Partial<SessionNotificationSnapshot> = {}): SessionNotificationSnapshot {
  return {
    supported: true,
    permission: 'granted',
    enabled: true,
    requesting: false,
    failed: false,
    ...overrides,
  }
}

class FakeSubscription {
  endpoint: string
  expirationTime: number | null = null
  readonly options: { applicationServerKey: ArrayBuffer | null }
  unsubscribed = false
  private readonly keys: { p256dh: string; auth: string }

  constructor(endpoint = 'https://push.example.test/one', applicationServerKey = new Uint8Array([1, 2, 3]).buffer, keys = { p256dh: 'p256dh', auth: 'auth' }) {
    this.endpoint = endpoint
    this.options = { applicationServerKey }
    this.keys = keys
  }

  toJSON() {
    return { endpoint: this.endpoint, expirationTime: this.expirationTime, keys: this.keys }
  }

  async unsubscribe(): Promise<boolean> {
    this.unsubscribed = true
    return true
  }
}

class FakePushManager {
  subscription: FakeSubscription | null = null
  readonly subscribe = vi.fn(async (options: PushSubscriptionOptionsInit) => {
    if (options.userVisibleOnly !== true) throw new Error('userVisibleOnly required')
    this.subscription = new FakeSubscription()
    return this.subscription
  })
  readonly getSubscription = vi.fn(async () => this.subscription)
}

function bench(options: {
  supported?: boolean
  secure?: boolean
  info?: SessionPushInfo
  permission?: NotificationPermission
  enabled?: boolean
  userAgent?: string
  standalone?: boolean
  existing?: FakeSubscription | null
} = {}) {
  const state = createSnapshotStore(notificationSnapshot({
    permission: options.permission ?? 'granted',
    enabled: options.enabled ?? true,
  }), { flush: 'sync' })
  const pushManager = new FakePushManager()
  if (options.existing !== undefined) pushManager.subscription = options.existing
  const registration = { pushManager }
  const container = new EventTarget() as EventTarget & {
    getRegistration: () => Promise<unknown>
    register: ReturnType<typeof vi.fn>
  }
  container.getRegistration = vi.fn(async () => registration)
  container.register = vi.fn(async () => registration)
  defineProperty(window.navigator, 'serviceWorker', options.supported === false ? undefined : container)
  if (options.supported !== false) defineProperty(window, 'PushManager', function PushManager() {})
  defineProperty(window, 'isSecureContext', options.secure ?? true)
  if (options.userAgent !== undefined) defineProperty(window.navigator, 'userAgent', options.userAgent)
  if (options.standalone !== undefined) defineProperty(window.navigator, 'standalone', options.standalone)
  window.localStorage.clear()
  let locale = 'en'
  let localeListener: (() => void) | undefined
  const info = options.info ?? { enabled: true, publicKey: 'AQID' }
  const remote = {
    info: vi.fn(async (): Promise<RemoteResult<SessionPushInfo>> => ({ ok: true, value: info })),
    subscribe: vi.fn(async (_request: SessionPushSubscribeRequest): Promise<RemoteResult<void>> => ({ ok: true, value: undefined })),
    unsubscribe: vi.fn(async (_endpoint: string): Promise<RemoteResult<void>> => ({ ok: true, value: undefined })),
  }
  const warnings: string[] = []
  const warningsDetail: unknown[] = []
  const sync = new SessionPushSync({
    target: window as SessionPushTarget,
    source: { store: state },
    remote: remote as SessionPushRemote,
    currentLocale: () => locale,
    subscribeLocale: (listener) => {
      localeListener = listener
      return () => { localeListener = undefined }
    },
    warn: (message, error) => { warnings.push(message); warningsDetail.push(error) },
  })
  const detach = sync.attach()
  return {
    state, pushManager, registration, container, remote, sync, detach, warnings, warningsDetail,
    setLocale: (next: string) => { locale = next; localeListener?.() },
  }
}

afterEach(async () => {
  vi.useRealTimers()
  for (const restore of restorers.splice(0).reverse()) restore()
  window.localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('SessionPushSync', () => {
  it('subscribes with the Host VAPID key and reports active', async () => {
    const b = bench()
    await vi.waitFor(() => { expect(b.sync.store.getSnapshot().state).toBe('active') })
    expect(b.remote.info).toHaveBeenCalledOnce()
    expect(b.pushManager.subscribe).toHaveBeenCalledWith(expect.objectContaining({ userVisibleOnly: true }))
    expect(b.remote.subscribe).toHaveBeenCalledWith({
      subscription: { endpoint: 'https://push.example.test/one', expirationTime: null, keys: { p256dh: 'p256dh', auth: 'auth' } },
      locale: 'en',
    })
    expect(window.localStorage.getItem('dsh.session-notifications.push-endpoint.v1')).toBe('https://push.example.test/one')
    expect(b.warnings).toEqual([])
    b.detach()
  })

  it('unsubscribes and removes the Host subscription when the preference is disabled', async () => {
    const b = bench()
    await vi.waitFor(() => { expect(b.sync.store.getSnapshot().state).toBe('active') })
    b.state.set(notificationSnapshot({ enabled: false }))
    await vi.waitFor(() => { expect(b.sync.store.getSnapshot().state).toBe('inactive') })
    expect(b.pushManager.subscription?.unsubscribed).toBe(true)
    expect(b.remote.unsubscribe).toHaveBeenCalledWith('https://push.example.test/one')
    expect(window.localStorage.getItem('dsh.session-notifications.push-endpoint.v1')).toBeNull()
    b.detach()
  })

  it('unsubscribes when permission is revoked and auto-subscribes when it is granted', async () => {
    const b = bench({ permission: 'default' })
    await flush()
    expect(b.remote.info).not.toHaveBeenCalled()
    expect(b.sync.store.getSnapshot().state).toBe('inactive')
    b.state.set(notificationSnapshot({ permission: 'granted' }))
    await vi.waitFor(() => { expect(b.sync.store.getSnapshot().state).toBe('active') })
    b.state.set(notificationSnapshot({ permission: 'denied' }))
    await vi.waitFor(() => { expect(b.sync.store.getSnapshot().state).toBe('inactive') })
    expect(b.remote.unsubscribe).toHaveBeenCalledWith('https://push.example.test/one')
    b.detach()
  })

  it('preserves the subscription on transient info failure and retries successfully', async () => {
    const b = bench()
    await vi.waitFor(() => { expect(b.sync.store.getSnapshot().state).toBe('active') })
    const subscription = b.pushManager.subscription!
    b.remote.info.mockResolvedValueOnce({ ok: false, error: { code: 'gateway/internal', message: 'offline', details: {} } as never })
    b.setLocale('zh')
    await vi.waitFor(() => { expect(b.sync.store.getSnapshot().state).toBe('retrying') })
    expect(subscription.unsubscribed).toBe(false)
    expect(b.remote.unsubscribe).not.toHaveBeenCalled()
    expect(window.localStorage.getItem('dsh.session-notifications.push-endpoint.v1')).toBe('https://push.example.test/one')
    b.remote.info.mockResolvedValue({ ok: true, value: { enabled: true, publicKey: 'AQID' } })
    window.dispatchEvent(new Event('online'))
    await vi.waitFor(() => { expect(b.sync.store.getSnapshot().state).toBe('active') })
    expect(subscription.unsubscribed).toBe(false)
    b.detach()
  })

  it('preserves the subscription on transient Host unavailable and retries', async () => {
    const b = bench()
    await vi.waitFor(() => { expect(b.sync.store.getSnapshot().state).toBe('active') })
    const subscription = b.pushManager.subscription!
    b.remote.info.mockResolvedValueOnce({ ok: true, value: { enabled: false, publicKey: null, reason: 'unavailable' } })
    b.setLocale('zh')
    await vi.waitFor(() => { expect(b.sync.store.getSnapshot().state).toBe('retrying') })
    expect(subscription.unsubscribed).toBe(false)
    expect(b.remote.unsubscribe).not.toHaveBeenCalled()
    b.remote.info.mockResolvedValue({ ok: true, value: { enabled: true, publicKey: 'AQID' } })
    window.dispatchEvent(new Event('online'))
    await vi.waitFor(() => { expect(b.sync.store.getSnapshot().state).toBe('active') })
    b.detach()
  })

  it('unsubscribes on an authoritative disabled Host response', async () => {
    const b = bench()
    await vi.waitFor(() => { expect(b.sync.store.getSnapshot().state).toBe('active') })
    const subscription = b.pushManager.subscription!
    b.remote.info.mockResolvedValue({ ok: true, value: { enabled: false, publicKey: null, reason: 'disabled' } })
    b.setLocale('zh')
    await vi.waitFor(() => { expect(b.sync.store.getSnapshot().state).toBe('unavailable') })
    expect(subscription.unsubscribed).toBe(true)
    expect(b.remote.unsubscribe).toHaveBeenCalledWith('https://push.example.test/one')
    expect(window.localStorage.getItem('dsh.session-notifications.push-endpoint.v1')).toBeNull()
    b.detach()
  })

  it('removes the current PushManager subscription even when localStorage was cleared', async () => {
    const b = bench()
    await vi.waitFor(() => { expect(b.sync.store.getSnapshot().state).toBe('active') })
    const subscription = b.pushManager.subscription!
    window.localStorage.clear()
    b.state.set(notificationSnapshot({ enabled: false }))
    await vi.waitFor(() => { expect(b.sync.store.getSnapshot().state).toBe('inactive') })
    expect(subscription.unsubscribed).toBe(true)
    expect(b.remote.unsubscribe).toHaveBeenCalledWith('https://push.example.test/one')
    b.detach()
  })

  it('retries a failed Host removal after the browser subscription is already gone', async () => {
    const b = bench()
    await vi.waitFor(() => { expect(b.sync.store.getSnapshot().state).toBe('active') })
    const subscription = b.pushManager.subscription!
    b.remote.unsubscribe.mockResolvedValueOnce({ ok: false, error: { code: 'gateway/internal', message: 'offline', details: {} } as never })
    b.state.set(notificationSnapshot({ enabled: false }))
    await vi.waitFor(() => { expect(b.sync.store.getSnapshot().state).toBe('inactive') })
    expect(subscription.unsubscribed).toBe(true)
    expect(JSON.parse(window.localStorage.getItem(PENDING_REMOVALS_KEY) ?? '[]')).toEqual(['https://push.example.test/one'])
    b.pushManager.subscription = null
    b.remote.unsubscribe.mockResolvedValue({ ok: true, value: undefined })
    window.dispatchEvent(new Event('online'))
    await vi.waitFor(() => { expect(window.localStorage.getItem(PENDING_REMOVALS_KEY)).toBeNull() })
    expect(b.remote.unsubscribe).toHaveBeenCalledTimes(2)
    b.detach()
  })

  it('synchronizes locale changes through the reconcile queue without resubscribing', async () => {
    const b = bench()
    await vi.waitFor(() => { expect(b.sync.store.getSnapshot().state).toBe('active') })
    b.setLocale('zh')
    await vi.waitFor(() => { expect(b.remote.subscribe).toHaveBeenCalledTimes(2) })
    expect(b.remote.subscribe).toHaveBeenLastCalledWith(expect.objectContaining({ locale: 'zh' }))
    expect(b.pushManager.subscribe).toHaveBeenCalledOnce()
    b.detach()
  })

  it('serializes rapid locale changes and lets disable win over an in-flight locale sync', async () => {
    const b = bench()
    await vi.waitFor(() => { expect(b.sync.store.getSnapshot().state).toBe('active') })
    const pending = Promise.withResolvers<RemoteResult<void>>()
    b.remote.subscribe.mockImplementationOnce(() => pending.promise)
    b.setLocale('zh')
    await vi.waitFor(() => { expect(b.remote.subscribe).toHaveBeenCalledTimes(2) })
    b.setLocale('ja')
    b.state.set(notificationSnapshot({ enabled: false }))
    pending.resolve({ ok: true, value: undefined })
    await vi.waitFor(() => { expect(b.sync.store.getSnapshot().state).toBe('inactive') })
    expect(b.remote.subscribe).toHaveBeenCalledTimes(2)
    expect(b.remote.unsubscribe).toHaveBeenCalledWith('https://push.example.test/one')
    b.detach()
  })

  it('keeps active on a failed locale sync for the same subscription and retries', async () => {
    const b = bench()
    await vi.waitFor(() => { expect(b.sync.store.getSnapshot().state).toBe('active') })
    b.remote.subscribe.mockResolvedValueOnce({ ok: false, error: { code: 'session-push/storage-unavailable', message: 'no', details: {} } as never })
    b.setLocale('zh')
    await vi.waitFor(() => { expect(b.remote.subscribe).toHaveBeenCalledTimes(2) })
    expect(b.sync.store.getSnapshot().state).toBe('active')
    b.remote.subscribe.mockResolvedValue({ ok: true, value: undefined })
    window.dispatchEvent(new Event('online'))
    await vi.waitFor(() => { expect(b.remote.subscribe).toHaveBeenCalledTimes(3) })
    expect(b.remote.subscribe).toHaveBeenLastCalledWith(expect.objectContaining({ locale: 'zh' }))
    b.detach()
  })

  it('reconciles a locale change back to the previous value while a request is in flight', async () => {
    const b = bench()
    await vi.waitFor(() => { expect(b.sync.store.getSnapshot().state).toBe('active') })
    const pending = Promise.withResolvers<RemoteResult<void>>()
    b.remote.subscribe.mockImplementationOnce(() => pending.promise)
    b.setLocale('zh')
    await vi.waitFor(() => { expect(b.remote.subscribe).toHaveBeenCalledTimes(2) })
    b.setLocale('en')
    pending.resolve({ ok: true, value: undefined })
    await vi.waitFor(() => { expect(b.remote.subscribe).toHaveBeenCalledTimes(3) })
    expect(b.remote.subscribe).toHaveBeenLastCalledWith(expect.objectContaining({ locale: 'en' }))
    expect(b.sync.store.getSnapshot().state).toBe('active')
    b.detach()
  })

  it('periodically revalidates an active setup and resubscribes after the Host loses it', async () => {
    vi.useFakeTimers()
    const b = bench()
    await vi.advanceTimersByTimeAsync(0)
    expect(b.sync.store.getSnapshot().state).toBe('active')
    b.remote.info.mockClear()
    b.remote.subscribe.mockClear()
    await vi.advanceTimersByTimeAsync(PUSH_REVALIDATE_MS)
    await vi.advanceTimersByTimeAsync(0)
    expect(b.remote.info).toHaveBeenCalledOnce()
    expect(b.remote.subscribe).toHaveBeenCalledOnce()
    expect(b.sync.store.getSnapshot().state).toBe('active')
    b.detach()
  })

  it('revalidates an active setup on online, focus, and visibility return', async () => {
    vi.useFakeTimers()
    const b = bench()
    await vi.advanceTimersByTimeAsync(0)
    expect(b.sync.store.getSnapshot().state).toBe('active')
    defineProperty(document, 'visibilityState', 'visible')
    for (const trigger of [
      () => { window.dispatchEvent(new Event('online')) },
      () => { window.dispatchEvent(new Event('focus')) },
      () => { document.dispatchEvent(new Event('visibilitychange')) },
    ]) {
      const before = b.remote.info.mock.calls.length
      trigger()
      await vi.advanceTimersByTimeAsync(0)
      expect(b.remote.info.mock.calls.length).toBe(before + 1)
    }
    b.detach()
  })

  it('leaves active when revalidation reports Host unavailable and recovers on online', async () => {
    vi.useFakeTimers()
    const b = bench()
    await vi.advanceTimersByTimeAsync(0)
    expect(b.sync.store.getSnapshot().state).toBe('active')
    const subscription = b.pushManager.subscription!
    b.remote.info.mockResolvedValue({ ok: true, value: { enabled: false, publicKey: null, reason: 'unavailable' } })
    await vi.advanceTimersByTimeAsync(PUSH_REVALIDATE_MS)
    await vi.advanceTimersByTimeAsync(0)
    expect(b.sync.store.getSnapshot().state).toBe('retrying')
    expect(subscription.unsubscribed).toBe(false)
    b.remote.info.mockResolvedValue({ ok: true, value: { enabled: true, publicKey: 'AQID' } })
    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(0)
    expect(b.sync.store.getSnapshot().state).toBe('active')
    b.detach()
  })

  it('stops timers and state commits after detach, and re-attaches cleanly', async () => {
    vi.useFakeTimers()
    const b = bench()
    await vi.advanceTimersByTimeAsync(0)
    expect(b.sync.store.getSnapshot().state).toBe('active')
    const infoCalls = b.remote.info.mock.calls.length
    b.detach()
    await vi.advanceTimersByTimeAsync(PUSH_REVALIDATE_MS * 3)
    expect(b.remote.info.mock.calls.length).toBe(infoCalls)
    const detachAgain = b.sync.attach()
    await vi.advanceTimersByTimeAsync(0)
    expect(b.sync.store.getSnapshot().state).toBe('active')
    expect(b.remote.info.mock.calls.length).toBe(infoCalls + 1)
    detachAgain()
    await vi.advanceTimersByTimeAsync(PUSH_REVALIDATE_MS * 3)
    expect(b.remote.info.mock.calls.length).toBe(infoCalls + 1)
  })

  it('does not schedule retries or mutate state when detached during a reconcile', async () => {
    vi.useFakeTimers()
    const b = bench({ permission: 'default' })
    await vi.advanceTimersByTimeAsync(0)
    const pending = Promise.withResolvers<RemoteResult<SessionPushInfo>>()
    b.remote.info.mockImplementationOnce(() => pending.promise)
    b.state.set(notificationSnapshot({ permission: 'granted' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(b.remote.info).toHaveBeenCalledOnce()
    expect(b.sync.store.getSnapshot().state).toBe('syncing')
    b.detach()
    pending.resolve({ ok: false, error: { code: 'gateway/internal', message: 'offline', details: {} } as never })
    await vi.advanceTimersByTimeAsync(0)
    expect(b.sync.store.getSnapshot().state).toBe('syncing')
    const calls = b.remote.info.mock.calls.length
    await vi.advanceTimersByTimeAsync(PUSH_RETRY_INITIAL_MS * 4)
    expect(b.remote.info.mock.calls.length).toBe(calls)
    const detachAgain = b.sync.attach()
    await vi.advanceTimersByTimeAsync(0)
    expect(b.sync.store.getSnapshot().state).toBe('active')
    detachAgain()
  })

  it('replaces a subscription bound to a different Host key and removes the previous Host endpoint', async () => {
    const b = bench()
    const old = new FakeSubscription('https://push.example.test/old', new Uint8Array([9, 9]).buffer)
    b.pushManager.subscription = old
    window.localStorage.setItem('dsh.session-notifications.push-endpoint.v1', 'https://push.example.test/previous')
    await vi.waitFor(() => { expect(b.sync.store.getSnapshot().state).toBe('active') })
    expect(old.unsubscribed).toBe(true)
    expect(b.remote.unsubscribe).toHaveBeenCalledWith('https://push.example.test/old')
    expect(b.remote.unsubscribe).toHaveBeenCalledWith('https://push.example.test/previous')
    expect(b.remote.subscribe).toHaveBeenCalledWith(expect.objectContaining({
      subscription: expect.objectContaining({ endpoint: 'https://push.example.test/one' }),
    }))
    b.detach()
  })

  it('reports error and falls back when initial subscription or Host registration fails', async () => {
    const subscribeFailing = bench({ permission: 'default' })
    await flush()
    subscribeFailing.pushManager.subscribe.mockRejectedValueOnce(new Error('permission denied'))
    subscribeFailing.state.set(notificationSnapshot({ permission: 'granted' }))
    await vi.waitFor(() => { expect(subscribeFailing.sync.store.getSnapshot().state).toBe('error') })
    expect(subscribeFailing.warnings).not.toEqual([])
    subscribeFailing.detach()

    const hostFailing = bench({ permission: 'default' })
    await flush()
    hostFailing.remote.subscribe.mockResolvedValueOnce({ ok: false, error: { code: 'session-push/storage-unavailable', message: 'no', details: {} } as never })
    hostFailing.state.set(notificationSnapshot({ permission: 'granted' }))
    await vi.waitFor(() => { expect(hostFailing.sync.store.getSnapshot().state).toBe('error') })
    expect(hostFailing.pushManager.subscription?.unsubscribed).toBe(false)
    hostFailing.detach()
  })

  it('retries transient failures with bounded backoff and stops after disposal', async () => {
    vi.useFakeTimers()
    const b = bench({ permission: 'default' })
    await vi.advanceTimersByTimeAsync(0)
    b.remote.info.mockResolvedValue({ ok: false, error: { code: 'gateway/internal', message: 'offline', details: {} } as never })
    b.state.set(notificationSnapshot({ permission: 'granted' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(b.sync.store.getSnapshot().state).toBe('error')
    const calls = b.remote.info.mock.calls.length
    await vi.advanceTimersByTimeAsync(PUSH_RETRY_INITIAL_MS)
    expect(b.remote.info.mock.calls.length).toBe(calls + 1)
    await b.sync.dispose()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(b.remote.info.mock.calls.length).toBe(calls + 1)
    b.detach()
  })

  it('reports unavailable when the Host disables push and unsubscribes the browser', async () => {
    const b = bench({ info: { enabled: false, publicKey: null, reason: 'disabled' } })
    await vi.waitFor(() => { expect(b.sync.store.getSnapshot().state).toBe('unavailable') })
    expect(b.remote.subscribe).not.toHaveBeenCalled()
    expect(b.pushManager.subscribe).not.toHaveBeenCalled()
    b.detach()
  })

  it('marks insecure contexts and browsers without PushManager unsupported without Host calls', async () => {
    const insecure = bench({ secure: false })
    await flush()
    expect(insecure.sync.store.getSnapshot().state).toBe('unsupported')
    expect(insecure.remote.info).not.toHaveBeenCalled()
    insecure.detach()
    const unsupported = bench({ supported: false })
    await flush()
    expect(unsupported.sync.store.getSnapshot().state).toBe('unsupported')
    expect(unsupported.remote.info).not.toHaveBeenCalled()
    unsupported.detach()
  })

  it('shows the iOS Home Screen hint until the web app is installed', async () => {
    const browser = bench({ supported: false, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1', standalone: false })
    expect(browser.sync.store.getSnapshot().installHint).toBe(true)
    browser.detach()
    const installed = bench({ supported: false, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1', standalone: true })
    expect(installed.sync.store.getSnapshot().installHint).toBe(false)
    installed.detach()
  })

  it('resyncs on a Service Worker subscription-change message and keeps the subscription on disposal', async () => {
    const b = bench()
    await vi.waitFor(() => { expect(b.sync.store.getSnapshot().state).toBe('active') })
    b.pushManager.subscription = new FakeSubscription('https://push.example.test/rotated')
    b.container.dispatchEvent(new MessageEvent('message', { data: { type: PUSH_SUBSCRIPTION_CHANGED_EVENT } }))
    await vi.waitFor(() => { expect(b.remote.subscribe).toHaveBeenCalledTimes(2) })
    expect(b.remote.subscribe).toHaveBeenLastCalledWith(expect.objectContaining({
      subscription: expect.objectContaining({ endpoint: 'https://push.example.test/rotated' }),
    }))
    await b.sync.dispose()
    expect(b.pushManager.subscription?.unsubscribed).toBe(false)
    expect(b.remote.unsubscribe).not.toHaveBeenCalledWith('https://push.example.test/rotated')
    b.detach()
  })
})
