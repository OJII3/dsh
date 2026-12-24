// @vitest-environment jsdom
/** General Settings notification row presentation and actions. */
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { en } from '../src/client/locales.ts'
import { SessionNotificationRow, type SessionNotificationRowProps } from '../src/client/SessionNotificationRow.tsx'
import type { SessionNotificationSnapshot } from '../src/client/source.ts'
import type { SessionPushSnapshot } from '../src/client/push.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const t: SessionNotificationRowProps['t'] = key => (en as Record<string, string>)[key] ?? key

function mount(snapshot: Partial<SessionNotificationSnapshot> = {}, push: Partial<SessionPushSnapshot> = {}) {
  const store = createSnapshotStore<SessionNotificationSnapshot>({
    supported: true,
    permission: 'granted',
    enabled: true,
    requesting: false,
    failed: false,
    ...snapshot,
  }, { flush: 'sync' })
  const pushStore = createSnapshotStore<SessionPushSnapshot>({
    state: 'inactive',
    installHint: false,
    ...push,
  }, { flush: 'sync' })
  const setEnabled = vi.fn(async () => {})
  const props: SessionNotificationRowProps = {
    ...({} as GlobalStandardProps),
    t,
    useNotifications: bindSnapshotSelector(store),
    usePush: bindSnapshotSelector(pushStore),
    setEnabled,
  }
  const view = render(<SessionNotificationRow {...props} />)
  return { view, store, pushStore, setEnabled }
}

describe('SessionNotificationRow', () => {
  it('toggles the enabled preference through the injected action', () => {
    const { setEnabled } = mount({ enabled: true })
    const toggle = screen.getByRole('switch', { name: en['settings.title'] })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(toggle)
    expect(setEnabled).toHaveBeenCalledExactlyOnceWith(false)
  })

  it('asks to enable notifications when permission is still default', () => {
    const { setEnabled } = mount({ permission: 'default', enabled: true })
    const toggle = screen.getByRole('switch', { name: en['settings.title'] })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(toggle)
    expect(setEnabled).toHaveBeenCalledExactlyOnceWith(true)
  })

  it('shows blocked permission and disables the switch', () => {
    mount({ permission: 'denied', enabled: true })
    const toggle = screen.getByRole('switch', { name: en['settings.title'] })
    expect(toggle.hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('alert').textContent).toBe(en['settings.blocked'])
  })

  it('shows a failed request and disables the switch while requesting', () => {
    const { view, store, setEnabled } = mount({ failed: true, requesting: true })
    const toggle = screen.getByRole('switch', { name: en['settings.title'] })
    expect(toggle.hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('alert').textContent).toBe(en['settings.failed'])
    act(() => {
      store.update((state) => {
        state.failed = false
        state.requesting = false
      })
    })
    expect(toggle.hasAttribute('disabled')).toBe(false)
    fireEvent.click(toggle)
    expect(setEnabled).toHaveBeenCalledWith(false)
    view.unmount()
  })

  it('disables the switch when the browser has no Notification API', () => {
    mount({ supported: false, permission: 'unsupported', enabled: true })
    expect(screen.getByRole('switch', { name: en['settings.title'] }).hasAttribute('disabled')).toBe(true)
  })

  it('shows background push status, errors, and the iOS install hint', () => {
    const active = mount({}, { state: 'active' })
    expect(screen.getByText(en['settings.push.active'])).toBeTruthy()
    active.view.unmount()
    const failed = mount({}, { state: 'error' })
    expect(screen.getByRole('alert').textContent).toBe(en['settings.push.error'])
    failed.view.unmount()
    const retrying = mount({}, { state: 'retrying' })
    expect(screen.getByRole('alert').textContent).toBe(en['settings.push.error'])
    retrying.view.unmount()
    mount({}, { state: 'unsupported', installHint: true })
    expect(screen.getByText(en['settings.push.install'])).toBeTruthy()
  })
})
