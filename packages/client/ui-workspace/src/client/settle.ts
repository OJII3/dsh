/**
 * Settlement rules for the Workspace browser: quiet Sessions move into the
 * folded Settled shelf unless they carry attention, and explicit overrides
 * move a Session until a newer user prompt or a hard blocker outranks them.
 */
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import {
  type SessionNode, type SessionRowState, runningChildCount, visiblePendingKind,
} from './tree.ts'

/** A Session's browser-local settlement choice. */
export type SettleOverrideState = 'settled' | 'active'

/** One browser-local settlement override. */
export interface SettleOverride {
  state: SettleOverrideState
  /** The Session's latest user prompt time when the action was taken; a newer prompt invalidates the override. */
  activityAt: number
}

/** The action exposed for one Session: settle it into the shelf, or restore it. */
export type SettleAction = 'settle' | 'unsettle'

/** Session facts that decide whether settlement applies. */
export interface SettleSubject {
  readonly id: SessionId
  readonly blank: boolean
  readonly archived: boolean
  readonly pinned: boolean
  readonly running: boolean
  readonly runningSubagentCount: number
  readonly pendingInteraction: boolean
  readonly completed: boolean
  /** Epoch ms of the Session's latest user prompt. */
  readonly updatedAt: number
}

/** Current browser inputs for one settlement decision. */
export interface SettlePolicy {
  /** Epoch ms used for the automatic age cutoff. */
  now: number
  /** Days of quiet before automatic settlement; zero or undefined disables it. */
  settleAfterDays: number | undefined
  /** Browser-local overrides keyed by Session id. */
  overrides: Readonly<Record<string, SettleOverride>>
  /** Row representing the selected Session; never auto-settled. */
  current: SessionId | undefined
}

/** Shared empty override map, stable for store selectors and Host menu reads. */
export const NO_SETTLE_OVERRIDES: Readonly<Record<string, SettleOverride>> = Object.freeze({})

/** Rows shown in the Settled shelf while it is expanded. */
export const SETTLED_SHELF_INITIAL_COUNT = 10
/** Rows added by one "show more" gesture in the Settled shelf. */
export const SETTLED_SHELF_PAGE_SIZE = 25

const SETTLE_DAY_MS = 86_400_000

/**
 * Project a browser row into the facts settlement reads.
 * @param node - derived Session row.
 * @returns the Session's settlement subject.
 */
export function settleSubjectFromNode(node: Pick<
  SessionNode,
  'id' | 'blank' | 'archived' | 'pinned' | 'running' | 'runningSubagentCount' | 'pendingInteraction' | 'completed' | 'updatedAt'
>): SettleSubject {
  return {
    id: node.id,
    blank: node.blank,
    archived: node.archived,
    pinned: node.pinned,
    running: node.running,
    runningSubagentCount: node.runningSubagentCount,
    pendingInteraction: node.pendingInteraction !== undefined,
    completed: node.completed,
    updatedAt: node.updatedAt,
  }
}

/**
 * Project list metadata, UI status, and registry membership into the facts settlement reads.
 * @param summary - Session list summary.
 * @param list - sessions list snapshot carrying subagent catalogs.
 * @param statuses - unified UI status by Session.
 * @param membership - registry-global pin and archive ids.
 * @returns the Session's settlement subject.
 */
export function settleSubjectFromSession(
  summary: SessionSummary,
  list: SessionListState,
  statuses: SessionStatusSnapshot,
  membership: Pick<SessionRowState, 'pinnedSessionIds' | 'archivedSessionIds'>,
): SettleSubject {
  const status = statuses.get(summary.id)
  const archived = membership.archivedSessionIds.includes(summary.id)
  const pinned = membership.pinnedSessionIds.includes(summary.id)
  return {
    id: summary.id,
    blank: summary.blank,
    archived,
    pinned: !archived && pinned,
    running: status?.running ?? summary.running,
    runningSubagentCount: runningChildCount(list, summary.id, statuses),
    pendingInteraction: visiblePendingKind(status?.pendingInteraction?.kind) !== undefined,
    completed: status?.completionUnread === true,
    updatedAt: summary.updatedAt,
  }
}

/** Return the override that still applies after the Session's latest user prompt, if any. */
function validOverride(subject: SettleSubject, policy: SettlePolicy): SettleOverride | undefined {
  const override = policy.overrides[subject.id]
  return override !== undefined && subject.updatedAt <= override.activityAt ? override : undefined
}

/** Hard blockers always keep a Session in the active list, regardless of overrides. */
function settleBlocked(subject: SettleSubject): boolean {
  return subject.blank || subject.archived || subject.pinned || subject.running
    || subject.runningSubagentCount > 0 || subject.pendingInteraction
}

/**
 * Decide whether a Session belongs in the Settled shelf.
 * @param subject - Session facts.
 * @param policy - automatic-settlement settings, overrides, and the selected Session.
 * @returns true when the Session is settled now.
 */
