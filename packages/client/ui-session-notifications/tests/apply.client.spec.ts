// @vitest-environment jsdom
/** Plugin wiring: Settings row, status-driven delivery, notification clicks, and carrier opt-out. */
import { Context } from '@deepseek-ai/cordis'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionPendingInteraction } from '@deepseek-ai/dsh-client-ui-session/client'
import type { SessionStatus, SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'
import { NOTIFICATION_OPEN_EVENT } from '../src/client/clicks.ts'
import { en } from '../src/client/locales.ts'
import { apply as hostApply } from '../src/index.ts'

const first = SessionId('first')
const untitled = SessionId('untitled')
const unlisted = SessionId('unlisted')
const roots: Context[] = []
const restorers: (() => void)[] = []

function defineProperty(target: object, key: string, value: unknown): void {
  const previous = Object.getOwnPropertyDescriptor(target, key)
  Object.defineProperty(target, key, { configurable: true, writable: true, value })
  restorers.push(() => {
    if (previous === undefined) Reflect.deleteProperty(target, key)
    else Object.defineProperty(target, key, previous)
  })
}

function row(id: SessionId, title: string) {
  return {
    id, title, displayTitle: title, running: false, retainedBy: {}, blank: false, updatedAt: 1,
  }
}

function statusOf(completedTurn: number, value: Partial<SessionStatus> = {}): SessionStatus {
  return {
    running: undefined,
    pendingInteraction: undefined,
    completedTurn,
    completionUnread: false,
    completionFailed: false,
    ...value,
  }
}

function pending(key: string, kind: string): SessionPendingInteraction {
  return { key, kind, sessionId: first } as SessionPendingInteraction
}

function bench(options: { supported?: boolean } = {}) {
  const supported = options.supported ?? true
  const instances: FakeNotification[] = []
  class FakeNotification {
    static permission: NotificationPermission = supported ? 'granted' : 'denied'
    static requestPermission = vi.fn(async (): Promise<NotificationPermission> => FakeNotification.permission)
    readonly title: string
    readonly options: NotificationOptions
    onclick: (() => void) | null = null
    close = vi.fn()

    constructor(title: string, notificationOptions: NotificationOptions = {}) {
      this.title = title
      this.options = notificationOptions
      instances.push(this)
    }
  }
  vi.stubGlobal('Notification', supported ? FakeNotification : undefined)
  const showNotification = vi.fn(async () => {})
  const worker = new EventTarget() as EventTarget & { getRegistration: () => Promise<unknown> }
  worker.getRegistration = vi.fn(async () => ({ showNotification }))
  defineProperty(window.navigator, 'serviceWorker', worker)
  window.localStorage.clear()

  const ctx = new Context()
  roots.push(ctx)
  const list = createSnapshotStore<SessionListState>({
    ids: [first, untitled],
    byId: { [first]: row(first, 'First session'), [untitled]: row(untitled, '') },
    phase: 'ready',
    projectionsBySession: {},
  }, { flush: 'sync' })
  ctx.provide('sessions', { list, binding: () => undefined } as never)
  const statusStore = createSnapshotStore<SessionStatusSnapshot>(new Map([
    [first, statusOf(1)],
    [untitled, statusOf(1)],
    [unlisted, statusOf(1)],
  ]), { flush: 'sync' })
  const readyStore = createSnapshotStore(true, { flush: 'sync' })
  const status = {
    getSnapshot: () => statusStore.getSnapshot(),
    subscribe: (listener: () => void) => statusStore.subscribe(listener),
    readingReady: readyStore,
  }
  ctx.provide('uiSession', { sessionStatus: status } as never)
  const openSession = vi.fn()
  ctx.provide('uiWorkspace', { openSession } as never)
  const t = vi.fn((key: string) => (en as Record<string, string>)[key] ?? key)
  const register = vi.fn(() => () => {})
  const localeRegister = vi.fn(() => () => {})
  ctx.provide('locale', { register: localeRegister, bind: vi.fn(() => t) } as never)
  const registrations: { options: Record<string, unknown>; component: unknown }[] = []
  const slotsInject = vi.fn((_name: string, factory: () => (() => void)) => factory())
  ctx.provide('slots', {
    register: (slotOptions: Record<string, unknown>, component: unknown) => {
      registrations.push({ options: slotOptions, component })
      return register()
    },
    inject: slotsInject,
  } as never)
  return {
    ctx, statusStore, readyStore, openSession, t, registrations, slotsInject,
    localeRegister, showNotification, worker, instances, FakeNotification,
  }
}

afterEach(async () => {
  for (const ctx of roots.splice(0)) await ctx.fiber.dispose()
  for (const restore of restorers.splice(0).reverse()) restore()
  window.localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('ui-session-notifications apply', () => {
  it('keeps the Host entry inert and declares its browser dependencies', () => {
    expect(() => { hostApply() }).not.toThrow()
    expect(inject).toEqual(['sessions', 'slots', 'locale', 'uiSession', 'uiSession:sessionStatus', 'uiWorkspace'])
  })

  it('registers the Settings row and notifies for turns, failures, and every input request kind', async () => {
    const b = bench()
    apply(b.ctx)
    expect(b.localeRegister).toHaveBeenCalledWith('sessionNotifications', expect.objectContaining({ en }))
    expect(b.slotsInject).toHaveBeenCalledWith('settings.general.group.notifications.item', expect.any(Function))
    expect(b.registrations).toHaveLength(1)
    const registration = b.registrations[0]!
    expect(registration.options).toMatchObject({
      name: 'settings.general.group.notifications.item',
      id: 'session-notifications',
      order: 0,
      locale: 'sessionNotifications',
    })
    const face = (registration.options.inject as () => {
      hooks: { notifications: { getSnapshot: () => { enabled: boolean } } }
      setEnabled: (enabled: boolean) => Promise<void>
    })()
    await face.setEnabled(false)
    expect(face.hooks.notifications.getSnapshot().enabled).toBe(false)
    await face.setEnabled(true)
    expect(face.hooks.notifications.getSnapshot().enabled).toBe(true)

    b.statusStore.set(new Map([
      [first, statusOf(2)],
      [untitled, statusOf(1)],
      [unlisted, statusOf(1)],
    ]))
    await vi.waitFor(() => {
      expect(b.showNotification).toHaveBeenCalledWith('First session', expect.objectContaining({
        body: en['notification.turnCompleted'],
      }))
    })
    b.statusStore.set(new Map([
      [first, statusOf(3, { completionFailed: true })],
      [untitled, statusOf(2)],
      [unlisted, statusOf(2)],
    ]))
    await vi.waitFor(() => {
      expect(b.showNotification).toHaveBeenCalledWith('First session', expect.objectContaining({
        body: en['notification.turnFailed'],
      }))
      expect(b.showNotification).toHaveBeenCalledWith(en['notification.fallbackTitle'], expect.objectContaining({
        body: en['notification.turnCompleted'],
      }))
    })
    b.statusStore.set(new Map([
      [first, statusOf(3, { pendingInteraction: pending('approval:1', 'approval') })],
      [untitled, statusOf(2)],
      [unlisted, statusOf(2)],
    ]))
    for (const [key, kind, body] of [
      ['question:2', 'question', en['notification.question']],
      ['plan:3', 'plan-review', en['notification.planReview']],
      ['custom:4', 'custom', en['notification.input']],
    ] as const) {
      b.statusStore.set(new Map([
        [first, statusOf(3, { pendingInteraction: pending(key, kind) })],
        [untitled, statusOf(2)],
        [unlisted, statusOf(2)],
      ]))
      await vi.waitFor(() => {
        expect(b.showNotification).toHaveBeenCalledWith('First session', expect.objectContaining({ body }))
      })
    }
  })

  it('opens the Session from a notification message and reports navigation failures', async () => {
    const b = bench()
    apply(b.ctx)
    b.worker.dispatchEvent(new MessageEvent('message', { data: {
      type: NOTIFICATION_OPEN_EVENT, sessionId: first,
    } }))
    expect(b.openSession).toHaveBeenCalledExactlyOnceWith(first)

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    b.openSession.mockImplementation(() => { throw new Error('navigation unavailable') })
    b.worker.dispatchEvent(new MessageEvent('message', { data: {
      type: NOTIFICATION_OPEN_EVENT, sessionId: untitled,
    } }))
    expect(warn).toHaveBeenCalledOnce()
  })

  it('registers no Settings row when the browser has no Notification API', async () => {
    const b = bench({ supported: false })
    apply(b.ctx)
    expect(b.slotsInject).not.toHaveBeenCalled()
    b.statusStore.set(new Map([[first, statusOf(2)]]))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(b.showNotification).not.toHaveBeenCalled()
  })

  it('does nothing outside a browser window or inside an embedding carrier', () => {
    vi.stubGlobal('window', undefined)
    const windowless = new Context()
    roots.push(windowless)
    expect(() => { apply(windowless) }).not.toThrow()
    vi.unstubAllGlobals()

    for (const carrier of ['dshDesktop', '__DSH_LIVESHARE_VIEWER__'] as const) {
      const b = bench()
      defineProperty(globalThis, carrier, {})
      apply(b.ctx)
      expect(b.localeRegister).not.toHaveBeenCalled()
      expect(b.slotsInject).not.toHaveBeenCalled()
      Reflect.deleteProperty(globalThis, carrier)
    }
  })
})
