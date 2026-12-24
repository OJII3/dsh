// @vitest-environment jsdom
/** Installed-app back navigation maps to Escape and falls through when unconsumed. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installPwaBackEscape } from '../src/pwa-back.ts'

/** Make the window report the installed standalone display mode. */
function stubStandaloneDisplayMode(matches: boolean): void {
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
    matches: matches && query === '(display-mode: standalone)',
  })))
}

/** Restore the iOS standalone navigator flag after one test. */
function stubNavigatorStandalone(value: boolean): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(window.navigator, 'standalone')
  Object.defineProperty(window.navigator, 'standalone', { configurable: true, value })
  return () => {
    if (descriptor === undefined) Reflect.deleteProperty(window.navigator, 'standalone')
    else Object.defineProperty(window.navigator, 'standalone', descriptor)
  }
}

/** Dispatch the back traversal that left the guard entry. */
function pressBack(): void {
  window.dispatchEvent(new PopStateEvent('popstate', { state: null }))
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.history.replaceState(null, '', '/')
})

describe('installed PWA back', () => {
  it('does nothing outside standalone display mode', () => {
    stubStandaloneDisplayMode(false)
    const pushState = vi.spyOn(window.history, 'pushState')
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {})
    const keydown = vi.fn()
    window.addEventListener('keydown', keydown)
    const dispose = installPwaBackEscape(window)
    pressBack()
    expect(pushState).not.toHaveBeenCalled()
    expect(back).not.toHaveBeenCalled()
    expect(keydown).not.toHaveBeenCalled()
    window.removeEventListener('keydown', keydown)
    dispose()
  })

  it('installs from the iOS standalone navigator flag', () => {
    stubStandaloneDisplayMode(false)
    const restore = stubNavigatorStandalone(true)
    try {
      const pushState = vi.spyOn(window.history, 'pushState')
      const dispose = installPwaBackEscape(window)
      expect(pushState).toHaveBeenCalledOnce()
      dispose()
    } finally {
      restore()
    }
  })

  it('turns back into Escape and re-arms when a handler consumes it', () => {
    stubStandaloneDisplayMode(true)
    const pushState = vi.spyOn(window.history, 'pushState')
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {})
    const keydown = vi.fn((event: KeyboardEvent) => { event.preventDefault() })
    window.addEventListener('keydown', keydown)
    const dispose = installPwaBackEscape(window)
    expect(pushState).toHaveBeenCalledOnce()
    pressBack()
    expect(keydown).toHaveBeenCalledOnce()
    const event = keydown.mock.calls[0]![0]
    expect(event.key).toBe('Escape')
    expect(event.code).toBe('Escape')
    expect(event.bubbles).toBe(true)
    expect(event.cancelable).toBe(true)
    expect(event.composed).toBe(true)
    expect(back).not.toHaveBeenCalled()
    expect(pushState).toHaveBeenCalledTimes(2)
    window.removeEventListener('keydown', keydown)
    dispose()
  })

  it('treats a handler that stops Escape propagation as consuming it', () => {
    stubStandaloneDisplayMode(true)
    const pushState = vi.spyOn(window.history, 'pushState')
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {})
    const keydown = vi.fn((event: KeyboardEvent) => { event.stopPropagation() })
    document.addEventListener('keydown', keydown)
    const dispose = installPwaBackEscape(window)
    pressBack()
    expect(keydown).toHaveBeenCalledOnce()
    expect(back).not.toHaveBeenCalled()
    expect(pushState).toHaveBeenCalledTimes(2)
    document.removeEventListener('keydown', keydown)
    dispose()
  })

  it('continues the browser back when nothing consumes Escape', () => {
    stubStandaloneDisplayMode(true)
    const pushState = vi.spyOn(window.history, 'pushState')
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {})
    const dispose = installPwaBackEscape(window)
    pressBack()
    expect(back).toHaveBeenCalledOnce()
    expect(pushState).toHaveBeenCalledOnce()
    pressBack()
    expect(back).toHaveBeenCalledOnce()
    dispose()
  })

  it('re-arms without dispatching when forward navigation returns to the guard', () => {
    stubStandaloneDisplayMode(true)
    const pushState = vi.spyOn(window.history, 'pushState')
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {})
    const dispose = installPwaBackEscape(window)
    pressBack()
    expect(back).toHaveBeenCalledOnce()
    back.mockClear()
    const guard: unknown = pushState.mock.calls[0]![0]
    window.dispatchEvent(new PopStateEvent('popstate', { state: guard }))
    expect(back).not.toHaveBeenCalled()
    const keydown = vi.fn((event: KeyboardEvent) => { event.preventDefault() })
    window.addEventListener('keydown', keydown)
    pressBack()
    expect(keydown).toHaveBeenCalledOnce()
    expect(back).not.toHaveBeenCalled()
    expect(pushState).toHaveBeenCalledTimes(2)
    window.removeEventListener('keydown', keydown)
    dispose()
  })

  it('preserves existing history state and reuses an armed guard', () => {
    stubStandaloneDisplayMode(true)
    window.history.replaceState({ keep: 'value' }, '')
    const pushState = vi.spyOn(window.history, 'pushState')
    const dispose = installPwaBackEscape(window)
    expect(pushState).toHaveBeenCalledOnce()
    expect(pushState.mock.calls[0]![0]).toEqual(expect.objectContaining({ keep: 'value' }))
    const disposeAgain = installPwaBackEscape(window)
    expect(pushState).toHaveBeenCalledOnce()
    disposeAgain()
    dispose()
  })

  it('removes the popstate listener when disposed', () => {
    stubStandaloneDisplayMode(true)
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {})
    const keydown = vi.fn()
    window.addEventListener('keydown', keydown)
    const dispose = installPwaBackEscape(window)
    dispose()
    pressBack()
    expect(back).not.toHaveBeenCalled()
    expect(keydown).not.toHaveBeenCalled()
    window.removeEventListener('keydown', keydown)
  })
})
