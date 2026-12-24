/** Service Worker push handling: payload parsing, foreground-session handshake, and subscription changes. */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

const SOURCE = fileURLToPath(new URL('../src/service-worker.js', import.meta.url))
const SCOPE = 'https://app.example.test/mount/'

interface FakePushEvent {
  readonly data?: { json(): Promise<unknown> } | null
  readonly waitUntil: (promise: Promise<unknown>) => void
}

interface FakeWindow {
  url: string
  visibilityState?: string
  focused?: boolean
  postMessage?: (data: unknown, transfer?: Transferable[]) => void
  focus?: () => Promise<void>
}

function worker(windows: FakeWindow[] = []) {
  const listeners = new Map<string, (event: never) => void>()
  const showNotification = vi.fn(async () => {})
  const subscribe = vi.fn(async () => ({ endpoint: 'https://push.example.test/new' }))
  const self = {
    location: { href: `${SCOPE}sw.js` },
    registration: {
      scope: SCOPE,
      showNotification,
      pushManager: { subscribe },
    },
    clients: {
      matchAll: vi.fn(async () => windows.map(window => ({
        ...window,
        postMessage: window.postMessage ?? vi.fn(),
        focus: window.focus ?? vi.fn(async () => {}),
      }))),
      openWindow: vi.fn(async () => undefined),
    },
    addEventListener: (type: string, listener: (event: never) => void) => { listeners.set(type, listener) },
    skipWaiting: vi.fn(async () => {}),
  }
  return { self, listeners, showNotification, subscribe }
}

async function load() {
  const source = await readFile(SOURCE, 'utf8')
  return (self: unknown) => {
    const run = new Function('self', 'URL', 'console', source) as (self: unknown, url: typeof URL, logger: typeof console) => void
    run(self, URL, console)
  }
}

async function dispatchPush(fake: ReturnType<typeof worker>, payload: unknown) {
  const handler = fake.listeners.get('push')
  if (handler === undefined) throw new Error('push handler missing')
  let settled: Promise<unknown> | undefined
  const event: FakePushEvent = {
    data: payload === undefined ? null : { json: async () => payload },
    waitUntil: (promise) => { settled = promise },
  }
  handler(event as never)
  await settled
}

