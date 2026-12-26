import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { describe, expect, it, vi } from 'vitest'
import type {
  SessionListState, SessionProjectionSnapshot, SessionSummary,
} from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceSnapshot, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionStatus, SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { SessionPendingInteraction } from '@deepseek-ai/dsh-client-ui-session/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import {
  autoArchiveEligible, autoArchiveEligibleNow, autoArchiveSubjectFromSession, nextAutoArchiveAt, startAutoArchive,
  type AutoArchivePolicy, type AutoArchiveSubject,
} from '../src/client/auto-archive.ts'

const sid = (id: string) => id as SessionId
const DAY = 86_400_000
const NOW = 100 * DAY

const subject = (overrides: Partial<AutoArchiveSubject> = {}): AutoArchiveSubject => ({
  id: sid('session'),
  blank: false,
  archived: false,
  pinned: false,
  running: false,
  runningSubagentCount: 0,
  pendingInteraction: false,
  completed: false,
  updatedAt: NOW - 8 * DAY,
  ...overrides,
})

const policy = (overrides: Partial<AutoArchivePolicy> = {}): AutoArchivePolicy => ({
  now: NOW,
  archiveAfterDays: 7,
  current: undefined,
  unarchiveSuppressions: {},
  canArchive: () => true,
  ...overrides,
})

const summary = (
  id: string,
  updatedAt: number,
  overrides: Partial<SessionSummary> = {},
): SessionSummary => ({
  id: sid(id),
  title: id,
  displayTitle: id,
  running: false,
  blank: false,
  updatedAt,
  retainedBy: {},
  ...overrides,
})

const list = (...items: readonly SessionSummary[]): SessionListState => ({
  ids: items.map(item => item.id),
  byId: Object.fromEntries(items.map(item => [item.id, item])),
  phase: 'ready',
  projectionsBySession: {},
})

const status = (overrides: Partial<SessionStatus> = {}): SessionStatus => ({
  running: undefined,
  pendingInteraction: undefined,
  completionUnread: false,
  completionFailed: false,
  ...overrides,
})

const interaction = (sessionId: SessionId, kind = 'approval'): SessionPendingInteraction =>
  ({ key: `${kind}:1`, kind, sessionId }) as SessionPendingInteraction

const workspace = (id: string, sessionIds: readonly string[]): WorkspaceView => ({
  workspaceId: id as WorkspaceView['workspaceId'],
  defaultEnvironmentId: `env-${id}` as WorkspaceView['defaultEnvironmentId'],
  path: `/projects/${id}`,
  title: id,
  sessionIds: sessionIds.map(sid),
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
})

const workspaceState = (
  items: readonly WorkspaceView[],
  archivedSessionIds: readonly SessionId[] = [],
  pinnedSessionIds: readonly SessionId[] = [],
): WorkspaceSnapshot => ({
  items, archivedSessionIds, pinnedSessionIds, state: 'idle', phase: 'ready', error: null,
})

