import { describe, expect, it } from 'vitest'
import type {
  SessionListState, SessionProjectionSnapshot, SessionSummary,
} from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionStatus, SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { SessionPendingInteraction } from '@deepseek-ai/dsh-client-ui-session/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionNode } from '../src/client/tree.ts'
import {
  activeSessionNodes, effectiveSettled, hasActiveOverride, NO_SETTLE_OVERRIDES, SETTLED_SHELF_INITIAL_COUNT,
  settledSessionNodes, settledShelfLayout, settleAction, settleSubjectFromNode, settleSubjectFromSession,
  nextSettlementAt, sortSettledSessions, type SettlePolicy, type SettleSubject,
} from '../src/client/settle.ts'

const sid = (id: string) => id as SessionId
const DAY = 86_400_000
const NOW = 100 * DAY

const subject = (overrides: Partial<SettleSubject> = {}): SettleSubject => ({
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

const policy = (overrides: Partial<SettlePolicy> = {}): SettlePolicy => ({
  now: NOW,
  settleAfterDays: 7,
  overrides: NO_SETTLE_OVERRIDES,
  current: undefined,
  ...overrides,
})

const override = (state: 'settled' | 'active', activityAt: number) => ({
  [sid('session')]: { state, activityAt },
})

const node = (id: string, updatedAt: number, overrides: Partial<SessionNode> = {}): SessionNode => ({
  id: sid(id),
  title: id,
  blank: false,
  running: false,
  runningSubagentCount: 0,
  completed: false,
  failed: false,
  pinned: false,
  archived: false,
  updatedAt,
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

describe('effectiveSettled', () => {
  it.each([
    ['blank', { blank: true }],
    ['archived', { archived: true }],
    ['pinned', { pinned: true }],
    ['running', { running: true }],
    ['running subagent', { runningSubagentCount: 1 }],
    ['pending interaction', { pendingInteraction: true }],
  ] as const)('never settles a %s Session, even with a settled override', (_name, blocker) => {
    const target = subject({ ...blocker, updatedAt: NOW - 100 * DAY })
    const settled = policy({ overrides: override('settled', NOW) })
    expect(effectiveSettled(target, settled)).toBe(false)
    expect(settleAction(target, settled)).toBeUndefined()
  })

  it('settles an unchanged Session once the configured quiet period is reached', () => {
    expect(effectiveSettled(subject({ updatedAt: NOW - 7 * DAY }), policy())).toBe(true)
    expect(effectiveSettled(subject({ updatedAt: NOW - 7 * DAY + 1 }), policy())).toBe(false)
    expect(effectiveSettled(subject({ updatedAt: NOW - 7 * DAY - 1 }), policy())).toBe(true)
  })

  it('requires a known updated time for automatic settlement', () => {
    expect(effectiveSettled(subject({ updatedAt: 0 }), policy())).toBe(false)
  })

  it('disables automatic settlement while the configured age is zero or absent', () => {
    expect(effectiveSettled(subject(), policy({ settleAfterDays: 0 }))).toBe(false)
    expect(effectiveSettled(subject(), policy({ settleAfterDays: undefined }))).toBe(false)
  })

  it('keeps the selected and unread-completed Sessions active automatically', () => {
    expect(effectiveSettled(subject({ id: sid('current') }), policy({ current: sid('current') }))).toBe(false)
    expect(effectiveSettled(subject({ completed: true }), policy())).toBe(false)
    expect(effectiveSettled(subject({ id: sid('other'), completed: true }), policy({ current: sid('current') }))).toBe(false)
  })

  it('applies a current settled or active override regardless of automatic settings', () => {
    const fresh = subject({ updatedAt: NOW })
    expect(effectiveSettled(fresh, policy({ overrides: override('settled', NOW) }))).toBe(true)
    expect(effectiveSettled(subject(), policy({ settleAfterDays: 0, overrides: override('active', NOW) }))).toBe(false)
  })

  it('accepts a zero updated time when an override records that activity', () => {
    const target = subject({ updatedAt: 0 })
    expect(effectiveSettled(target, policy({ overrides: override('settled', 0) }))).toBe(true)
    expect(effectiveSettled(target, policy({ overrides: override('active', 0) }))).toBe(false)
  })

  it('ignores an override recorded before the Session update', () => {
    const updated = subject({ updatedAt: NOW - DAY })
    expect(effectiveSettled(updated, policy({ overrides: override('settled', 100) }))).toBe(false)
    // Once the expired override no longer applies, the automatic age decides.
    expect(effectiveSettled(subject({ updatedAt: NOW }), policy({ overrides: override('settled', NOW - 1) }))).toBe(false)
  })

  it('returns to active when a settled Session receives a newer user prompt', () => {
    const newer = subject({ updatedAt: NOW })
    expect(effectiveSettled(newer, policy({ overrides: override('settled', NOW - 1) }))).toBe(false)
  })

  it('un-pins a settled override through the hard blocker and lets it settle again after unpinning', () => {
    const settled = policy({ overrides: override('settled', NOW) })
    expect(effectiveSettled(subject({ pinned: true }), settled)).toBe(false)
    expect(effectiveSettled(subject({ pinned: false }), settled)).toBe(true)
  })

  it('keeps a manual override independent of the browser clock', () => {
    const old = subject({ updatedAt: 100 })
    expect(effectiveSettled(old, policy({ now: NOW, overrides: override('settled', 100) }))).toBe(true)
    expect(effectiveSettled(old, policy({ now: NOW, overrides: override('active', 100) }))).toBe(false)
  })
})

describe('settleAction and hasActiveOverride', () => {
  it('offers settle for an active Session and unsettle for a settled one', () => {
    expect(settleAction(subject({ updatedAt: NOW }), policy())).toBe('settle')
    expect(settleAction(subject({ completed: true }), policy())).toBe('settle')
    expect(settleAction(subject({ id: sid('current') }), policy({ current: sid('current') }))).toBe('settle')
    expect(settleAction(subject({ updatedAt: NOW }), policy({ overrides: override('settled', NOW) }))).toBe('unsettle')
  })

  it('reports only a valid active override as active', () => {
    expect(hasActiveOverride(subject({ updatedAt: NOW }), policy({ overrides: override('active', NOW) }))).toBe(true)
    expect(hasActiveOverride(subject({ updatedAt: NOW }), policy({ overrides: override('settled', NOW) }))).toBe(false)
    expect(hasActiveOverride(subject({ updatedAt: NOW }), policy())).toBe(false)
    expect(hasActiveOverride(subject({ updatedAt: NOW }), policy({ overrides: override('active', NOW - 1) }))).toBe(false)
  })
})

describe('nextSettlementAt', () => {
  it('returns the earliest future automatic due time and skips blockers and current Sessions', () => {
    expect(nextSettlementAt([
      subject({ id: sid('old'), updatedAt: NOW - 8 * DAY }),
      subject({ id: sid('due'), updatedAt: NOW - 6 * DAY }),
      subject({ id: sid('later'), updatedAt: NOW - 2 * DAY }),
      subject({ id: sid('running'), updatedAt: NOW - 6 * DAY, running: true }),
      subject({ id: sid('current'), updatedAt: NOW - 6 * DAY }),
      subject({ id: sid('unread'), updatedAt: NOW - 6 * DAY, completed: true }),
      subject({ id: sid('unknown'), updatedAt: 0 }),
    ], policy({ current: sid('current') }))).toBe(NOW + DAY)
  })

  it('returns nothing when automatic settlement is disabled or every due time is past', () => {
    expect(nextSettlementAt([subject({ updatedAt: NOW - 6 * DAY })], policy({ settleAfterDays: 0 }))).toBeUndefined()
    expect(nextSettlementAt([subject({ updatedAt: NOW - 8 * DAY })], policy())).toBeUndefined()
  })

  it('skips an override that still applies and resumes after its activity is superseded', () => {
    const future = subject({ updatedAt: NOW - 6 * DAY })
    expect(nextSettlementAt([future], policy({ overrides: override('active', future.updatedAt) }))).toBeUndefined()
    expect(nextSettlementAt([future], policy({ overrides: override('settled', future.updatedAt) }))).toBeUndefined()
    expect(nextSettlementAt([future], policy({ overrides: override('active', future.updatedAt - 1) }))).toBe(NOW + DAY)
  })
})

describe('settleSubjectFromNode', () => {
  it('projects every blocker fact from a browser row', () => {
    const pending = settleSubjectFromNode(node('n', 42, {
      blank: true, pinned: true, archived: true, running: true, runningSubagentCount: 2,
      completed: true, pendingInteraction: 'plan-review',
    }))
    expect(pending).toEqual({
      id: sid('n'), blank: true, archived: true, pinned: true, running: true, runningSubagentCount: 2,
      pendingInteraction: true, completed: true, updatedAt: 42,
    })
    expect(settleSubjectFromNode(node('plain', 7)).pendingInteraction).toBe(false)
  })
})

describe('settleSubjectFromSession', () => {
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
    expect(settleSubjectFromSession(parent, sessions, statuses, {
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
    expect(settleSubjectFromSession(archived, sessions, statuses, {
      pinnedSessionIds: [archived.id], archivedSessionIds: [archived.id],
    })).toMatchObject({ archived: true, pinned: false, running: true, pendingInteraction: false, completed: false })
    expect(settleSubjectFromSession(pinned, sessions, statuses, {
      pinnedSessionIds: [pinned.id], archivedSessionIds: [],
    })).toMatchObject({ archived: false, pinned: true, running: false })
    expect(settleSubjectFromSession(unknown, sessions, statuses, {
      pinnedSessionIds: [], archivedSessionIds: [],
    })).toMatchObject({ archived: false, pinned: false, pendingInteraction: false })
  })
})

describe('settled row order and partitions', () => {
  it('orders settled rows by recency and Session id without mutating the input', () => {
    const input = [
      { id: sid('b'), updatedAt: 10 },
      { id: sid('c'), updatedAt: 20 },
      { id: sid('a'), updatedAt: 10 },
    ]
    expect(sortSettledSessions(input).map(row => row.id)).toEqual([sid('c'), sid('a'), sid('b')])
    expect(input.map(row => row.id)).toEqual([sid('b'), sid('c'), sid('a')])
    expect(sortSettledSessions([
      { id: sid('a'), updatedAt: 10 },
      { id: sid('b'), updatedAt: 10 },
    ]).map(row => row.id)).toEqual([sid('a'), sid('b')])
  })

  it('partitions active rows from ordered settled rows', () => {
    const rows = [
      node('fresh', NOW - DAY),
      node('old-b', NOW - 8 * DAY),
      node('old-c', NOW - 7 * DAY),
      node('old-a', NOW - 8 * DAY),
    ]
    expect(activeSessionNodes(rows, policy()).map(row => row.id)).toEqual([sid('fresh')])
    expect(settledSessionNodes(rows, policy()).map(row => row.id)).toEqual([
      sid('old-c'), sid('old-a'), sid('old-b'),
    ])
  })
})

describe('settledShelfLayout', () => {
  const rows = Array.from({ length: 12 }, (_, index) => node(`s${String(index + 1).padStart(2, '0')}`, index))

  it('shows only kept rows while folded', () => {
    expect(settledShelfLayout(rows, {
      expanded: false, limit: SETTLED_SHELF_INITIAL_COUNT, keep: [sid('s12'), undefined],
    })).toEqual({ rows: [rows[11]], hiddenCount: 11 })
    expect(settledShelfLayout(rows, { expanded: false, limit: 0, keep: [] }))
      .toEqual({ rows: [], hiddenCount: 12 })
  })

  it('shows the initial count while expanded and keeps the requested and kept rows visible', () => {
    expect(settledShelfLayout(rows, {
      expanded: true, limit: SETTLED_SHELF_INITIAL_COUNT, keep: [],
    })).toEqual({ rows: rows.slice(0, 10), hiddenCount: 2 })
    expect(settledShelfLayout(rows, {
      expanded: true, limit: SETTLED_SHELF_INITIAL_COUNT, keep: [sid('s12')],
    })).toEqual({ rows, hiddenCount: 0 })
    expect(settledShelfLayout(rows, {
      expanded: true, limit: 20, keep: [],
    })).toEqual({ rows, hiddenCount: 0 })
    expect(settledShelfLayout(rows, {
      expanded: true, limit: 5, keep: [sid('missing')],
    })).toEqual({ rows: rows.slice(0, 10), hiddenCount: 2 })
  })
})
