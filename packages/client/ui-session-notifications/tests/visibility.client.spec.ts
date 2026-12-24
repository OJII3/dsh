// @vitest-environment jsdom
/** Page-side foreground Session answers for Service Worker push visibility queries. */
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SESSION_VISIBILITY_QUERY_EVENT, SESSION_VISIBILITY_RESPONSE_EVENT, installPushVisibilityResponder } from '../src/client/visibility.ts'

const first = SessionId('first')
const second = SessionId('second')
const restorers: (() => void)[] = []

afterEach(() => {
  for (const restore of restorers.splice(0).reverse()) restore()
  vi.restoreAllMocks()
})

function row(id: SessionId, mainView = false) {
  return {
    id,
    title: `Title ${id}`,
    displayTitle: `Title ${id}`,
    running: false,
    retainedBy: mainView ? { mainView: 1 } : {},
    blank: false,
    updatedAt: 1,
  }
}

function sessionsBench(main: SessionId | undefined, openState: 'loading' | 'open' = 'open') {
  const ids = main === undefined ? [] : [main]
  const list = createSnapshotStore<SessionListState>({
    ids,
    byId: main === undefined ? {} : { [main]: row(main, true) },
    phase: 'ready',
    projectionsBySession: {},
  }, { flush: 'sync' })
  const openStates = new Map([[first, createSnapshotStore({ openState })], [second, createSnapshotStore({ openState })]])
  const sessions = {
    list,
    binding: (id: SessionId) => openStates.has(id)
      ? { sessionId: id, session: openStates.get(id)! }
      : undefined,
  }
  return { sessionsCast: sessions as never, openStates, list }
}

function containerBench() {
  const container = new EventTarget()
  const descriptor = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker')
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: container })
  restorers.push(() => {
    if (descriptor === undefined) Reflect.deleteProperty(navigator, 'serviceWorker')
    else Object.defineProperty(navigator, 'serviceWorker', descriptor)
  })
  return container
}

function poll(container: EventTarget, data: unknown, portPresent = true) {
  const port = { postMessage: vi.fn() }
  container.dispatchEvent(new MessageEvent('message', {
    data,
    ports: portPresent ? [port as never] : [],
  }))
  return port
}

function setPage(visible: boolean, focused: boolean): void {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(visible ? 'visible' : 'hidden')
  vi.spyOn(document, 'hasFocus').mockReturnValue(focused)
}

describe('installPushVisibilityResponder', () => {
  it('confirms visibility only for the visible focused main view showing the open Session', () => {
    const container = containerBench()
    const b = sessionsBench(first)
    const dispose = installPushVisibilityResponder(window, b.sessionsCast)
    setPage(true, true)

    expect(poll(container, { type: SESSION_VISIBILITY_QUERY_EVENT, sessionId: first }).postMessage)
      .toHaveBeenCalledExactlyOnceWith({ type: SESSION_VISIBILITY_RESPONSE_EVENT, sessionId: first, visible: true })

    setPage(false, true)
    expect(poll(container, { type: SESSION_VISIBILITY_QUERY_EVENT, sessionId: first }).postMessage)
      .toHaveBeenLastCalledWith({ type: SESSION_VISIBILITY_RESPONSE_EVENT, sessionId: first, visible: false })

    setPage(true, false)
    expect(poll(container, { type: SESSION_VISIBILITY_QUERY_EVENT, sessionId: first }).postMessage)
      .toHaveBeenLastCalledWith({ type: SESSION_VISIBILITY_RESPONSE_EVENT, sessionId: first, visible: false })

    setPage(true, true)
    expect(poll(container, { type: SESSION_VISIBILITY_QUERY_EVENT, sessionId: second }).postMessage)
      .toHaveBeenLastCalledWith({ type: SESSION_VISIBILITY_RESPONSE_EVENT, sessionId: second, visible: false })

    b.openStates.get(first)!.set({ openState: 'loading' })
    expect(poll(container, { type: SESSION_VISIBILITY_QUERY_EVENT, sessionId: first }).postMessage)
      .toHaveBeenLastCalledWith({ type: SESSION_VISIBILITY_RESPONSE_EVENT, sessionId: first, visible: false })
    dispose()
  })

  it('answers false without a main view and ignores malformed or portless queries', () => {
    const container = containerBench()
    const b = sessionsBench(second)
    const dispose = installPushVisibilityResponder(window, b.sessionsCast)
    setPage(true, true)
    b.list.set({ ids: [], byId: {}, phase: 'ready', projectionsBySession: {} })
    expect(poll(container, { type: SESSION_VISIBILITY_QUERY_EVENT, sessionId: first }).postMessage)
      .toHaveBeenCalledExactlyOnceWith({ type: SESSION_VISIBILITY_RESPONSE_EVENT, sessionId: first, visible: false })

    for (const data of [null, undefined, 'text', {}, { type: 'other', sessionId: first }, { type: SESSION_VISIBILITY_QUERY_EVENT }, { type: SESSION_VISIBILITY_QUERY_EVENT, sessionId: '' }, { type: SESSION_VISIBILITY_QUERY_EVENT, sessionId: 7 }]) {
      expect(poll(container, data).postMessage).not.toHaveBeenCalled()
    }
    expect(poll(container, { type: SESSION_VISIBILITY_QUERY_EVENT, sessionId: first }, false).postMessage).not.toHaveBeenCalled()
    dispose()
  })

  it('stops answering after disposal and without a service worker container', () => {
    const container = containerBench()
    const b = sessionsBench(first)
    const dispose = installPushVisibilityResponder(window, b.sessionsCast)
    dispose()
    setPage(true, true)
    expect(poll(container, { type: SESSION_VISIBILITY_QUERY_EVENT, sessionId: first }).postMessage).not.toHaveBeenCalled()

    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: undefined })
    const noop = installPushVisibilityResponder(window, b.sessionsCast)
    noop()
  })
})
