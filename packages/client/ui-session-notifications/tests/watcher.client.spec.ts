// @vitest-environment jsdom
/** Completed-turn and input-request event derivation from the Session status table. */
import type { ISessions, SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionPendingInteraction } from '@deepseek-ai/dsh-client-ui-session/client'
import type { SessionStatus, SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import { SessionId, type SessionOrigin } from '@deepseek-ai/dsh-session/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  installSessionNotificationWatcher,
  type SessionNotificationEvent,
  type SessionNotificationStatus,
} from '../src/client/watcher.ts'

const first = SessionId('first')
const second = SessionId('second')
const restorers: (() => void)[] = []

afterEach(() => {
  for (const restore of restorers.splice(0).reverse()) restore()
  vi.restoreAllMocks()
})

function row(id: SessionId, mainView = false, origin?: SessionOrigin, parentId?: SessionId) {
  return {
    id,
    title: `Title ${id}`,
    displayTitle: `Title ${id}`,
    running: false,
    retainedBy: mainView ? { mainView: 1 } : {},
    blank: false,
    updatedAt: 1,
    ...(origin === undefined ? {} : { origin }),
    ...(parentId === undefined ? {} : { parentId }),
  }
}

function statusOf(value: Partial<SessionStatus> = {}): SessionStatus {
  return {
    running: undefined,
    pendingInteraction: undefined,
    completionUnread: false,
    completionFailed: false,
    ...value,
  }
}

function pending(key: string, kind: string): SessionPendingInteraction {
  return { key, kind, sessionId: first } as SessionPendingInteraction
}

function bench(ready = true) {
  const subagentAddress = vi.fn<ISessions['subagentAddress']>(() => undefined)
  const list = createSnapshotStore<SessionListState>({
    ids: [first], byId: { [first]: row(first) }, phase: 'ready', projectionsBySession: {},
  }, { flush: 'sync' })
  const openStates = new Map([[first, createSnapshotStore({ openState: 'open' })]])
  const sessions = {
    list,
    binding: (id: SessionId) => openStates.has(id)
      ? {
        sessionId: id,
        session: openStates.get(id)!,
      }
      : undefined,
    subagentAddress,
  }
  const statusStore = createSnapshotStore<SessionStatusSnapshot>(new Map(), { flush: 'sync' })
  const readyStore = createSnapshotStore(ready, { flush: 'sync' })
  const status: SessionNotificationStatus = {
    getSnapshot: () => statusStore.getSnapshot(),
    subscribe: listener => statusStore.subscribe(listener),
    readingReady: readyStore,
  }
  const emit = vi.fn<(event: SessionNotificationEvent) => void>()
  const publish = (entries: [SessionId, SessionStatus][]): void => {
    statusStore.set(new Map(entries))
  }
  return { sessions, sessionsCast: sessions as never, status, readyStore, emit, publish, list, openStates, subagentAddress }
}

function watch(b: ReturnType<typeof bench>) {
  return installSessionNotificationWatcher(b.status, b.sessionsCast, b.emit)
}