describe('autoArchiveEligible', () => {
  it.each([
    ['blank', { blank: true }],
    ['archived', { archived: true }],
    ['pinned', { pinned: true }],
    ['running', { running: true }],
    ['running subagent', { runningSubagentCount: 1 }],
    ['pending interaction', { pendingInteraction: true }],
  ] as const)('never archives a %s Session automatically', (_name, blocker) => {
    expect(autoArchiveEligible(subject({ ...blocker, updatedAt: NOW - 100 * DAY }), policy())).toBe(false)
  })

  it('archives an unchanged Session once the configured quiet period is reached', () => {
    expect(autoArchiveEligible(subject({ updatedAt: NOW - 7 * DAY }), policy())).toBe(true)
    expect(autoArchiveEligible(subject({ updatedAt: NOW - 7 * DAY + 1 }), policy())).toBe(false)
    expect(autoArchiveEligible(subject({ updatedAt: NOW - 7 * DAY - 1 }), policy())).toBe(true)
  })

  it('requires a known updated time for automatic archiving', () => {
    expect(autoArchiveEligible(subject({ updatedAt: 0 }), policy())).toBe(false)
  })

  it('disables automatic archiving while the configured age is zero or absent', () => {
    expect(autoArchiveEligible(subject(), policy({ archiveAfterDays: 0 }))).toBe(false)
    expect(autoArchiveEligible(subject(), policy({ archiveAfterDays: undefined }))).toBe(false)
  })

  it('keeps the selected and unread-completed Sessions active automatically', () => {
    expect(autoArchiveEligible(subject({ id: sid('current') }), policy({ current: sid('current') }))).toBe(false)
    expect(autoArchiveEligible(subject({ completed: true }), policy())).toBe(false)
    expect(autoArchiveEligible(subject({ id: sid('other'), completed: true }), policy({ current: sid('current') }))).toBe(false)
  })

  it('skips Sessions the browser may not archive', () => {
    expect(autoArchiveEligible(subject(), policy({ canArchive: () => false }))).toBe(false)
    expect(autoArchiveEligible(subject(), policy({ canArchive: sessionId => sessionId !== sid('session') }))).toBe(false)
  })

  it('keeps an unarchived Session suppressed until a newer prompt arrives', () => {
    const updatedAt = NOW - 8 * DAY
    const suppressed = policy({ unarchiveSuppressions: { session: updatedAt } })
    expect(autoArchiveEligible(subject({ updatedAt }), suppressed)).toBe(false)
    expect(autoArchiveEligible(subject({ updatedAt: updatedAt - 1 }), suppressed)).toBe(false)
    expect(autoArchiveEligible(subject({ updatedAt: updatedAt + 1 }), suppressed)).toBe(true)
  })
})

describe('nextAutoArchiveAt', () => {
  it('returns the earliest future due time and skips blockers and current Sessions', () => {
    expect(nextAutoArchiveAt([
      subject({ id: sid('old'), updatedAt: NOW - 8 * DAY }),
      subject({ id: sid('due'), updatedAt: NOW - 6 * DAY }),
      subject({ id: sid('later'), updatedAt: NOW - 2 * DAY }),
      subject({ id: sid('running'), updatedAt: NOW - 6 * DAY, running: true }),
      subject({ id: sid('current'), updatedAt: NOW - 6 * DAY }),
      subject({ id: sid('unread'), updatedAt: NOW - 6 * DAY, completed: true }),
      subject({ id: sid('unknown'), updatedAt: 0 }),
    ], policy({ current: sid('current') }))).toBe(NOW + DAY)
  })

  it('returns nothing when automatic archiving is disabled or every due time is past', () => {
    expect(nextAutoArchiveAt([subject({ updatedAt: NOW - 6 * DAY })], policy({ archiveAfterDays: 0 }))).toBeUndefined()
    expect(nextAutoArchiveAt([subject({ updatedAt: NOW - 8 * DAY })], policy())).toBeUndefined()
  })

  it('returns nothing for Sessions suppressed, unread, or not archivable', () => {
    expect(nextAutoArchiveAt([subject({ updatedAt: NOW - 6 * DAY })], policy({
      unarchiveSuppressions: { session: NOW - 2 * DAY },
    }))).toBeUndefined()
    expect(nextAutoArchiveAt([subject({ updatedAt: NOW - 6 * DAY })], policy({
      canArchive: () => false,
    }))).toBeUndefined()
    expect(nextAutoArchiveAt([subject({ updatedAt: NOW - 6 * DAY, completed: true })], policy())).toBeUndefined()
  })
})

