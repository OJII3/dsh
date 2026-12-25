/** Host-side turn-completion and pending-input triggers shared with the page watcher semantics. */
import type { Session } from '@deepseek-ai/dsh-session'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** Register the side effects of one notification-worthy event. */
export interface SessionNotificationSink {
  /** A new completed turn ended in the Session. */
  turn(session: Session, turn: number, failed: boolean): void
  /** The Session's effective pending interaction changed to a new user-facing request. */
  input(session: Session, interactionKind: string): void
}

interface PendingInput {
  readonly key: string
  readonly kind: string
  readonly precedence: number
}

/**
 * Deterministic pending-interaction precedence matching the Client domains.
 * @param kind - interaction kind.
 * @returns larger values win.
 */
function precedenceOf(kind: string): number {
  switch (kind) {
    case 'approval': return 0
    case 'question': return 1
    case 'plan-review': return 2
    default: return 1
  }
}

/**
 * Select the Client-visible effective pending interaction for one Session.
 * @param entries - active requests in arrival order.
 * @returns the highest-precedence request, with later arrivals winning ties.
 */
function effectiveOf(entries: ReadonlyMap<string, PendingInput>): PendingInput | undefined {
  let effective: PendingInput | undefined
  for (const entry of entries.values()) {
    if (effective === undefined || entry.precedence >= effective.precedence) effective = entry
  }
  return effective
}

/**
 * Turn Session events and request lifecycles into notification events.
 * The first observed completion or request is live, not baseline: nothing is
 * replayed for history recorded before this service started.
 * Sessions whose durable header origin is `subagent` never notify and retain no tracked state.
 */
export class SessionNotificationTriggers {
  private readonly completedTurns = new Map<SessionId, number>()
  private readonly pending = new Map<SessionId, Map<string, PendingInput>>()
  private readonly effectiveKeys = new Map<SessionId, string>()
  private sequence = 0

  /** @param sink - notification delivery side effects. */
  constructor(private readonly sink: SessionNotificationSink) {}

  /**
   * Observe one committed turn end and notify only when its turn number advances.
   * Subagent-origin Sessions are ignored.
   * @param session - Session whose turn ended.
   * @param turn - completed turn number.
   * @param failed - whether the turn ended with an execution error.
   */
  onTurnEnd(session: Session, turn: number, failed: boolean): void {
    if (session.header.origin === 'subagent') return
    const previous = this.completedTurns.get(session.id)
    if (previous !== undefined && turn <= previous) return
    this.completedTurns.set(session.id, turn)
    this.sink.turn(session, turn, failed)
  }

  /**
   * Track one pending input request and notify when it becomes the Session's
   * effective interaction or exposes a lower-precedence request on settlement.
   * A subagent-origin Session is ignored and returns a no-op disposer.
   * @param session - Session requesting input.
   * @param interactionKind - approval, plan-review, question, or another input kind.
   * @returns disposer that removes the request when its answer settles or it is withdrawn.
   */
  observeInput(session: Session, interactionKind: string): () => void {
    if (session.header.origin === 'subagent') return () => {}
    this.sequence += 1
    const key = `input:${String(this.sequence)}`
    const entry: PendingInput = {
      key,
      kind: interactionKind,
      precedence: precedenceOf(interactionKind),
    }
    const entries = this.pending.get(session.id) ?? new Map<string, PendingInput>()
    if (!this.pending.has(session.id)) this.pending.set(session.id, entries)
    const before = this.effectiveKeys.get(session.id)
    entries.set(key, entry)
    const effective = effectiveOf(entries)
    if (effective !== undefined && effective.key !== before) {
      this.effectiveKeys.set(session.id, effective.key)
      this.sink.input(session, effective.kind)
    }
    let active = true
    return () => {
      if (!active) return
      active = false
      const current = this.pending.get(session.id)
      if (current === undefined) return
      current.delete(key)
      if (current.size === 0) this.pending.delete(session.id)
      const next = effectiveOf(current)
      const previousKey = this.effectiveKeys.get(session.id)
      if (next === undefined) {
        this.effectiveKeys.delete(session.id)
        return
      }
      if (next.key !== previousKey) {
        this.effectiveKeys.set(session.id, next.key)
        this.sink.input(session, next.kind)
      }
    }
  }

  /**
   * Forget a disposed Session's identities so long-lived Hosts do not retain them.
   * @param sessionId - disposed Session identity.
   */
  forget(sessionId: SessionId): void {
    this.completedTurns.delete(sessionId)
    this.pending.delete(sessionId)
    this.effectiveKeys.delete(sessionId)
  }
}
