// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PwaInstallSource } from '../src/client/pwa-install-source.ts'

/** Test double for the browser's non-standard install prompt event. */
class TestInstallPromptEvent extends Event {
  readonly userChoice: Promise<{ readonly outcome: 'accepted' | 'dismissed' }>

  constructor(
    private readonly promptResult: () => Promise<void>,
    outcome: 'accepted' | 'dismissed' = 'accepted',
  ) {
    super('beforeinstallprompt', { cancelable: true })
    this.userChoice = Promise.resolve({ outcome })
  }

  prompt(): Promise<void> {
    return this.promptResult()
  }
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

afterEach(() => { vi.unstubAllGlobals() })

describe('PwaInstallSource', () => {
  it('prevents the browser prompt, exposes it, and records the chosen outcome', async () => {
    const source = new PwaInstallSource(window)
    let releasePrompt!: () => void
    const promptPromise = new Promise<void>((resolve) => { releasePrompt = resolve })
    const choiceGate = Promise.withResolvers<{ readonly outcome: 'accepted' }>()
    const prompt = vi.fn(() => promptPromise)
    const event = new TestInstallPromptEvent(prompt)
    Object.defineProperty(event, 'userChoice', { value: choiceGate.promise })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(source.store.getSnapshot()).toMatchObject({ prompting: false, failed: false })
    const installing = source.promptInstall()
    expect(source.store.getSnapshot()).toMatchObject({ prompting: true })
    await source.promptInstall()
    expect(prompt).toHaveBeenCalledOnce()
    releasePrompt()
    choiceGate.resolve({ outcome: 'accepted' })
    await installing
    expect(source.store.getSnapshot()).toMatchObject({ prompting: false, failed: false })
    source.dispose()
  })

  it('shows guidance when the browser supplied no install prompt', async () => {
    const source = new PwaInstallSource(window)
    await source.promptInstall()
    expect(source.store.getSnapshot()).toMatchObject({ guidance: true, failed: false })
    source.dispose()
  })

  it('reports a refused prompt without hiding the row', async () => {
    const source = new PwaInstallSource(window)
    const event = new TestInstallPromptEvent(async () => { throw new Error('refused') })
    window.dispatchEvent(event)
    await source.promptInstall()
    expect(source.store.getSnapshot()).toMatchObject({ prompting: false, failed: true })
    source.dispose()
  })

  it('records an installed app and stops listening after disposal', async () => {
    const source = new PwaInstallSource(window)
    window.dispatchEvent(new Event('appinstalled'))
    expect(source.store.getSnapshot()).toMatchObject({ installed: true })
    source.dispose()
    window.dispatchEvent(new TestInstallPromptEvent(async () => {}))
    await source.promptInstall()
    expect(source.store.getSnapshot()).toMatchObject({ guidance: true, failed: false })
  })

  it('detects standalone display mode from the media query', () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })))
    const source = new PwaInstallSource(window)
    expect(source.store.getSnapshot().standalone).toBe(true)
    source.dispose()
  })

  it('detects the iOS standalone navigator flag', () => {
    const restore = stubNavigatorStandalone(true)
    try {
      const source = new PwaInstallSource(window)
      expect(source.store.getSnapshot().standalone).toBe(true)
      source.dispose()
    } finally {
      restore()
    }
  })
})
