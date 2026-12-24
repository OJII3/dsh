/** Browser notification permission, preference, and delivery for Session events. */
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** Stored preference key; true by default so an externally granted browser permission works immediately. */
const STORAGE_KEY = 'dsh.session-notifications.enabled.v1'

/** Browser notification permission, including whether this page can request it at all. */
export type SessionNotificationPermission = NotificationPermission | 'unsupported'

/** Browser notification preference and permission observed by the notification source. */
export interface SessionNotificationSnapshot {
  /** Whether this page exposes the browser Notification API. */
  supported: boolean
  /** Current permission, or `unsupported` when this page cannot present notifications. */
  permission: SessionNotificationPermission
  /** Stored preference; effective only while permission is `granted`. */
  enabled: boolean
  /** Whether a permission request is currently open. */
  requesting: boolean
  /** Whether the last request failed before producing a permission answer. */
  failed: boolean
}

/** Content and identity for one browser notification. */
export interface SessionNotificationPayload {
  /** Session the notification opens when selected. */
  readonly sessionId: SessionId
  /** Prominent notification title, normally the Session title. */
  readonly title: string
  /** Localized event description. */
  readonly body: string
}

/** Browser notification constructor or its absence in non-browser runtimes. */
type NotificationConstructor = typeof Notification

/** Testable slice of the Window used for permission, delivery, and click handling. */
export interface NotificationWindow {
  readonly document: Document
  readonly navigator: Navigator
  readonly Notification?: NotificationConstructor
  readonly localStorage?: Storage
  focus(): void
}

/** Read a browser's optional constructor without assuming it exists. */
function notificationConstructor(target: NotificationWindow): NotificationConstructor | undefined {
  const candidate = target.Notification
  return typeof candidate === 'function' ? candidate : undefined
}

/** Read optional service-worker support through the browser's navigator. */
function serviceWorkerOf(target: NotificationWindow): ServiceWorkerContainer | undefined {
  const candidate = (target.navigator as Navigator & { readonly serviceWorker?: ServiceWorkerContainer }).serviceWorker
  return candidate
}

/** Read optional localStorage; a sandboxed document may refuse access to the getter itself. */
function storageOf(target: NotificationWindow): Storage | undefined {
  try {
    return target.localStorage
  } catch (_storageUnavailable: unknown) {
    // Browsers that block site storage keep the preference in memory only.
    return undefined
  }
}

/** Read the stored enablement preference. */
function readEnabled(storage: Storage | undefined): boolean {
  if (storage === undefined) return true
  try {
    return storage.getItem(STORAGE_KEY) !== '0'
  } catch (_storageUnavailable: unknown) {
    // A refused storage read retains the default-on preference for this page.
    return true
  }
}

/** Write the enablement preference. */
function writeEnabled(storage: Storage | undefined, enabled: boolean): void {
  if (storage === undefined) return
  try {
    storage.setItem(STORAGE_KEY, enabled ? '1' : '0')
  } catch (_storageUnavailable: unknown) {
    // A refused storage write leaves the page running with the in-memory preference.
  }
}

/**
 * Owns the browser notification preference, permission observation, and
 * Service Worker or page notification delivery.
 */
export class SessionNotificationSource {
  /** Current source state read by the settings row and listeners. */
  readonly store: SnapshotStore<SessionNotificationSnapshot>
  private readonly storage: Storage | undefined
  private readonly pending = new Set<Promise<void>>()
  private permissionStatus: PermissionStatus | undefined
  private disposed = false

  /**
   * @param target - Browser window that owns permission, storage, and notifications.
   * @param openSession - Navigation callback used by page-notification clicks.
   */
  constructor(
    private readonly target: NotificationWindow,
    private readonly openSession: (sessionId: SessionId) => void = () => {},
  ) {
    const ctor = notificationConstructor(target)
    const supported = ctor !== undefined
    this.storage = storageOf(target)
    this.store = createSnapshotStore<SessionNotificationSnapshot>({
      supported,
      permission: ctor === undefined ? 'unsupported' : ctor.permission,
      enabled: readEnabled(this.storage),
      requesting: false,
      failed: false,
    }, { flush: 'sync' })
    this.watchPermission()
  }