function answeringWindow(response: unknown): FakeWindow {
  return {
    url: `${SCOPE}`,
    visibilityState: 'visible',
    focused: true,
    postMessage: (message, transfer) => {
      const data = message as { type?: string; sessionId?: string }
      if (data.type !== 'dsh:session-visibility-query') return
      const port = transfer?.[0] as MessagePort | undefined
      port?.postMessage(response)
    },
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('service worker push handler', () => {
  it('shows a localized notification when no window is visible', async () => {
    const fake = worker()
    await (await load())(fake.self)
    await dispatchPush(fake, {
      version: 1,
      sessionId: 'session-1',
      title: 'Session title',
      body: 'Turn finished',
      tag: 'dsh-session-session-1',
    })
    expect(fake.showNotification).toHaveBeenCalledExactlyOnceWith('Session title', expect.objectContaining({
      body: 'Turn finished',
      tag: 'dsh-session-session-1',
      renotify: true,
      data: { sessionId: 'session-1' },
      icon: `${SCOPE}icon-192.png`,
    }))
  })

  it('shows when no focused visible window can answer', async () => {
    const hidden = worker([{ url: `${SCOPE}`, visibilityState: 'hidden', focused: true }])
    await (await load())(hidden.self)
    await dispatchPush(hidden, { sessionId: 'session-1', title: 'Title', body: 'Body' })
    expect(hidden.showNotification).toHaveBeenCalledOnce()

    const unfocused = worker([{ url: `${SCOPE}`, visibilityState: 'visible', focused: false }])
    await (await load())(unfocused.self)
    await dispatchPush(unfocused, { sessionId: 'session-1', title: 'Title', body: 'Body' })
    expect(unfocused.showNotification).toHaveBeenCalledOnce()

    const unknownFlags = worker([{ url: `${SCOPE}`, focused: true }])
    await (await load())(unknownFlags.self)
    await dispatchPush(unknownFlags, { sessionId: 'session-1', title: 'Title', body: 'Body' })
    expect(unknownFlags.showNotification).toHaveBeenCalledOnce()
  })

  it('suppresses when a focused visible window confirms it shows the Session', async () => {
    const fake = worker([answeringWindow({
      type: 'dsh:session-visibility',
      sessionId: 'session-1',
      visible: true,
    })])
    await (await load())(fake.self)
    await dispatchPush(fake, { sessionId: 'session-1', title: 'Title', body: 'Body' })
    expect(fake.showNotification).not.toHaveBeenCalled()
  })

  it('shows when the focused visible window shows another Session or answers malformed data', async () => {
    const other = worker([answeringWindow({
      type: 'dsh:session-visibility',
      sessionId: 'session-1',
      visible: false,
    })])
    await (await load())(other.self)
    await dispatchPush(other, { sessionId: 'session-1', title: 'Title', body: 'Body' })
    expect(other.showNotification).toHaveBeenCalledOnce()

    const malformed = worker([answeringWindow({
      type: 'dsh:session-visibility',
      sessionId: 'session-1',
      visible: 'yes',
    })])
    await (await load())(malformed.self)
    await dispatchPush(malformed, { sessionId: 'session-1', title: 'Title', body: 'Body' })
    expect(malformed.showNotification).toHaveBeenCalledOnce()
  })

  it('shows after the visibility query times out without a response', async () => {
    vi.useFakeTimers()
    const fake = worker([{
      url: `${SCOPE}`,
      visibilityState: 'visible',
      focused: true,
      postMessage: vi.fn(),
    }])
    await (await load())(fake.self)
    const handler = fake.listeners.get('push')
    if (handler === undefined) throw new Error('push handler missing')
    let settled: Promise<unknown> | undefined
    handler({
      data: { json: async () => ({ sessionId: 'session-1', title: 'Title', body: 'Body' }) },
      waitUntil: (promise: Promise<unknown>) => { settled = promise },
    } as never)
    await vi.advanceTimersByTimeAsync(1000)
    await settled
    expect(fake.showNotification).toHaveBeenCalledOnce()
  })

  it('ignores malformed push payloads without throwing or notifying', async () => {
    const fake = worker()
    await (await load())(fake.self)
    for (const payload of [undefined, null, [], 'text', {}, { sessionId: '' }, { sessionId: 7 }]) {
      await expect(dispatchPush(fake, payload)).resolves.toBeUndefined()
    }
    expect(fake.showNotification).not.toHaveBeenCalled()
    const handler = fake.listeners.get('push')
    let settled: Promise<unknown> | undefined
    handler?.({
      data: { json: async () => { throw new SyntaxError('invalid json') } },
      waitUntil: (promise: Promise<unknown>) => { settled = promise },
    } as never)
    await expect(settled).resolves.toBeUndefined()
    expect(fake.showNotification).not.toHaveBeenCalled()
  })

  it('keeps notificationclick routing for push notifications', async () => {
    const postMessage = vi.fn()
    const focus = vi.fn(async () => {})
    const fake = worker([{ url: `${SCOPE}`, visibilityState: 'visible', focused: true, postMessage, focus }])
    await (await load())(fake.self)
    const close = vi.fn()
    let settled: Promise<unknown> | undefined
    fake.listeners.get('notificationclick')?.({
      notification: { close, data: { sessionId: 'session-1' } },
      waitUntil: (promise: Promise<unknown>) => { settled = promise },
    } as never)
    await settled
    expect(close).toHaveBeenCalledOnce()
    expect(postMessage).toHaveBeenCalledWith({ type: 'dsh:session-notification', sessionId: 'session-1' })
    expect(focus).toHaveBeenCalledOnce()
  })

  it('re-subscribes with the old options and asks open pages to resync on a null replacement subscription', async () => {
    const postMessage = vi.fn()
    const fake = worker([{ url: `${SCOPE}`, visibilityState: 'hidden', postMessage }])
    await (await load())(fake.self)
    const options = { userVisibleOnly: true, applicationServerKey: new Uint8Array([1, 2, 3]).buffer }
    let settled: Promise<unknown> | undefined
    fake.listeners.get('pushsubscriptionchange')?.({
      oldSubscription: { options },
      newSubscription: null,
      waitUntil: (promise: Promise<unknown>) => { settled = promise },
    } as never)
    await settled
    expect(fake.subscribe).toHaveBeenCalledWith(options)
    expect(postMessage).toHaveBeenCalledWith({ type: 'dsh:push-subscription-changed' })
  })

  it('does not resubscribe when the old options expose a null application server key', async () => {
    const postMessage = vi.fn()
    const fake = worker([{ url: `${SCOPE}`, visibilityState: 'hidden', postMessage }])
    await (await load())(fake.self)
    let settled: Promise<unknown> | undefined
    fake.listeners.get('pushsubscriptionchange')?.({
      oldSubscription: { options: { userVisibleOnly: true, applicationServerKey: null } },
      newSubscription: null,
      waitUntil: (promise: Promise<unknown>) => { settled = promise },
    } as never)
    await settled
    expect(fake.subscribe).not.toHaveBeenCalled()
    expect(postMessage).toHaveBeenCalledWith({ type: 'dsh:push-subscription-changed' })
  })
})