describe('autoArchiveSubjectFromSession', () => {
  it('projects status, membership, and catalog facts', () => {
    const parent = summary('parent', 50, { blank: true })
    const child = summary('child', 40)
    const catalog: SessionProjectionSnapshot = {
      values: { subagentCatalog: [{ id: child.id, mode: 'continuable', label: 'child', createdAt: 1 }] },
      state: 'ready',
      error: null,
    }
    const sessions: SessionListState = {
      ...list(parent, child),
      projectionsBySession: { [parent.id]: catalog },
    }
    const statuses: SessionStatusSnapshot = new Map([
      [parent.id, status({
        running: undefined, pendingInteraction: interaction(parent.id), completionUnread: true,
      })],
      [child.id, status({ running: true })],
    ])
    expect(autoArchiveSubjectFromSession(parent, sessions, statuses, {
      pinnedSessionIds: [], archivedSessionIds: [],
    })).toEqual({
      id: parent.id, blank: true, archived: false, pinned: false, running: false, runningSubagentCount: 1,
      pendingInteraction: true, completed: true, updatedAt: 50,
    })
  })

  it('uses the summary running state without status, hides archived pins, and ignores unknown pending kinds', () => {
    const archived = summary('archived', 30, { running: true })
    const pinned = summary('pinned', 20, { running: true })
    const unknown = summary('unknown', 10)
    const sessions = list(archived, pinned, unknown)
    const statuses: SessionStatusSnapshot = new Map([
      [pinned.id, status({ running: false })],
      [unknown.id, status({ pendingInteraction: interaction(unknown.id, 'probe') })],
    ])
    expect(autoArchiveSubjectFromSession(archived, sessions, statuses, {
      pinnedSessionIds: [archived.id], archivedSessionIds: [archived.id],
    })).toMatchObject({ archived: true, pinned: false, running: true, pendingInteraction: false, completed: false })
    expect(autoArchiveSubjectFromSession(pinned, sessions, statuses, {
      pinnedSessionIds: [pinned.id], archivedSessionIds: [],
    })).toMatchObject({ archived: false, pinned: true, running: false })
    expect(autoArchiveSubjectFromSession(unknown, sessions, statuses, {
      pinnedSessionIds: [], archivedSessionIds: [],
    })).toMatchObject({ archived: false, pinned: false, pendingInteraction: false })
  })
})

describe('autoArchiveEligibleNow', () => {
  it('reads current observable inputs and skips suppressed, denied, selected, and nested Sessions', () => {
    const now = Date.now()
    const due = summary('due', now - 8 * DAY)
    const sessionStore = createSnapshotStore(list(due))
    const workspaceStore = createSnapshotStore(workspaceState([workspace('alpha', ['due'])]))
    const statusStore = createSnapshotStore<SessionStatusSnapshot>(new Map())
    const daysStore = createSnapshotStore<number | undefined>(7)
    const suppressStore = createSnapshotStore<Readonly<Record<string, number>>>({})
    const accessStore = createSnapshotStore(true)
    const inputs = {
      sessions: sessionStore,
      workspaces: workspaceStore,
      status: statusStore,
      archiveAfterDays: daysStore,
      unarchiveSuppressions: suppressStore,
      archiveAccess: () => accessStore,
    }
    expect(autoArchiveEligibleNow(due.id, inputs)).toBe(true)

    suppressStore.set({ due: now - 8 * DAY })
    expect(autoArchiveEligibleNow(due.id, inputs)).toBe(false)
    suppressStore.set({})
    accessStore.set(false)
    expect(autoArchiveEligibleNow(due.id, inputs)).toBe(false)
    accessStore.set(true)
    sessionStore.set(list({ ...due, retainedBy: { mainView: 1 } }))
    expect(autoArchiveEligibleNow(due.id, inputs)).toBe(false)
    sessionStore.set(list({ ...due, origin: 'subagent' }))
    expect(autoArchiveEligibleNow(due.id, inputs)).toBe(false)
    sessionStore.set(list({ ...due, origin: 'side' }))
    expect(autoArchiveEligibleNow(due.id, inputs)).toBe(false)
  })
})

