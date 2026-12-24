// @vitest-environment jsdom
/** Browser permission, preference, and notification delivery behavior. */
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionNotificationSource } from '../src/client/source.ts'

const sessionId = SessionId('session-1')
const restorers: (() => void)[] = []

function defineProperty(target: object, key: string, value: unknown): void {
  const previous = Object.getOwnPropertyDescriptor(target, key)
  Object.defineProperty(target, key, { configurable: true, writable: true, value })
  restorers.push(() => {
    if (previous === undefined) Reflect.deleteProperty(target, key)
    else Object.defineProperty(target, key, previous)
  })
}

function fakeNotifications(initial: NotificationPermission = 'default') {
  const instances: FakeNotification[] = []
  class FakeNotification {
    static permission: NotificationPermission = initial
    static requestPermission = vi.fn(async (): Promise<NotificationPermission> => FakeNotification.permission)
    readonly title: string
    readonly options: NotificationOptions
    onclick: (() => void) | null = null
    close = vi.fn()

    constructor(title: string, options: NotificationOptions = {}) {
      this.title = title
      this.options = options
      instances.push(this)
    }
  }
  vi.stubGlobal('Notification', FakeNotification)
  return { FakeNotification, instances }
}

function fakeWorker(registration?: unknown) {
  const showNotification = vi.fn(async () => {})
  const getRegistration = vi.fn(async () => registration ?? { showNotification })
  defineProperty(window.navigator, 'serviceWorker', {
    getRegistration,
  })
  return { showNotification, getRegistration }
}

function fakePermissions() {
  const status = new EventTarget()
  const query = vi.fn(async () => status)
  defineProperty(window.navigator, 'permissions', { query })
  return { status, query }
}

function defineAccessor(target: object, key: string, get: () => unknown): void {
  const previous = Object.getOwnPropertyDescriptor(target, key)
  Object.defineProperty(target, key, { configurable: true, get })
  restorers.push(() => {
    if (previous === undefined) Reflect.deleteProperty(target, key)
    else Object.defineProperty(target, key, previous)
  })
}

