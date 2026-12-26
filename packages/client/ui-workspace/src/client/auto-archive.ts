/**
 * Automatic archive rules for the Workspace browser: quiet Sessions enter the
 * registry-global archive set after the configured quiet period unless they
 * carry attention or are the selected row.
 */
import type {
  SessionListState, SessionSummary,
} from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import {
  currentRowSessionId, runningChildCount, type SessionRowState, visiblePendingKind,
} from './tree.ts'

/** Session facts that decide whether automatic archiving applies. */
export interface AutoArchiveSubject {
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

/** Current browser inputs for one automatic-archive decision. */
export interface AutoArchivePolicy {
  /** Epoch ms used for the quiet-period cutoff. */
  readonly now: number
  /** Days of quiet before automatic archiving; zero or undefined disables it. */
  readonly archiveAfterDays: number | undefined
  /** Row representing the selected Session; never archived automatically. */
  readonly current: SessionId | undefined
  /** Browser-local unarchive suppressions: Session id to the latest-prompt timestamp at unarchive. */
  readonly unarchiveSuppressions: Readonly<Record<string, number>>
  /** Whether the current Peer may call `workspace/archiveSession` for the Session. */
  readonly canArchive: (sessionId: SessionId) => boolean
}

const DAY_MS = 86_400_000
/** Longest delay a browser timer accepts before a distant boundary is rescheduled. */
const MAX_TIMER_DELAY_MS = 2_147_483_647

/**
 * Project list metadata, UI status, and registry membership into the facts automatic archiving reads.
 * @param summary - Session list summary.
 * @param list - sessions list snapshot carrying subagent catalogs.
 * @param statuses - unified UI status by Session.
 * @param membership - registry-global pin and archive ids.
 * @returns the Session's automatic-archive subject.
 */
export function autoArchiveSubjectFromSession(
  summary: SessionSummary,
  list: SessionListState,
  statuses: SessionStatusSnapshot,
  membership: Pick<SessionRowState, 'pinnedSessionIds' | 'archivedSessionIds'>,
): AutoArchiveSubject {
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

/** Hard blockers and policy exclusions keep a Session in the active list. */
function autoArchiveBlocked(subject: AutoArchiveSubject, policy: AutoArchivePolicy): boolean {
  if (subject.blank || subject.archived || subject.pinned || subject.running
    || subject.runningSubagentCount > 0 || subject.pendingInteraction) return true
  if (subject.id === policy.current || subject.completed || !policy.canArchive(subject.id)) return true
  const suppressedAt = policy.unarchiveSuppressions[subject.id]
  return suppressedAt !== undefined && subject.updatedAt <= suppressedAt
}

/**
 * Decide whether a Session is due for automatic archiving now.
 * @param subject - Session facts.
 * @param policy - quiet-period setting and the selected Session.
 * @returns true when the Session is archived automatically now.
 */
export function autoArchiveEligible(subject: AutoArchiveSubject, policy: AutoArchivePolicy): boolean {
  if (autoArchiveBlocked(subject, policy)) return false
  if (policy.archiveAfterDays === undefined || policy.archiveAfterDays <= 0) return false
  return subject.updatedAt > 0 && policy.now - subject.updatedAt >= policy.archiveAfterDays * DAY_MS
}

/**
 * Find the next time an active Session becomes due for automatic archiving.
 * @param subjects - Session facts from the current list.
 * @param policy - quiet-period setting and the selected Session.
 * @returns the earliest future due time, or undefined when no automatic archiving is pending.
 */
export function nextAutoArchiveAt(
  subjects: readonly AutoArchiveSubject[],
  policy: AutoArchivePolicy,
): number | undefined {
  if (policy.archiveAfterDays === undefined || policy.archiveAfterDays <= 0) return undefined
  let next: number | undefined
  for (const subject of subjects) {
    if (autoArchiveBlocked(subject, policy)) continue
    if (subject.updatedAt <= 0) continue
    const due = subject.updatedAt + policy.archiveAfterDays * DAY_MS
    if (due > policy.now && (next === undefined || due < next)) next = due
  }
  return next
}

/** Observable inputs for one automatic-archive decision. */
export interface AutoArchiveInputSources {
  /** Session list metadata. */
  readonly sessions: ObservableSnapshot<SessionListState>
  /** Workspace registry membership and pin/archive sets. */
  readonly workspaces: ObservableSnapshot<WorkspaceSnapshot>
  /** Unified UI status by Session. */
  readonly status: ObservableSnapshot<SessionStatusSnapshot>
  /** Host-synced quiet-period setting in days; zero or undefined disables automatic archiving. */
  readonly archiveAfterDays: ObservableSnapshot<number | undefined>
  /** Browser-local unarchive suppressions: Session id to the latest-prompt timestamp at unarchive. */
  readonly unarchiveSuppressions: ObservableSnapshot<Readonly<Record<string, number>>>
  /** Observable archive access per Session; false skips the Session. */
  readonly archiveAccess: (sessionId: SessionId) => ObservableSnapshot<boolean>
}

/** Observable sources and archive action the automatic-archive controller drives. */
export interface AutoArchiveSources extends AutoArchiveInputSources {
  /** Start one automatic archive attempt; the caller owns duplicate suppression and notice reporting. */
  readonly archiveSession: (sessionId: SessionId) => void
}

function autoArchivePolicy(sources: AutoArchiveInputSources, list: SessionListState): AutoArchivePolicy {
  return {
    now: Date.now(),
    archiveAfterDays: sources.archiveAfterDays.getSnapshot(),
    current: currentRowSessionId(list),
    unarchiveSuppressions: sources.unarchiveSuppressions.getSnapshot(),
    canArchive: sessionId => sources.archiveAccess(sessionId).getSnapshot(),
  }
}

/**
 * Re-evaluate one Session against current observable inputs.
 * @param sessionId - Session to test.
 * @param sources - current observable inputs.
 * @returns true when the Session is due for automatic archiving now.
 */
export function autoArchiveEligibleNow(
  sessionId: SessionId,
  sources: AutoArchiveInputSources,
): boolean {
  const list = sources.sessions.getSnapshot()
  const workspaces = sources.workspaces.getSnapshot()
  if (list.phase !== 'ready' || workspaces.phase !== 'ready') return false
  const summary = list.byId[sessionId]
  if (summary === undefined || summary.origin === 'subagent' || summary.origin === 'side') return false
  const subject = autoArchiveSubjectFromSession(summary, list, sources.status.getSnapshot(), workspaces)
  return autoArchiveEligible(subject, autoArchivePolicy(sources, list))
}

/**
 * Watch the Session list, status, registry, and setting; archive each quiet Session
 * once its quiet period passes and schedule a timer for the next future boundary.
 * @param sources - observable inputs and the archive action.
 * @returns a disposer that stops the timer and every subscription.
 */
export function startAutoArchive(sources: AutoArchiveSources): () => void {
  let disposed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const accessStops = new Map<SessionId, () => void>()
  const clearTimer = (): void => {
    if (timer === undefined) return
    clearTimeout(timer)
    timer = undefined
  }
  const schedule = (due: number | undefined): void => {
    clearTimer()
    if (disposed || due === undefined) return
    const delay = Math.max(0, Math.min(due - Date.now(), MAX_TIMER_DELAY_MS))
    timer = setTimeout(() => {
      timer = undefined
      reconcile()
    }, delay)
  }
  const syncAccessSubscriptions = (sessionIds: readonly SessionId[]): void => {
    const wanted = new Set(sessionIds)
    for (const [sessionId, stop] of accessStops) {
      if (wanted.has(sessionId)) continue
      stop()
      accessStops.delete(sessionId)
    }
    for (const sessionId of wanted) {
      if (accessStops.has(sessionId)) continue
      accessStops.set(sessionId, sources.archiveAccess(sessionId).subscribe(reconcile))
    }
  }
  function reconcile(): void {
    if (disposed) return
    const list = sources.sessions.getSnapshot()
    const workspaces = sources.workspaces.getSnapshot()
    const archiveAfterDays = sources.archiveAfterDays.getSnapshot()
    if (list.phase !== 'ready' || workspaces.phase !== 'ready'
      || archiveAfterDays === undefined || archiveAfterDays <= 0) {
      clearTimer()
      syncAccessSubscriptions([])
      return
    }
    const statuses = sources.status.getSnapshot()
    const subjects = list.ids.flatMap((id) => {
      const summary = list.byId[id]
      if (summary === undefined || summary.origin === 'subagent' || summary.origin === 'side') return []
      return [autoArchiveSubjectFromSession(summary, list, statuses, workspaces)]
    })
    syncAccessSubscriptions(subjects.map(subject => subject.id))
    const policy = autoArchivePolicy(sources, list)
    for (const subject of subjects) {
      if (autoArchiveEligible(subject, policy)) sources.archiveSession(subject.id)
    }
    schedule(nextAutoArchiveAt(subjects, policy))
  }
  const unsubscribe = [
    sources.sessions.subscribe(reconcile),
    sources.workspaces.subscribe(reconcile),
    sources.status.subscribe(reconcile),
    sources.archiveAfterDays.subscribe(reconcile),
    sources.unarchiveSuppressions.subscribe(reconcile),
  ]
  reconcile()
  return () => {
    disposed = true
    clearTimer()
    for (const stop of unsubscribe) stop()
    for (const stop of accessStops.values()) stop()
    accessStops.clear()
  }
}
