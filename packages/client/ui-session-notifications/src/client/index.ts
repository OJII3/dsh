/** Session browser notifications: completed turns, input requests, and the General Settings preference. */
import type { Context } from '@deepseek-ai/cordis'
// Type-only service merges used below.
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-status/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-notifications/remote'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { installNotificationClicks } from './clicks.ts'
import { de, en, es, fr, ja, pt, ru, zh, type SessionNotificationsKey } from './locales.ts'
import { isHostPushedInteractionKind } from './notification-kinds.ts'
import { SessionPushSync } from './push.ts'
import { SessionNotificationRow } from './SessionNotificationRow.tsx'
import { SessionNotificationSource } from './source.ts'
import { installPushVisibilityResponder } from './visibility.ts'
import { installSessionNotificationWatcher, type SessionNotificationEvent } from './watcher.ts'

export type { SessionNotificationsKey } from './locales.ts'
export type {
  SessionNotificationPermission, SessionNotificationSnapshot,
} from './source.ts'

/** Required Session, Settings, Workspace, locale, push Remote, and access services. */
export const inject = [
  'sessions', 'slots', 'locale', 'uiSession', 'uiSession:sessionStatus', 'uiWorkspace',
  'remote', 'remote:sessionPush', 'remoteAccess',
]

const NS = 'sessionNotifications'

/** Whether this page belongs to an embedded carrier that owns its own notifications. */
function isEmbeddedCarrier(): boolean {
  const globals = globalThis as typeof globalThis & {
    dshDesktop?: unknown
    __DSH_LIVESHARE_VIEWER__?: unknown
  }
  return globals.dshDesktop !== undefined || globals.__DSH_LIVESHARE_VIEWER__ !== undefined
}

/** Localized body for one pending interaction kind. */
function interactionKey(kind: string): SessionNotificationsKey {
  switch (kind) {
    case 'approval': return 'notification.approval'
    case 'plan-review': return 'notification.planReview'
    case 'question': return 'notification.question'
    default: return 'notification.input'
  }
}

/**
 * Install browser notifications for turn completion and Session input requests.
 * @param ctx - Client root context.
 */
export function apply(ctx: Context): void {
  if (typeof window === 'undefined' || isEmbeddedCarrier()) return
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'session-notifications: dictionaries')
  const t = ctx.locale.bind(NS)
  const openSession = (sessionId: SessionId): void => {
    try {
      ctx.uiWorkspace.openSession(sessionId)
    } catch (error: unknown) {
      console.warn('[session-notifications] Could not open Session from notification:', error)
    }
  }
  const source = new SessionNotificationSource(window, openSession)
  ctx.effect(() => () => source.dispose(), 'session-notifications: browser notification source')
  ctx.effect(() => installNotificationClicks(window, openSession), 'session-notifications: notification clicks')
  ctx.effect(() => installPushVisibilityResponder(window, ctx.sessions), 'session-notifications: push visibility responder')
  const push = new SessionPushSync({
    target: window,
    source,
    remote: ctx.remote.sessionPush,
    currentLocale: () => ctx.locale.getLocale().active,
    subscribeLocale: listener => ctx.locale.subscribe(listener),
    warn: (message, error) => { console.warn(message, error) },
  })
  ctx.effect(
    () => ctx.remoteAccess.whenAccess('sessionPush/subscribe', () => push.attach()),
    'session-notifications: push subscription sync',
  )
  ctx.effect(() => () => push.dispose(), 'session-notifications: push subscription disposal')
  const titleOf = (sessionId: SessionId): string => {
    const title = ctx.sessions.list.getSnapshot().byId[sessionId]?.displayTitle.trim()
    return title === undefined || title === '' ? t('notification.fallbackTitle') : title
  }
  const deliver = (event: SessionNotificationEvent): void => {
    const pushState = push.store.getSnapshot().state
    if (pushState === 'active' && (event.kind === 'turn' || isHostPushedInteractionKind(event.interactionKind))) return
    const title = titleOf(event.sessionId)
    if (event.kind === 'turn') {
      source.notify({
        sessionId: event.sessionId,
        title,
        body: t(event.failed ? 'notification.turnFailed' : 'notification.turnCompleted'),
      })
      return
    }
    source.notify({
      sessionId: event.sessionId,
      title,
      body: t(interactionKey(event.interactionKind)),
    })
  }
  ctx.effect(
    () => installSessionNotificationWatcher(ctx.uiSession.sessionStatus, ctx.sessions, deliver),
    'session-notifications: status watcher',
  )
  if (!source.store.getSnapshot().supported) return
  ctx.slots.inject('settings.general.group.notifications.item', () => ctx.slots.register({
    name: 'settings.general.group.notifications.item',
    id: 'session-notifications',
    order: 0,
    locale: NS,
    inject: () => ({
      hooks: { notifications: source.store, push: push.store },
      setEnabled: (enabled: boolean): Promise<void> => source.setEnabled(enabled),
    }),
  }, SessionNotificationRow))
}