  /**
   * Change the enablement preference, requesting browser permission when needed.
   * @param enabled - Whether the user wants browser notifications.
   * @returns After the preference and any permission request settles; failures are stored in the snapshot.
   */
  async setEnabled(enabled: boolean): Promise<void> {
    if (this.isDisposed()) return
    if (!enabled) {
      this.store.update((state) => {
        state.enabled = false
        state.failed = false
      })
      writeEnabled(this.storage, false)
      return
    }
    const ctor = notificationConstructor(this.target)
    if (ctor === undefined) return
    this.refreshPermission()
    if (this.store.getSnapshot().permission === 'denied') return
    if (this.store.getSnapshot().permission === 'default') {
      this.store.update((state) => {
        state.requesting = true
        state.failed = false
      })
      try {
        const permission = await ctor.requestPermission()
        if (this.isDisposed()) return
        this.applyPermission(permission)
        if (this.store.getSnapshot().permission === 'granted') this.enable()
      } catch (_requestError: unknown) {
        if (!this.isDisposed()) this.store.update((state) => { state.failed = true })
      } finally {
        if (!this.isDisposed()) this.store.update((state) => { state.requesting = false })
      }
      return
    }
    this.enable()
  }

  /**
   * Present one notification when permitted and enabled; delivery failures never reject.
   * @param payload - Session identity and localized copy to show.
   */
  notify(payload: SessionNotificationPayload): void {
    if (this.isDisposed()) return
    const state = this.store.getSnapshot()
    if (!state.supported || !state.enabled || state.permission !== 'granted') return
    const task = this.present(payload).catch((error: unknown) => {
      console.warn('[session-notifications] Could not show notification:', error)
    }).finally(() => { this.pending.delete(task) })
    this.pending.add(task)
  }

  /** Detach permission listeners and await in-flight display handoffs. */
  async dispose(): Promise<void> {
    if (this.isDisposed()) return
    this.disposed = true
    this.permissionStatus?.removeEventListener('change', this.onPermissionChange)
    this.permissionStatus = undefined
    await Promise.allSettled([...this.pending])
  }

  private readonly onPermissionChange = (): void => {
    if (this.isDisposed()) return
    this.refreshPermission()
  }

  private watchPermission(): void {
    const permissions = (this.target.navigator as Partial<Navigator>).permissions
    if (this.store.getSnapshot().permission === 'unsupported' || typeof permissions?.query !== 'function') return
    void permissions.query({ name: 'notifications' }).then((status) => {
      if (this.isDisposed()) return
      this.permissionStatus = status
      status.addEventListener('change', this.onPermissionChange)
    }).catch((_queryError: unknown) => {
      // Permission queries are unavailable in some embedded browsers; focus and request still refresh the snapshot.
    })
  }

  private enable(): void {
    this.store.update((state) => {
      state.enabled = true
      state.failed = false
    })
    writeEnabled(this.storage, true)
  }

  private isDisposed(): boolean {
    return this.disposed
  }

  private refreshPermission(): void {
    const ctor = notificationConstructor(this.target)
    this.applyPermission(ctor === undefined ? 'unsupported' : ctor.permission)
  }

  private applyPermission(permission: SessionNotificationPermission): void {
    if (this.store.getSnapshot().permission === permission) return
    this.store.update((state) => { state.permission = permission })
  }

  private async present(payload: SessionNotificationPayload): Promise<void> {
    const options: NotificationOptions & { readonly renotify?: boolean } = {
      body: payload.body,
      tag: `dsh-session-${payload.sessionId}`,
      renotify: true,
      icon: this.iconUrl('icon-192.png'),
      badge: this.iconUrl('icon-192.png'),
      data: { sessionId: payload.sessionId },
    }
    if (await this.showThroughWorker(payload, options)) return
    const ctor = notificationConstructor(this.target)
    if (ctor === undefined) return
    const notification = new ctor(payload.title, options)
    notification.onclick = () => {
      this.target.focus()
      notification.close()
      this.openSession(payload.sessionId)
    }
  }

  private async showThroughWorker(
    payload: SessionNotificationPayload,
    options: NotificationOptions,
  ): Promise<boolean> {
    const container = serviceWorkerOf(this.target)
    if (container === undefined) return false
    try {
      return await showWorkerNotification(container, payload, options)
    } catch (_serviceWorkerError: unknown) {
      // A missing or refused worker registration falls back to a page-owned notification.
      return false
    }
  }

  private iconUrl(name: string): string {
    return new URL(`./${name}`, this.target.document.baseURI).href
  }
}

/** Show one notification through an existing Service Worker registration. */
async function showWorkerNotification(
  container: ServiceWorkerContainer,
  payload: SessionNotificationPayload,
  options: NotificationOptions,
): Promise<boolean> {
  const registration = await container.getRegistration()
  if (registration === undefined) return false
  await registration.showNotification(payload.title, options)
  return true
}
