/** General Settings row that opens the browser install prompt or explains the browser's own install control. */
import { useCallback } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { PwaInstallSnapshot } from './pwa-install-source.ts'
import css from './InstallAppRow.module.css'

/** Install prompt observation and action injected into the row. */
export interface InstallAppRowInjected {
  hooks: { installApp: ObservableSnapshot<PwaInstallSnapshot> }
  promptInstall(): Promise<void>
}

/** General Settings owner share, localized copy, and the browser install source. */
export type InstallAppRowProps =
  PropsRuntime<'settings.general.item'> & PropsLocale<'settings'> & InjectFace<InstallAppRowInjected>

/**
 * Render the install action while the page is not already an installed app.
 * @param props - runtime share, localized copy, and injected install state.
 * @returns the install row, or nothing in an installed or standalone page.
 */
export function InstallAppRow({ t, useInstallApp, promptInstall }: InstallAppRowProps) {
  const state = useInstallApp(value => value)
  const install = useCallback((): void => { void promptInstall() }, [promptInstall])
  if (state.standalone || state.installed) return null
  return (
    <div className={css.row}>
      <div>
        <div className={css.title}>{t('installApp.title')}</div>
        <div className={css.description}>{t('installApp.description')}</div>
        {state.guidance && <div className={css.note}>{t('installApp.guidance')}</div>}
        {state.failed && <div className={css.error} role="alert">{t('installApp.failed')}</div>}
      </div>
      <Button
        variant="outline"
        size="sm"
        disabled={state.prompting}
        onClick={install}
      >
        {t('installApp.action')}
      </Button>
    </div>
  )
}
