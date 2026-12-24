/** General Settings row that enables browser notifications for Session events. */
import { useCallback } from 'react'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: declares the `settings.general.group.notifications.item` slot.
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { SessionNotificationSnapshot } from './source.ts'
import type { SessionPushSnapshot } from './push.ts'
import css from './SessionNotificationRow.module.css'

/** Browser notification preference and permission observed by the settings row. */
export interface SessionNotificationRowInjected {
  hooks: {
    notifications: ObservableSnapshot<SessionNotificationSnapshot>
    push: ObservableSnapshot<SessionPushSnapshot>
  }
  setEnabled(enabled: boolean): Promise<void>
}

/** General Settings item props with the notification source's narrow observation and action. */
export type SessionNotificationRowProps =
  PropsRuntime<'settings.general.group.notifications.item'>
  & PropsLocale<'sessionNotifications'>
  & InjectFace<SessionNotificationRowInjected>

/**
 * Render the browser notification switch and any permission problem.
 * @param props - notification state, enablement action, and localized copy.
 * @returns the General Settings row.
 */
export function SessionNotificationRow({ useNotifications, usePush, setEnabled, t }: SessionNotificationRowProps) {
  const state = useNotifications(value => value)
  const push = usePush(value => value)
  const changeEnabled = useCallback((next: boolean): void => { void setEnabled(next) }, [setEnabled])
  const blocked = state.permission === 'denied'
  const checked = state.enabled && state.permission === 'granted'
  const disabled = !state.supported || state.requesting || blocked
  return <div className={css.row}>
    <div className={css.text}>
      <div className={css.title}>{t('settings.title')}</div>
      <div className={css.description}>{t('settings.description')}</div>
      {push.state === 'active' && <div className={css.hint}>{t('settings.push.active')}</div>}
      {(push.state === 'error' || push.state === 'retrying') && <div className={css.error} role="alert">{t('settings.push.error')}</div>}
      {push.installHint && <div className={css.hint}>{t('settings.push.install')}</div>}
      {blocked && <div className={css.error} role="alert">{t('settings.blocked')}</div>}
      {state.failed && <div className={css.error} role="alert">{t('settings.failed')}</div>}
    </div>
    <Switch checked={checked} disabled={disabled} label={t('settings.title')}
      onChange={changeEnabled} />
  </div>
}