export function effectiveSettled(subject: SettleSubject, policy: SettlePolicy): boolean {
  if (settleBlocked(subject)) return false
  const override = validOverride(subject, policy)
  if (override !== undefined) return override.state === 'settled'
  if (policy.settleAfterDays === undefined || policy.settleAfterDays <= 0) return false
  if (subject.id === policy.current || subject.completed) return false
  return subject.updatedAt > 0 && policy.now - subject.updatedAt >= policy.settleAfterDays * SETTLE_DAY_MS
}

/**
 * Choose the settlement action the Session row menu offers.
 * @param subject - Session facts.
 * @param policy - automatic-settlement settings, overrides, and the selected Session.
 * @returns `unsettle` for a settled row, `settle` for any other unblocked row, or undefined when blocked.
 */
export function settleAction(subject: SettleSubject, policy: SettlePolicy): SettleAction | undefined {
  if (settleBlocked(subject)) return undefined
  return effectiveSettled(subject, policy) ? 'unsettle' : 'settle'
}

/**
 * Find the next time an active Session becomes due for automatic settlement.
 * @param subjects - Session facts from the visible list.
 * @param policy - automatic-settlement settings, overrides, and the selected Session.
 * @returns the earliest future due time, or undefined when no automatic settlement is pending.
 */
export function nextSettlementAt(
  subjects: readonly SettleSubject[],
  policy: SettlePolicy,
): number | undefined {
  if (policy.settleAfterDays === undefined || policy.settleAfterDays <= 0) return undefined
  let next: number | undefined
  for (const subject of subjects) {
    if (settleBlocked(subject) || subject.id === policy.current || subject.completed) continue
    if (subject.updatedAt <= 0 || validOverride(subject, policy) !== undefined) continue
    const due = subject.updatedAt + policy.settleAfterDays * SETTLE_DAY_MS
    if (due > policy.now && (next === undefined || due < next)) next = due
  }
  return next
}

/**
 * Whether a valid explicit restore override keeps a Session raised above the group watermark.
 * @param subject - Session facts.
 * @param policy - automatic-settlement settings, overrides, and the selected Session.
 * @returns true when the Session has a current `active` override.
 */
export function hasActiveOverride(subject: SettleSubject, policy: SettlePolicy): boolean {
  return validOverride(subject, policy)?.state === 'active'
}

/**
 * Order settled rows newest first, with Session id as the stable tie-break.
 * @param sessions - rows to order; the input array is not mutated.
 * @returns ordered rows.
 */
export function sortSettledSessions<T extends { readonly id: SessionId; readonly updatedAt: number }>(
  sessions: readonly T[],
): T[] {
  return [...sessions].sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : 1))
}

/**
 * Filter out settled rows while retaining their caller order.
 * @param sessions - visible Session rows.
 * @param policy - automatic-settlement settings, overrides, and the selected Session.
 * @returns active rows.
 */
export function activeSessionNodes(sessions: readonly SessionNode[], policy: SettlePolicy): SessionNode[] {
  return sessions.filter(session => !effectiveSettled(settleSubjectFromNode(session), policy))
}

/**
 * Select settled rows in shelf order.
 * @param sessions - visible Session rows.
 * @param policy - automatic-settlement settings, overrides, and the selected Session.
 * @returns settled rows ordered by recency and Session id.
 */
export function settledSessionNodes(sessions: readonly SessionNode[], policy: SettlePolicy): SessionNode[] {
  return sortSettledSessions(
    sessions.filter(session => effectiveSettled(settleSubjectFromNode(session), policy)),
  )
}

/** Visible rows and remaining count for one Settled shelf render. */
export interface SettledShelfLayout<T> {
  readonly rows: readonly T[]
  readonly hiddenCount: number
}

/** Expansion and selection inputs for one Settled shelf render. */
export interface SettledShelfOptions {
  /** Whether the shelf is expanded. */
  expanded: boolean
  /** Rows requested by "show more" gestures. */
  limit: number
  /** Selected and revealed Session ids that stay visible while the shelf is folded. */
  keep: readonly (SessionId | undefined)[]
}

/**
 * Select the rows the Settled shelf renders. A folded shelf shows only kept rows;
 * an expanded shelf starts at initial count, honors the requested limit, and
 * grows to include every kept row.
 * @param sessions - settled rows in shelf order.
 * @param options - expansion, requested limit, and kept Session ids.
 * @returns visible rows and how many settled rows remain hidden.
 */
export function settledShelfLayout<T extends { readonly id: SessionId }>(
  sessions: readonly T[],
  options: SettledShelfOptions,
): SettledShelfLayout<T> {
  const keep = new Set(options.keep.filter((id): id is SessionId => id !== undefined))
  if (!options.expanded) {
    const rows = sessions.filter(session => keep.has(session.id))
    return { rows, hiddenCount: sessions.length - rows.length }
  }
  let visible = Math.max(SETTLED_SHELF_INITIAL_COUNT, options.limit)
  sessions.forEach((session, index) => {
    if (keep.has(session.id)) visible = Math.max(visible, index + 1)
  })
  const rows = sessions.slice(0, visible)
  return { rows, hiddenCount: sessions.length - rows.length }
}
