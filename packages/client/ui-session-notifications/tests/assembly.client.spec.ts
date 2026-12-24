// @vitest-environment jsdom
/** Real assembled web client: the notifications plugin registers its Settings row and falls back without PushManager. */
import { describe, expect, onTestFinished, vi } from 'vitest'
import { createClientTest, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import { ok } from '@deepseek-ai/dsh-remote-mock'
import type { SessionNotificationSnapshot } from '../src/client/source.ts'
import type { SessionPushSnapshot } from '../src/client/push.ts'
import { inject } from '../src/client/index.ts'

const SELF = '@deepseek-ai/dsh-client-ui-session-notifications'
const SETTINGS = '@deepseek-ai/dsh-client-ui-settings-general'
const it = createClientTest({ roster: webApp.closure([SELF, SETTINGS]) })

class FakeNotification {
  constructor(title: string, options?: NotificationOptions) {
    void title
    void options
  }

  static permission: NotificationPermission = 'granted'
  static requestPermission = vi.fn(async (): Promise<NotificationPermission> => 'granted')
}

describe('assembled notifications plugin', () => {
  it('registers the General Settings row and reports unsupported push without Host calls', async ({ start }) => {
    vi.stubGlobal('Notification', FakeNotification)
    onTestFinished(() => { vi.unstubAllGlobals() })
    const client = await start()
    expect(inject).toContain('remote:sessionPush')
    const row = client.ctx.slots.entries('settings.general.group.notifications.item')
      .find(entry => entry.options.id === 'session-notifications')
    expect(row).toBeDefined()
    const face = (row!.inject as () => {
      hooks: {
        notifications: { getSnapshot: () => SessionNotificationSnapshot }
        push: { getSnapshot: () => SessionPushSnapshot }
      }
    })()
    expect(face.hooks.notifications.getSnapshot()).toMatchObject({ supported: true, permission: 'granted' })
    await vi.waitFor(() => {
      expect(face.hooks.push.getSnapshot()).toMatchObject({ state: 'unsupported' })
    })
  }, 120_000)

  it('registers its browser subscription through the real generated Remote namespace', async ({ mock, start }) => {
    vi.stubGlobal('Notification', FakeNotification)
    onTestFinished(() => { vi.unstubAllGlobals() })
    const restorers: (() => void)[] = []
    const define = (key: string, value: unknown) => {
      const previous = Object.getOwnPropertyDescriptor(window, key)
      Object.defineProperty(window, key, { configurable: true, writable: true, value })
      restorers.push(() => {
        if (previous === undefined) Reflect.deleteProperty(window, key)
        else Object.defineProperty(window, key, previous)
      })
    }
    const defineNavigator = (key: string, value: unknown) => {
      const previous = Object.getOwnPropertyDescriptor(window.navigator, key)
      Object.defineProperty(window.navigator, key, { configurable: true, writable: true, value })
      restorers.push(() => {
        if (previous === undefined) Reflect.deleteProperty(window.navigator, key)
        else Object.defineProperty(window.navigator, key, previous)
      })
    }
    onTestFinished(() => { for (const restore of restorers.reverse()) restore() })
    const subscription = {
      endpoint: 'https://push.example.test/assembled',
      expirationTime: null,
      options: { applicationServerKey: new Uint8Array([1, 2, 3]).buffer },
      toJSON: () => ({
        endpoint: 'https://push.example.test/assembled',
        expirationTime: null,
        keys: { p256dh: 'p256dh', auth: 'auth' },
      }),
      unsubscribe: vi.fn(async () => true),
    }
    const pushManager = {
      getSubscription: vi.fn(async () => null),
      subscribe: vi.fn(async () => subscription),
    }
    const container = new EventTarget() as EventTarget & {
      getRegistration: () => Promise<unknown>
      register: () => Promise<unknown>
    }
    const registration = { pushManager }
    container.getRegistration = vi.fn(async () => registration)
    container.register = vi.fn(async () => registration)
    defineNavigator('serviceWorker', container)
    define('PushManager', function PushManager() {})
    define('isSecureContext', true)
    mock.remote.sessionPush.info.mockResolvedValue(ok({ enabled: true, publicKey: 'AQID' }))
    mock.remote.sessionPush.subscribe.mockResolvedValue(ok(undefined))
    const client = await start()
    const row = client.ctx.slots.entries('settings.general.group.notifications.item')
      .find(entry => entry.options.id === 'session-notifications')
    expect(row).toBeDefined()
    const face = (row!.inject as () => {
      hooks: { push: { getSnapshot: () => SessionPushSnapshot } }
    })()
    await vi.waitFor(() => {
      expect(face.hooks.push.getSnapshot()).toMatchObject({ state: 'active' })
    })
    expect(mock.remote.sessionPush.subscribe).toHaveBeenCalledWith({
      subscription: {
        endpoint: 'https://push.example.test/assembled',
        expirationTime: null,
        keys: { p256dh: 'p256dh', auth: 'auth' },
      },
      locale: 'en',
    })
  }, 120_000)
})
