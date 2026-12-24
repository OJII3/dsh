/** Routes Service Worker notification clicks and notification launch links to a Session. */
import { SessionId } from '@deepseek-ai/dsh-session/types'

/** Message type the Service Worker sends to a focused window when a notification is selected. */
export const NOTIFICATION_OPEN_EVENT = 'dsh:session-notification'

/** Hash parameter carrying a Session identity into a newly opened app window. */
const HASH_PARAM = 'session'

/** Narrow a Service Worker message to the Session identity it opens. */
function sessionIdFromMessage(data: unknown): SessionId | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  if (!('type' in data) || data.type !== NOTIFICATION_OPEN_EVENT) return undefined
  if (!('sessionId' in data) || typeof data.sessionId !== 'string' || data.sessionId === '') return undefined
  return SessionId(data.sessionId)
}

/** Read and remove one Session identity from the launch hash. */
function takeSessionFromHash(target: Window): SessionId | undefined {
  const hash = target.location.hash.startsWith('#') ? target.location.hash.slice(1) : target.location.hash
  if (hash === '') return undefined
  const params = new URLSearchParams(hash)
  const raw = params.get(HASH_PARAM)
  if (raw === null || raw === '') return undefined
  params.delete(HASH_PARAM)
  const url = new URL(target.location.href)
  url.hash = params.toString() === '' ? '' : `#${params.toString()}`
  try {
    target.history.replaceState(target.history.state, '', url.href)
  } catch (historyError: unknown) {
    console.warn('[session-notifications] Could not remove the Session launch hash:', historyError)
  }
  return SessionId(raw)
}

/**
 * Open a Session when the Service Worker forwards a notification click or when
 * this window was launched from a notification link.
 * @param target - Browser window receiving messages and owning the launch URL.
 * @param openSession - navigation callback for the selected Session.
 * @returns disposer removing the message listener.
 */
export function installNotificationClicks(
  target: Window,
  openSession: (sessionId: SessionId) => void,
): () => void {
  const launched = takeSessionFromHash(target)
  if (launched !== undefined) openSession(launched)
  const container = (target.navigator as Partial<Navigator>).serviceWorker
  if (container === undefined) return () => {}
  const onMessage = (event: MessageEvent): void => {
    const sessionId = sessionIdFromMessage(event.data)
    if (sessionId !== undefined) openSession(sessionId)
  }
  container.addEventListener('message', onMessage)
  return () => { container.removeEventListener('message', onMessage) }
}
