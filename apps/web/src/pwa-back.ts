/**
 * Map an installed PWA's back navigation to an Escape key so open overlays
 * close before the app leaves. A history guard absorbs the first back; when
 * no handler consumes Escape, the browser back continues to its previous entry.
 */

const SENTINEL_KEY = 'dshPwaBack'
const STANDALONE_QUERY = '(display-mode: standalone)'

/** Whether the window reports an installed standalone app. */
function isStandalone(target: Window): boolean {
  if (typeof target.matchMedia === 'function' && target.matchMedia(STANDALONE_QUERY).matches) return true
  const navigatorWithStandalone = target.navigator as Navigator & { readonly standalone?: boolean }
  return navigatorWithStandalone.standalone === true
}

/** Narrow a structured-cloned history state to an object with readable fields. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Mark the current history entry as the back guard while preserving prior fields. */
function sentinelState(state: unknown): Record<string, unknown> {
  return { ...(isRecord(state) ? state : {}), [SENTINEL_KEY]: true }
}

/** Whether a history state is the guard this module pushed. */
function hasSentinel(state: unknown): boolean {
  return isRecord(state) && state[SENTINEL_KEY] === true
}

/**
 * Install the installed-app back adapter. Outside standalone display mode it
 * does nothing and touches no history entries.
 * @param target - Browser window that owns the history and key events.
 * @returns Disposer removing the popstate listener.
 */
export function installPwaBackEscape(target: Window = window): () => void {
  if (!isStandalone(target)) return () => {}
  const { history } = target
  let armed = hasSentinel(history.state)
  const arm = (): void => {
    history.pushState(sentinelState(history.state), '')
    armed = true
  }
  if (!armed) arm()
  const onPopState = (event: PopStateEvent): void => {
    if (hasSentinel(event.state)) {
      armed = true
      return
    }
    if (!armed) return
    armed = false
    const escape = new KeyboardEvent('keydown', {
      key: 'Escape', code: 'Escape', bubbles: true, cancelable: true, composed: true,
    })
    const observation = { reachedWindow: false }
    const observeBubble = (keydown: KeyboardEvent): void => {
      if (keydown === escape) observation.reachedWindow = true
    }
    const focused = target.document.activeElement ?? target.document.body
    target.addEventListener('keydown', observeBubble)
    try {
      focused.dispatchEvent(escape)
    } finally {
      target.removeEventListener('keydown', observeBubble)
    }
    if (escape.defaultPrevented || !observation.reachedWindow) {
      arm()
      return
    }
    history.back()
  }
  target.addEventListener('popstate', onPopState)
  return () => { target.removeEventListener('popstate', onPopState) }
}