afterEach(() => {
  for (const restore of restorers.splice(0).reverse()) restore()
  window.localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('SessionNotificationSource', () => {
  it('shows a granted notification through the service worker and opens no page notification', async () => {
    const { FakeNotification, instances } = fakeNotifications('granted')
    const worker = fakeWorker()
    const source = new SessionNotificationSource(window)
    expect(source.store.getSnapshot()).toEqual({
      supported: true, permission: 'granted', enabled: true, requesting: false, failed: false,
    })
    source.notify({ sessionId, title: 'Session title', body: 'Turn finished' })
    await vi.waitFor(() => { expect(worker.showNotification).toHaveBeenCalledOnce() })
    expect(worker.showNotification).toHaveBeenCalledWith('Session title', expect.objectContaining({
      body: 'Turn finished',
      tag: `dsh-session-${sessionId}`,
      renotify: true,
      data: { sessionId },
    }))
    expect(instances).toHaveLength(0)
    expect(FakeNotification.permission).toBe('granted')
    await source.dispose()
  })

  it('requests permission on enable and respects a disabled stored preference', async () => {
    const { FakeNotification } = fakeNotifications('default')
    fakeWorker()
    FakeNotification.requestPermission = vi.fn(async () => {
      FakeNotification.permission = 'granted'
      return 'granted'
    })
    const source = new SessionNotificationSource(window)
    expect(source.store.getSnapshot()).toMatchObject({ permission: 'default', enabled: true })
    await source.setEnabled(true)
    expect(FakeNotification.requestPermission).toHaveBeenCalledOnce()
    expect(source.store.getSnapshot()).toMatchObject({ permission: 'granted', enabled: true, requesting: false, failed: false })
    expect(window.localStorage.getItem('dsh.session-notifications.enabled.v1')).toBe('1')
    await source.setEnabled(false)
    expect(source.store.getSnapshot().enabled).toBe(false)
    expect(window.localStorage.getItem('dsh.session-notifications.enabled.v1')).toBe('0')
    source.notify({ sessionId, title: 'Title', body: 'Body' })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(source.store.getSnapshot().failed).toBe(false)
    await source.dispose()
  })

  it('starts disabled when the stored preference is off', async () => {
    fakeNotifications('granted')
    const worker = fakeWorker()
    window.localStorage.setItem('dsh.session-notifications.enabled.v1', '0')
    const source = new SessionNotificationSource(window)
    expect(source.store.getSnapshot()).toMatchObject({ permission: 'granted', enabled: false })
    source.notify({ sessionId, title: 'Title', body: 'Body' })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(worker.showNotification).not.toHaveBeenCalled()
    await source.setEnabled(true)
    expect(source.store.getSnapshot().enabled).toBe(true)
    expect(window.localStorage.getItem('dsh.session-notifications.enabled.v1')).toBe('1')
    await source.dispose()
  })

  it('does not request when the browser already denied notifications', async () => {
    const { FakeNotification } = fakeNotifications('denied')
    const worker = fakeWorker()
    const source = new SessionNotificationSource(window)
    await source.setEnabled(true)
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled()
    source.notify({ sessionId, title: 'Title', body: 'Body' })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(worker.showNotification).not.toHaveBeenCalled()
    await source.dispose()
  })

  it('stores a rejected permission request as a failure', async () => {
    const { FakeNotification } = fakeNotifications('default')
    fakeWorker()
    FakeNotification.requestPermission = vi.fn(async () => { throw new Error('permission prompt failed') })
    const source = new SessionNotificationSource(window)
    await source.setEnabled(true)
    expect(source.store.getSnapshot()).toMatchObject({ requesting: false, failed: true, permission: 'default' })
    await source.dispose()
  })

  it('falls back to a page notification and opens the Session on click', async () => {
    const { instances } = fakeNotifications('granted')
    defineProperty(window.navigator, 'serviceWorker', undefined)
    const openSession = vi.fn()
    const focus = vi.spyOn(window, 'focus').mockImplementation(() => {})
    const source = new SessionNotificationSource(window, openSession)
    source.notify({ sessionId, title: 'Session title', body: 'Input needed' })
    await vi.waitFor(() => { expect(instances).toHaveLength(1) })
    expect(instances[0]!.title).toBe('Session title')
    expect(instances[0]!.options.body).toBe('Input needed')
    instances[0]!.onclick?.()
    expect(focus).toHaveBeenCalledOnce()
    expect(instances[0]!.close).toHaveBeenCalledOnce()
    expect(openSession).toHaveBeenCalledWith(sessionId)
    await source.dispose()
  })

  it('falls back to a page notification when worker lookup rejects', async () => {
    const { instances } = fakeNotifications('granted')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    defineProperty(window.navigator, 'serviceWorker', {
      getRegistration: vi.fn(async () => { throw new Error('no worker') }),
    })
    const source = new SessionNotificationSource(window)
    source.notify({ sessionId, title: 'Session title', body: 'Turn failed' })
    await vi.waitFor(() => { expect(instances).toHaveLength(1) })
    expect(warn).not.toHaveBeenCalled()
    await source.dispose()
  })

  it('tracks browser permission changes until disposal', async () => {
    const { FakeNotification } = fakeNotifications('default')
    const permissions = fakePermissions()
    const source = new SessionNotificationSource(window)
    await vi.waitFor(() => { expect(permissions.query).toHaveBeenCalledOnce() })
    FakeNotification.permission = 'denied'
    permissions.status.dispatchEvent(new Event('change'))
    expect(source.store.getSnapshot().permission).toBe('denied')
    await source.dispose()
    FakeNotification.permission = 'granted'
    permissions.status.dispatchEvent(new Event('change'))
    expect(source.store.getSnapshot().permission).toBe('denied')
  })

  it('reports unsupported pages without throwing', async () => {
    defineProperty(window, 'Notification', undefined)
    const source = new SessionNotificationSource(window)
    expect(source.store.getSnapshot()).toMatchObject({ supported: false, permission: 'unsupported' })
    expect(() => { source.notify({ sessionId, title: 'Title', body: 'Body' }) }).not.toThrow()
    await source.setEnabled(true)
    await source.dispose()
  })

  it('keeps working when site storage is inaccessible or refuses reads and writes', async () => {
    fakeNotifications('granted')
    fakeWorker()
    defineAccessor(window, 'localStorage', () => { throw new Error('storage blocked') })
    const inaccessible = new SessionNotificationSource(window)
    expect(inaccessible.store.getSnapshot().enabled).toBe(true)
    await inaccessible.setEnabled(false)
    expect(inaccessible.store.getSnapshot().enabled).toBe(false)
    await inaccessible.dispose()

    defineAccessor(window, 'localStorage', () => ({
      getItem: () => { throw new Error('read blocked') },
      setItem: () => { throw new Error('write blocked') },
    }))
    const refusing = new SessionNotificationSource(window)
    expect(refusing.store.getSnapshot().enabled).toBe(true)
    await refusing.setEnabled(false)
    expect(refusing.store.getSnapshot().enabled).toBe(false)
    await refusing.dispose()
  })

  it('notifies without an explicit click callback and ignores a repeated disposal', async () => {
    const { instances } = fakeNotifications('granted')
    defineProperty(window.navigator, 'serviceWorker', undefined)
    const source = new SessionNotificationSource(window)
    source.notify({ sessionId, title: 'Title', body: 'Body' })
    await vi.waitFor(() => { expect(instances).toHaveLength(1) })
    expect(() => { instances[0]!.onclick?.() }).not.toThrow()
    await source.dispose()
    await source.dispose()
    await source.setEnabled(false)
    source.notify({ sessionId, title: 'Title', body: 'Body' })
  })

  it('does not update permission state when disposed during a permission request', async () => {
    const { FakeNotification } = fakeNotifications('default')
    fakeWorker()
    const gate = Promise.withResolvers<NotificationPermission>()
    FakeNotification.requestPermission = vi.fn(() => gate.promise)
    const source = new SessionNotificationSource(window)
    const enabling = source.setEnabled(true)
    expect(source.store.getSnapshot().requesting).toBe(true)
    await source.dispose()
    gate.resolve('granted')
    await enabling
    expect(source.store.getSnapshot()).toMatchObject({ permission: 'default', requesting: true })
  })

  it('does not update failure state when a pending permission request rejects after disposal', async () => {
    const { FakeNotification } = fakeNotifications('default')
    fakeWorker()
    const gate = Promise.withResolvers<NotificationPermission>()
    FakeNotification.requestPermission = vi.fn(() => gate.promise)
    const source = new SessionNotificationSource(window)
    const enabling = source.setEnabled(true)
    await source.dispose()
    gate.reject(new Error('request aborted'))
    await enabling
    expect(source.store.getSnapshot()).toMatchObject({ permission: 'default', requesting: true, failed: false })
  })

  it('keeps the preference off when the browser denies the permission request', async () => {
    const { FakeNotification } = fakeNotifications('default')
    const worker = fakeWorker()
    FakeNotification.requestPermission = vi.fn(async (): Promise<NotificationPermission> => 'denied')
    const source = new SessionNotificationSource(window)
    await source.setEnabled(true)
    expect(source.store.getSnapshot()).toMatchObject({ permission: 'denied', requesting: false, failed: false })
    source.notify({ sessionId, title: 'Title', body: 'Body' })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(worker.showNotification).not.toHaveBeenCalled()
    await source.dispose()
  })

  it('ignores permission query rejection and resolution after disposal', async () => {
    fakeNotifications('granted')
    defineProperty(window.navigator, 'permissions', {
      query: vi.fn(async () => { throw new Error('permissions unavailable') }),
    })
    const rejected = new SessionNotificationSource(window)
    await new Promise(resolve => setTimeout(resolve, 0))
    await rejected.dispose()

    const pending = Promise.withResolvers<EventTarget>()
    defineProperty(window.navigator, 'permissions', { query: vi.fn(() => pending.promise) })
    const disposed = new SessionNotificationSource(window)
    await disposed.dispose()
    pending.resolve(new EventTarget())
    await new Promise(resolve => setTimeout(resolve, 0))
  })

  it('stops reacting to permission changes after disposal and falls back when the API disappears', async () => {
    const { FakeNotification } = fakeNotifications('default')
    const listeners = new Set<() => void>()
    const status = {
      addEventListener: (_type: string, listener: () => void) => { listeners.add(listener) },
      removeEventListener: () => {},
    }
    defineProperty(window.navigator, 'permissions', {
      query: vi.fn(async () => status),
    })
    const source = new SessionNotificationSource(window)
    await vi.waitFor(() => { expect(listeners.size).toBe(1) })
    await source.dispose()
    for (const listener of listeners) listener()
    expect(source.store.getSnapshot().permission).toBe('default')

    const live = fakePermissions()
    const active = new SessionNotificationSource(window)
    await vi.waitFor(() => { expect(live.query).toHaveBeenCalled() })
    defineProperty(window, 'Notification', undefined)
    live.status.dispatchEvent(new Event('change'))
    expect(active.store.getSnapshot().permission).toBe('unsupported')
    FakeNotification.permission = 'denied'
    await active.dispose()
  })

  it('falls back to a page notification when no worker registration exists', async () => {
    const { instances } = fakeNotifications('granted')
    defineProperty(window.navigator, 'serviceWorker', {
      getRegistration: vi.fn(async () => undefined),
    })
    const source = new SessionNotificationSource(window)
    source.notify({ sessionId, title: 'Title', body: 'Body' })
    await vi.waitFor(() => { expect(instances).toHaveLength(1) })
    await source.dispose()
  })

  it('returns without a page notification when the API disappears after construction', async () => {
    fakeNotifications('granted')
    defineProperty(window.navigator, 'serviceWorker', undefined)
    const source = new SessionNotificationSource(window)
    defineProperty(window, 'Notification', undefined)
    source.notify({ sessionId, title: 'Title', body: 'Body' })
    await new Promise(resolve => setTimeout(resolve, 0))
    await source.dispose()
  })

  it('reports a page notification failure without rejecting', async () => {
    class ThrowingNotification {
      static permission: NotificationPermission = 'granted'
      static requestPermission = vi.fn(async (): Promise<NotificationPermission> => 'granted')
      constructor() {
        throw new Error('platform refused notification')
      }
    }
    vi.stubGlobal('Notification', ThrowingNotification)
    defineProperty(window.navigator, 'serviceWorker', undefined)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const source = new SessionNotificationSource(window)
    source.notify({ sessionId, title: 'Title', body: 'Body' })
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledOnce() })
    await source.dispose()
  })
})