describe('startAutoArchive', () => {
  const sources = (
    sessions: SessionListState,
    workspaces: WorkspaceSnapshot,
    statuses: SessionStatusSnapshot = new Map(),
    days: number | undefined = 7,
    options: { readonly suppressions?: Readonly<Record<string, number>>; readonly access?: boolean } = {},
  ) => {
    const sessionStore = createSnapshotStore(sessions)
    const workspaceStore = createSnapshotStore(workspaces)
    const statusStore = createSnapshotStore(statuses)
    const daysStore = createSnapshotStore<number | undefined>(days)
    const suppressStore = createSnapshotStore<Readonly<Record<string, number>>>(options.suppressions ?? {})
    const accessStore = createSnapshotStore(options.access ?? true)
    const archiveSession = vi.fn()
    const stop = startAutoArchive({
      sessions: sessionStore,
      workspaces: workspaceStore,
      status: statusStore,
      archiveAfterDays: daysStore,
      unarchiveSuppressions: suppressStore,
      archiveAccess: () => accessStore,
      archiveSession,
    })
    return {
      archiveSession, stop, sessionStore, workspaceStore, statusStore, daysStore, suppressStore, accessStore,
    }
  }

  it('archives every due quiet Session and skips attention-bearing and selected rows', () => {
    const now = Date.now()
    const old = now - 8 * DAY
    const sessions = list(
      summary('due', old),
      summary('fresh', now),
      summary('blank', old, { blank: true }),
      summary('running', old, { running: true }),
      summary('pinned', old),
      summary('archived', old),
      summary('subagent', old, { origin: 'subagent' }),
      summary('side', old, { origin: 'side' }),
      summary('current', old),
      summary('unread', old),
    )
    const workspaces = workspaceState([workspace('alpha', sessions.ids)], [sid('archived')], [sid('pinned')])
    const statuses: SessionStatusSnapshot = new Map([
      [sid('current'), status({ running: false })],
      [sid('unread'), status({ completionUnread: true })],
    ])
    const current = { ...sessions.byId[sid('current')]!, retainedBy: { mainView: 1 } }
    const withCurrent: SessionListState = {
      ...sessions,
      byId: { ...sessions.byId, [current.id]: current },
    }
    const b = sources(withCurrent, workspaces, statuses)
    expect(b.archiveSession.mock.calls).toEqual([[sid('due')]])
    b.stop()
  })

  it('does not archive while the setting is zero or either baseline is not ready', () => {
    const now = Date.now()
    const sessions = list(summary('due', now - 8 * DAY))
    const workspaces = workspaceState([workspace('alpha', ['due'])])
    expect(sources(sessions, workspaces, new Map(), 0).archiveSession).not.toHaveBeenCalled()
    expect(sources({ ...sessions, phase: 'pending' }, workspaces).archiveSession).not.toHaveBeenCalled()
    expect(sources(sessions, { ...workspaces, phase: 'pending' }).archiveSession).not.toHaveBeenCalled()
  })

  it('skips Sessions without archive access and archives them when access arrives', () => {
    const now = Date.now()
    const b = sources(
      list(summary('due', now - 8 * DAY)),
      workspaceState([workspace('alpha', ['due'])]),
      new Map(),
      7,
      { access: false },
    )
    expect(b.archiveSession).not.toHaveBeenCalled()
    b.accessStore.set(true)
    expect(b.archiveSession.mock.calls).toEqual([[sid('due')]])
    b.stop()
  })

  it('skips unarchived-suppressed Sessions until their updated time advances', () => {
    const now = Date.now()
    const updatedAt = now - 8 * DAY
    const b = sources(
      list(summary('due', updatedAt)),
      workspaceState([workspace('alpha', ['due'])]),
      new Map(),
      7,
      { suppressions: { due: updatedAt } },
    )
    expect(b.archiveSession).not.toHaveBeenCalled()
    b.sessionStore.set(list(summary('due', updatedAt + 1)))
    expect(b.archiveSession.mock.calls).toEqual([[sid('due')]])
    b.stop()
  })

  it('schedules the next future boundary and stops with its disposer', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
      const now = Date.now()
      const b = sources(
        list(summary('waiting', now - 7 * DAY + 60_000)),
        workspaceState([workspace('alpha', ['waiting'])]),
      )
      expect(b.archiveSession).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(b.archiveSession).toHaveBeenCalledExactlyOnceWith(sid('waiting'))
      b.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('clears its timer and subscriptions when disposed', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
      const now = Date.now()
      const b = sources(
        list(summary('waiting', now - 7 * DAY + 60_000)),
        workspaceState([workspace('alpha', ['waiting'])]),
      )
      b.stop()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(b.archiveSession).not.toHaveBeenCalled()
      b.sessionStore.set(list(summary('later', now - 8 * DAY)))
      expect(b.archiveSession).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})
