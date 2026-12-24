/** Answers Service Worker foreground-Session queries using the watcher's exact view rule. */
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { viewedSession } from './watcher.ts'

/** Message type the Service Worker sends to focused visible windows before showing a push. */
export const SESSION_VISIBILITY_QUERY_EVENT = 'dsh:session-visibility-query'
/** Message type a page returns over the query's transferred MessagePort. */
export const SESSION_VISIBILITY_RESPONSE_EVENT = 'dsh:session-visibility'

/**
 * Answer Service Worker visibility queries for the Session a push notification would open.
 * The page responds only when the visible, focused main view currently shows that Session.
 * @param target - Browser window receiving Service Worker messages.
 * @param sessions - Session catalog and bindings for the foreground check.
 * @returns disposer removing the message listener.
 */
export function installPushVisibilityResponder(
  target: Window,
  sessions: Pick<ISessions, 'list' | 'binding'>,
): () => void {
  const container = (target.navigator as Partial<Navigator>).serviceWorker
  if (container === undefined) return () => {}
  const onMessage = (event: MessageEvent): void => {
    const data: unknown = event.data
    if (typeof data !== 'object' || data === null || !('type' in data) || data.type !== SESSION_VISIBILITY_QUERY_EVENT) return
    if (!('sessionId' in data) || typeof data.sessionId !== 'string' || data.sessionId === '') return
    const port = event.ports[0]
    if (port === undefined) return
    const sessionId = SessionId(data.sessionId)
    port.postMessage({
      type: SESSION_VISIBILITY_RESPONSE_EVENT,
      sessionId: data.sessionId,
      visible: viewedSession(sessions, sessionId),
    })
  }
  container.addEventListener('message', onMessage)
  return () => { container.removeEventListener('message', onMessage) }
}
