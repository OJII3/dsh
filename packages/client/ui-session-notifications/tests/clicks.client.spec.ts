// @vitest-environment jsdom
/** Service Worker notification messages and launch-hash Session routing. */
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  installNotificationClicks,
  NOTIFICATION_OPEN_EVENT,
} from '../src/client/clicks.ts'

const restorers: (() => void)[] = []

function defineProperty(target: object, key: string, value: unknown): void {
  const previous = Object.getOwnPropertyDescriptor(target, key)
  Object.defineProperty(target, key, { configurable: true, writable: true, value })
  restorers.push(() => {
    if (previous === undefined) Reflect.deleteProperty(target, key)
    else Object.defineProperty(target, key, previous)
  })
}

function fakeWorker() {
  const container = new EventTarget()
  defineProperty(window.navigator, 'serviceWorker', container)
  return container
}

afterEach(() => {
  for (const restore of restorers.splice(0).reverse()) restore()
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/')
})

describe('installNotificationClicks', () => {
  it('opens the Session named by a Service Worker message and ignores other messages', () => {
    const container = fakeWorker()
    const open = vi.fn()
    const dispose = installNotificationClicks(window, open)
    container.dispatchEvent(new MessageEvent('message', { data: {
      type: NOTIFICATION_OPEN_EVENT, sessionId: 'session-1',
    } }))
    expect(open).toHaveBeenCalledExactlyOnceWith(SessionId('session-1'))

    for (const data of [
      undefined,
      null,
      'text',
      { type: 'other', sessionId: 'session-2' },
      { type: NOTIFICATION_OPEN_EVENT },
      { type: NOTIFICATION_OPEN_EVENT, sessionId: '' },
    ]) container.dispatchEvent(new MessageEvent('message', { data }))
    expect(open).toHaveBeenCalledOnce()

    dispose()
    container.dispatchEvent(new MessageEvent('message', { data: {
      type: NOTIFICATION_OPEN_EVENT, sessionId: 'session-3',
    } }))
    expect(open).toHaveBeenCalledOnce()
  })

  it('opens and removes the Session launch hash while preserving other hash fields', () => {
    window.history.replaceState(null, '', '/mount/?x=1#session=session-1&other=2')
    const open = vi.fn()
    const dispose = installNotificationClicks(window, open)
    expect(open).toHaveBeenCalledExactlyOnceWith(SessionId('session-1'))
    expect(window.location.pathname).toBe('/mount/')
    expect(window.location.search).toBe('?x=1')
    expect(window.location.hash).toBe('#other=2')
    dispose()
  })

  it('keeps a Session launch hash when rewriting history fails and still opens it', () => {
    window.history.replaceState(null, '', '/#session=session-1')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(window.history, 'replaceState').mockImplementation(() => { throw new Error('history locked') })
    const open = vi.fn()
    const dispose = installNotificationClicks(window, open)
    expect(open).toHaveBeenCalledExactlyOnceWith(SessionId('session-1'))
    expect(warn).toHaveBeenCalledOnce()
    expect(window.location.hash).toBe('#session=session-1')
    dispose()
  })

  it('does nothing without a launch hash or Service Worker support', () => {
    const open = vi.fn()
    const dispose = installNotificationClicks(window, open)
    expect(open).not.toHaveBeenCalled()
    dispose()
  })

  it('leaves unrelated or empty Session hashes alone', () => {
    for (const hash of ['#other=2', '#session=']) {
      window.history.replaceState(null, '', `/${hash}`)
      const open = vi.fn()
      const dispose = installNotificationClicks(window, open)
      expect(open).not.toHaveBeenCalled()
      expect(window.location.hash).toBe(hash)
      dispose()
    }
  })
})
