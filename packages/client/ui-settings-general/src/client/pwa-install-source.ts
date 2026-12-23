/** Owns the browser's install prompt event and exposes its observation to Settings. */
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'

/** Browser install state observed by the General Settings install row. */
export interface PwaInstallSnapshot {
  /** Whether the page runs as an installed app in standalone display mode. */
  standalone: boolean
  /** Whether the browser reported the app as installed during this page. */
  installed: boolean
  /** Whether an install prompt is currently open. */
  prompting: boolean
  /** Whether the last request found no browser prompt and showed the browser-menu guidance. */
  guidance: boolean
  /** Whether the browser refused to open its install prompt. */
  failed: boolean
}

/** Structural slice of the browser's non-standard install prompt event. */
interface InstallPromptEvent extends Event {
  prompt(): Promise<void>
  readonly userChoice: Promise<{ readonly outcome: 'accepted' | 'dismissed' }>
}

/** Whether the page is already running from an installed app entry. */
function isStandalone(target: Window): boolean {
  if (typeof target.matchMedia === 'function' && target.matchMedia('(display-mode: standalone)').matches) return true
  const navigatorWithStandalone = target.navigator as Navigator & { readonly standalone?: boolean }
  return navigatorWithStandalone.standalone === true
}

/** Listens for install eligibility and owns the single deferred browser prompt. */
export class PwaInstallSource {
  /** Stable observation consumed by the registered install row. */
  readonly store: SnapshotStore<PwaInstallSnapshot>
  private deferred: InstallPromptEvent | undefined
  private readonly onBeforeInstallPrompt: (event: Event) => void
  private readonly onInstalled: () => void

  /** @param target - Browser window that emits install events. */
  constructor(private readonly target: Window) {
    this.store = createSnapshotStore<PwaInstallSnapshot>({
      standalone: isStandalone(target),
      installed: false,
      prompting: false,
      guidance: false,
      failed: false,
    })
    this.onBeforeInstallPrompt = (event: Event): void => {
      const promptEvent = event as InstallPromptEvent
      promptEvent.preventDefault()
      this.deferred = promptEvent
      this.store.update((state) => {
        state.guidance = false
        state.failed = false
      })
    }
    this.onInstalled = (): void => {
      this.deferred = undefined
      this.store.update((state) => {
        state.installed = true
        state.prompting = false
        state.guidance = false
        state.failed = false
      })
    }
    target.addEventListener('beforeinstallprompt', this.onBeforeInstallPrompt)
    target.addEventListener('appinstalled', this.onInstalled)
  }

  /**
   * Open the browser's install prompt, or show guidance when no prompt is available.
   * @returns After the browser prompt settles or the guidance state is published.
   */
  async promptInstall(): Promise<void> {
    if (this.store.getSnapshot().prompting) return
    const promptEvent = this.deferred
    if (promptEvent === undefined) {
      this.store.update((state) => {
        state.guidance = true
        state.failed = false
      })
      return
    }
    this.deferred = undefined
    this.store.update((state) => {
      state.prompting = true
      state.guidance = false
      state.failed = false
    })
    try {
      await promptEvent.prompt()
      await promptEvent.userChoice
    } catch (_promptError: unknown) {
      this.store.update((state) => { state.failed = true })
    } finally {
      this.store.update((state) => { state.prompting = false })
    }
  }

  /** Detach the browser listeners and drop any unused prompt. */
  dispose(): void {
    this.deferred = undefined
    this.target.removeEventListener('beforeinstallprompt', this.onBeforeInstallPrompt)
    this.target.removeEventListener('appinstalled', this.onInstalled)
  }
}
