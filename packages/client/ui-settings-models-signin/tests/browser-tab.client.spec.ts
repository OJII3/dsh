// @vitest-environment jsdom
/** The preopened sign-in tab: one navigation, a manual-link fallback, and cleanup. */
import { afterEach, expect, it, vi } from 'vitest'
import { SignInBrowserTab } from '../src/client/browser-tab.ts'

afterEach(() => { vi.restoreAllMocks() })

function setup() {
  const close = vi.fn()
  const replace = vi.fn()
  const popup: { closed: boolean; opener: unknown; close: typeof close; location: { replace: typeof replace } } = {
    closed: false, opener: window, close, location: { replace },
  }
  vi.spyOn(window, 'open').mockReturnValue(new Proxy(window, {
    get(target, property, receiver): unknown {
      if (property === 'closed') return popup.closed
      if (property === 'opener') return popup.opener
      if (property === 'close') return popup.close
      if (property === 'location') return popup.location
      return Reflect.get(target, property, receiver)
    },
    set(target, property, value: unknown, receiver) {
      if (property === 'opener') { popup.opener = value; return true }
      return Reflect.set(target, property, value, receiver)
    },
  }))
  const tab = new SignInBrowserTab()
  tab.begin()
  return { tab, popup, close, replace }
}

it('navigates the preopened tab once to the authorization page', () => {
  const { tab, popup, replace } = setup()

  expect(popup.opener).toBeNull()
  tab.open('https://auth.example/start')
  tab.open('https://auth.example/start')

  expect(replace).toHaveBeenCalledExactlyOnceWith('https://auth.example/start')
})

it('keeps the manual link route when a popup blocker refuses the tab', () => {
  vi.spyOn(window, 'open').mockReturnValue(null)
  const tab = new SignInBrowserTab()
  tab.begin()

  expect(() => { tab.open('https://auth.example/start') }).not.toThrow()
})

it('closes a blank tab when the attempt ends before it navigates', () => {
  const { tab, close } = setup()

  tab.dispose(false)

  expect(close).toHaveBeenCalledOnce()
})

it('leaves a navigated tab open for a successful sign-in', () => {
  const { tab, close } = setup()
  tab.open('https://auth.example/start')

  tab.dispose(true)

  expect(close).not.toHaveBeenCalled()
})

it('closes a navigated tab when the attempt does not succeed', () => {
  const { tab, close } = setup()
  tab.open('https://auth.example/start')

  tab.dispose(false)

  expect(close).toHaveBeenCalledOnce()
})
