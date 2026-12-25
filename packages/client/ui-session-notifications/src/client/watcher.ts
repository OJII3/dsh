/** Turns completed and pending-interaction changes into notification-worthy Session events. */
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** Observable shape shared by the status table and its reading readiness source. */
export interface NotificationObservable<T> {
  /** @returns current value. */
  getSnapshot(): T
  /**
   * @param listener - called after changes.
   * @returns unsubscribe.
   */
  subscribe(listener: () => void): () => void
}

/** Status-table slice the notification watcher consumes. */
export interface SessionNotificationStatus {
  /** @returns current status table by Session. */
  getSnapshot(): SessionStatusSnapshot
  /**
   * @param listener - called after table changes.
   * @returns unsubscribe.
   */
  subscribe(listener: () => void): () => void
  /** Whether the Host reading baseline has arrived. */
  readonly readingReady: NotificationObservable<boolean>
}

/** One event that may show a native notification. */
export type SessionNotificationEvent =
  | {
    /** A turn ended in the Session. */
    readonly kind: 'turn'
    /** Session whose turn ended. */
    readonly sessionId: SessionId
    /** Whether the Session status marks that completion as failed. */
    readonly failed: boolean
  }
  | {
    /** The Session began waiting for user input. */
    readonly kind: 'input'
    /** Session waiting for input. */
    readonly sessionId: SessionId
    /** Domain-owned interaction kind, such as approval or question. */
    readonly interactionKind: string
  }

interface ObservedSession {
  readonly completedTurn: number | undefined
  readonly pendingKey: string | undefined
}

/** Whether the page is visible and focused; without a document there is no view. */
function pageVisible(): boolean {
  return typeof document !== 'undefined'
    && document.visibilityState === 'visible'
    && typeof document.hasFocus === 'function'
    && document.hasFocus()
}

/**
 * Whether authoritative Session metadata identifies one Session as a subagent child.
 * A list row's durable origin decides when the row exists; without a row, a resolved
 * subagent address still identifies one, so a missing row alone proves nothing.
 */
function isSubagentSession(
  sessions: Pick<ISessions, 'list' | 'subagentAddress'>,
  sessionId: SessionId,
): boolean {
  const row = sessions.list.getSnapshot().byId[sessionId]
  if (row !== undefined) return row.origin === 'subagent'
  return sessions.subagentAddress(sessionId) !== undefined
}

/**
 * Whether the visible, focused main view currently shows this Session.
 * @param sessions - Session catalog and bindings.
 * @param sessionId - Session to check.
 * @returns True while the Session body is the foreground view.
 */
export function viewedSession(sessions: Pick<ISessions, 'list' | 'binding'>, sessionId: SessionId): boolean {
  if (!pageVisible()) return false
  const list = sessions.list.getSnapshot()
  const mainId = Object.values(list.byId).find(row => (row.retainedBy.mainView ?? 0) > 0)?.id
  if (mainId !== sessionId) return false
  return sessions.binding(sessionId)?.session.getSnapshot().openState === 'open'
}

/**
 * Observe Session status changes and emit one event per completed turn or new input request,
 * skipping the Session shown in the visible, focused main view and subagent Sessions, and
 * seeding the first snapshot silently. Subagent Sessions are not recorded as observed.
 * @param status - Session status table and reading readiness.
 * @param sessions - Session catalog and bindings for current-view suppression.
 * @param emit - receives each notification-worthy event.
 * @returns disposer removing both subscriptions.
 */
export function installSessionNotificationWatcher(
  status: SessionNotificationStatus,
  sessions: Pick<ISessions, 'list' | 'binding' | 'subagentAddress'>,
  emit: (event: SessionNotificationEvent) => void,
): () => void {
  const observed = new Map<SessionId, ObservedSession>()
  let seeded = false
  const sync = (): void => {
    if (!status.readingReady.getSnapshot()) {
      observed.clear()
      seeded = false
      return
    }
    const snapshot = status.getSnapshot()
    if (!seeded) {
      for (const [id, state] of snapshot) {
        if (isSubagentSession(sessions, id)) continue
        observed.set(id, {
          completedTurn: state.completedTurn,
          pendingKey: state.pendingInteraction?.key,
        })
      }
      seeded = true
      return
    }
    const events: SessionNotificationEvent[] = []
    for (const [id, state] of snapshot) {
      if (isSubagentSession(sessions, id)) {
        observed.delete(id)
        continue
      }
      const previous = observed.get(id)
      if (previous !== undefined
        && state.completedTurn !== undefined
        && (previous.completedTurn === undefined || state.completedTurn > previous.completedTurn)
        && !viewedSession(sessions, id)) {
        events.push({ kind: 'turn', sessionId: id, failed: state.completionFailed })
      }
      if (state.pendingInteraction !== undefined
        && state.pendingInteraction.key !== previous?.pendingKey
        && !viewedSession(sessions, id)) {
        events.push({ kind: 'input', sessionId: id, interactionKind: state.pendingInteraction.kind })
      }
      observed.set(id, {
        completedTurn: state.completedTurn,
        pendingKey: state.pendingInteraction?.key,
      })
    }
    for (const id of observed.keys()) {
      if (!snapshot.has(id)) observed.delete(id)
    }
    for (const event of events) emit(event)
  }
  const stopStatus = status.subscribe(sync)
  const stopReady = status.readingReady.subscribe(sync)
  sync()
  return () => {
    stopStatus()
    stopReady()
  }
}
