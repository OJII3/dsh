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

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const t: SessionNotificationRowProps['t'] = key => (en as Record<string, string>)[key] ?? key

function mount(snapshot: Partial<SessionNotificationSnapshot> = {}) {
  const store = createSnapshotStore<SessionNotificationSnapshot>({
    supported: true,
    permission: 'granted',
    enabled: true,
    requesting: false,
    failed: false,
    ...snapshot,
  }, { flush: 'sync' })
  const setEnabled = vi.fn(async () => {})
  const props: SessionNotificationRowProps = {
    ...({} as GlobalStandardProps),
    t,
    useNotifications: bindSnapshotSelector(store),
    setEnabled,
  }
  const view = render(<SessionNotificationRow {...props} />)
  return { view, store, setEnabled }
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
})