describe('installSessionNotificationWatcher', () => {
  it('seeds the first snapshot silently, then reports new completions and input requests', () => {
    const b = bench()
    b.publish([[first, statusOf({
      completedTurn: 1,
      pendingInteraction: pending('approval:1', 'approval'),
    })]])
    const dispose = watch(b)
    expect(b.emit).not.toHaveBeenCalled()

    b.publish([[first, statusOf({
      completedTurn: 2,
      pendingInteraction: pending('approval:1', 'approval'),
    })]])
    expect(b.emit).toHaveBeenCalledExactlyOnceWith({ kind: 'turn', sessionId: first, failed: false })

    b.publish([[first, statusOf({
      completedTurn: 2,
      pendingInteraction: pending('question:2', 'question'),
    })]])
    expect(b.emit).toHaveBeenLastCalledWith({ kind: 'input', sessionId: first, interactionKind: 'question' })

    b.publish([[first, statusOf({ completedTurn: 2 })]])
    expect(b.emit).toHaveBeenCalledTimes(2)
    dispose()
  })

  it('notifies for repeated completions while the Session remains unread', () => {
    const b = bench()
    b.publish([[first, statusOf({ completedTurn: 1, completionUnread: true })]])
    const dispose = watch(b)
    b.publish([[first, statusOf({ completedTurn: 2, completionUnread: true })]])
    b.publish([[first, statusOf({ completedTurn: 3, completionUnread: true })]])
    expect(b.emit).toHaveBeenNthCalledWith(1, { kind: 'turn', sessionId: first, failed: false })
    expect(b.emit).toHaveBeenNthCalledWith(2, { kind: 'turn', sessionId: first, failed: false })
    dispose()
  })

  it('waits for the Host reading baseline before seeding observations', () => {
    const b = bench(false)
    b.publish([[first, statusOf({ completedTurn: 5 })]])
    const dispose = watch(b)
    b.publish([[first, statusOf({ completedTurn: 6 })]])
    expect(b.emit).not.toHaveBeenCalled()
    b.readyStore.set(true)
    expect(b.emit).not.toHaveBeenCalled()
    b.publish([[first, statusOf({ completedTurn: 7 })]])
    expect(b.emit).toHaveBeenCalledExactlyOnceWith({ kind: 'turn', sessionId: first, failed: false })
    dispose()
  })

  it('reports a failed completion from the status failure flag', () => {
    const b = bench()
    b.publish([[first, statusOf({ completedTurn: 1 })]])
    const dispose = watch(b)
    b.publish([[first, statusOf({ completedTurn: 2, completionUnread: true, completionFailed: true })]])
    expect(b.emit).toHaveBeenCalledExactlyOnceWith({ kind: 'turn', sessionId: first, failed: true })
    dispose()
  })

  it('suppresses events for the Session shown in the visible focused main view', () => {
    const b = bench()
    b.list.set({
      ids: [first], byId: { [first]: row(first, true) }, phase: 'ready', projectionsBySession: {},
    })
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    b.publish([[first, statusOf({ completedTurn: 1 })]])
    const dispose = watch(b)

    b.publish([[first, statusOf({ completedTurn: 2 })]])
    b.publish([[first, statusOf({
      completedTurn: 2,
      pendingInteraction: pending('approval:1', 'approval'),
    })]])
    expect(b.emit).not.toHaveBeenCalled()

    focus.mockReturnValue(false)
    b.publish([[first, statusOf({
      completedTurn: 3,
      pendingInteraction: pending('approval:2', 'approval'),
    })]])
    expect(b.emit).toHaveBeenNthCalledWith(1, { kind: 'turn', sessionId: first, failed: false })
    expect(b.emit).toHaveBeenNthCalledWith(2, { kind: 'input', sessionId: first, interactionKind: 'approval' })
    dispose()
  })

  it('notifies when the viewed Session body is not open or another Session is shown', () => {
    const b = bench()
    b.list.set({
      ids: [first, second], byId: { [first]: row(first, true), [second]: row(second) }, phase: 'ready', projectionsBySession: {},
    })
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    b.publish([[first, statusOf({ completedTurn: 1 })]])
    const dispose = watch(b)
    b.openStates.get(first)!.set({ openState: 'loading' })
    b.publish([[first, statusOf({ completedTurn: 2 })]])
    expect(b.emit).toHaveBeenCalledExactlyOnceWith({ kind: 'turn', sessionId: first, failed: false })

    b.openStates.get(first)!.set({ openState: 'open' })
    b.list.set({
      ids: [first, second], byId: { [first]: row(first), [second]: row(second, true) }, phase: 'ready', projectionsBySession: {},
    })
    b.publish([[first, statusOf({ completedTurn: 3 })]])
    expect(b.emit).toHaveBeenLastCalledWith({ kind: 'turn', sessionId: first, failed: false })
    dispose()
  })

  it('stops observing after disposal', () => {
    const b = bench()
    b.publish([[first, statusOf({ completedTurn: 1 })]])
    const dispose = watch(b)
    dispose()
    b.publish([[first, statusOf({ completedTurn: 2 })]])
    b.readyStore.set(false)
    expect(b.emit).not.toHaveBeenCalled()
  })

  it('skips subagent-origin rows while ordinary, forked, side, and rewind Sessions still notify', () => {
    const fork = SessionId('fork')
    const subagent = SessionId('subagent')
    const side = SessionId('side')
    const rewind = SessionId('rewind')
    const ids = [first, fork, subagent, side, rewind]
    const b = bench()
    b.list.set({
      ids,
      byId: {
        [first]: row(first),
        [fork]: row(fork, false, undefined, first),
        [subagent]: row(subagent, false, 'subagent', first),
        [side]: row(side, false, 'side'),
        [rewind]: row(rewind, false, 'rewind'),
      },
      phase: 'ready',
      projectionsBySession: {},
    })
    const status = (completedTurn: number, key: string, kind: string): [SessionId, SessionStatus][] =>
      ids.map((id): [SessionId, SessionStatus] => [id, statusOf({ completedTurn, pendingInteraction: pending(key, kind) })])
    b.publish(status(1, 'approval:1', 'approval'))
    const dispose = watch(b)
    expect(b.emit).not.toHaveBeenCalled()

    b.publish(status(2, 'question:2', 'question'))
    expect(b.emit.mock.calls.map(([event]) => event)).toEqual([
      { kind: 'turn', sessionId: first, failed: false },
      { kind: 'input', sessionId: first, interactionKind: 'question' },
      { kind: 'turn', sessionId: fork, failed: false },
      { kind: 'input', sessionId: fork, interactionKind: 'question' },
      { kind: 'turn', sessionId: side, failed: false },
      { kind: 'input', sessionId: side, interactionKind: 'question' },
      { kind: 'turn', sessionId: rewind, failed: false },
      { kind: 'input', sessionId: rewind, interactionKind: 'question' },
    ])
    dispose()
  })

  it('skips addressed subagent Sessions missing from the list while unlisted ordinary Sessions still notify', () => {
    const subagent = SessionId('subagent')
    const unlisted = SessionId('unlisted')
    const ids = [first, subagent, unlisted]
    const b = bench()
    b.subagentAddress.mockImplementation(id => id === subagent
      ? { parentSessionId: first, childSessionId: subagent, mode: 'continuable' }
      : undefined)
    const status = (completedTurn: number, key: string, kind: string): [SessionId, SessionStatus][] =>
      ids.map((id): [SessionId, SessionStatus] => [id, statusOf({ completedTurn, pendingInteraction: pending(key, kind) })])
    b.publish(status(1, 'approval:1', 'approval'))
    const dispose = watch(b)
    b.publish(status(2, 'question:2', 'question'))
    expect(b.emit.mock.calls.map(([event]) => event)).toEqual([
      { kind: 'turn', sessionId: first, failed: false },
      { kind: 'input', sessionId: first, interactionKind: 'question' },
      { kind: 'turn', sessionId: unlisted, failed: false },
      { kind: 'input', sessionId: unlisted, interactionKind: 'question' },
    ])
    expect(b.subagentAddress).toHaveBeenCalledWith(subagent)
    dispose()
  })
})
