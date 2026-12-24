/**
 * DeepSeek Harness Web service worker.
 *
 * The build substitutes its version placeholder with a digest of the emitted
 * shell, so a new build activates a fresh cache and removes the previous one. The
 * authenticated index and every API or plugin request stay network-only; only
 * content-hashed Vite assets and the offline page are cached. Only top-level
 * document navigations use the offline fallback; frame navigations keep the
 * browser's request so the Host still sees their navigation destination.
 */
const VERSION = '__DSH_BUILD_VERSION__'
const CACHE_PREFIX = 'dsh-web-shell-'
const CACHE_NAME = `${CACHE_PREFIX}${VERSION}`
const OFFLINE_URL = new URL('./offline.html', self.location.href).href
const NOTIFICATION_OPEN_EVENT = 'dsh:session-notification'
const PUSH_SUBSCRIPTION_CHANGED_EVENT = 'dsh:push-subscription-changed'
const SESSION_VISIBILITY_QUERY_EVENT = 'dsh:session-visibility-query'
const SESSION_VISIBILITY_RESPONSE_EVENT = 'dsh:session-visibility'
const VISIBILITY_QUERY_TIMEOUT_MS = 1000
const DEFAULT_NOTIFICATION_TITLE = 'DeepSeek Harness'

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.add(new Request(OFFLINE_URL, { cache: 'reload' })))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys
        .filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
        .map(key => caches.delete(key))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  const scope = new URL(self.registration.scope)
  if (!url.pathname.startsWith(scope.pathname)) return
  if (request.mode === 'navigate') {
    if (request.destination === 'document') event.respondWith(handleNavigation(request))
    return
  }
  if (url.pathname.slice(scope.pathname.length).startsWith('assets/')) {
    event.respondWith(cacheFirst(request))
  }
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const data = event.notification.data
  const sessionId = typeof data === 'object' && data !== null
    && typeof data.sessionId === 'string' && data.sessionId !== ''
    ? data.sessionId
    : undefined
  event.waitUntil(openNotificationTarget(sessionId))
})

self.addEventListener('push', (event) => {
  event.waitUntil(handlePush(event))
})

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(handlePushSubscriptionChange(event))
})

/**
 * Decode one push message without trusting its fields. Missing or malformed
 * payloads are ignored so a bad sender cannot make the handler throw.
 * @param data - push message data, when the push service included any.
 * @returns validated notification fields, or undefined for a malformed message.
 */
async function parsePushPayload(data) {
  if (data === null || data === undefined) return undefined
  let payload
  try {
    payload = await data.json()
  } catch (_malformedJson) {
    return undefined
  }
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return undefined
  if (typeof payload.sessionId !== 'string' || payload.sessionId === '') return undefined
  const title = typeof payload.title === 'string' && payload.title !== ''
    ? payload.title
    : DEFAULT_NOTIFICATION_TITLE
  const body = typeof payload.body === 'string' ? payload.body : ''
  const tag = typeof payload.tag === 'string' && payload.tag !== ''
    ? payload.tag
    : `dsh-session-${payload.sessionId}`
  return {
    sessionId: payload.sessionId,
    title,
    body,
    tag,
  }
}

/**
 * Show a push notification unless a focused visible same-scope window confirms
 * that its visible focused main view currently shows the payload's Session.
 * @param event - push event carrying the message data and lifetime.
 */
async function handlePush(event) {
  const payload = await parsePushPayload(event.data)
  if (payload === undefined) return
  if (await isSessionForeground(payload.sessionId)) return
  const scope = new URL(self.registration.scope)
  const icon = new URL('icon-192.png', scope).href
  await self.registration.showNotification(payload.title, {
    body: payload.body,
    tag: payload.tag,
    renotify: true,
    icon,
    badge: icon,
    data: { sessionId: payload.sessionId },
  })
}

/**
 * Ask focused visible same-scope windows whether they show one Session.
 * No candidate, a timeout, or a malformed answer means the push is shown.
 * @param sessionId - Session the notification would open.
 * @returns whether a page confirmed the visible focused main view shows it.
 */
async function isSessionForeground(sessionId) {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  const candidates = windows.filter(client => isScopeWindow(client)
    && client.visibilityState === 'visible'
    && client.focused === true)
  if (candidates.length === 0) return false
  const answers = await Promise.all(candidates.map(client => askSessionVisibility(client, sessionId)))
  return answers.some(Boolean)
}

/**
 * Ask one window over a transferred MessagePort with a bounded timeout.
 * @param client - focused visible same-scope window client.
 * @param sessionId - Session the notification would open.
 * @returns whether the page confirmed it shows the Session.
 */
function askSessionVisibility(client, sessionId) {
  return new Promise((resolve) => {
    const channel = new MessageChannel()
    let settled = false
    const finish = (visible) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      channel.port1.close()
      resolve(visible)
    }
    const timer = setTimeout(() => { finish(false) }, VISIBILITY_QUERY_TIMEOUT_MS)
    channel.port1.onmessage = (event) => {
      const data = event.data
      const valid = typeof data === 'object' && data !== null
        && data.type === SESSION_VISIBILITY_RESPONSE_EVENT
        && data.sessionId === sessionId
        && typeof data.visible === 'boolean'
      finish(valid && data.visible === true)
    }
    try {
      client.postMessage({ type: SESSION_VISIBILITY_QUERY_EVENT, sessionId }, [channel.port2])
    } catch (_postFailed) {
      finish(false)
    }
  })
}

/**
 * Match a Service Worker client to this application scope.
 * @param client - window client reported by the browser.
 * @returns whether the client is a same-origin window under the worker scope.
 */
function isScopeWindow(client) {
  try {
    const scope = new URL(self.registration.scope)
    const url = new URL(client.url)
    return url.origin === scope.origin && url.pathname.startsWith(scope.pathname)
  } catch (_invalidClientUrl) {
    return false
  }
}

/**
 * Re-subscribe with the browser's existing options when possible and ask open
 * pages to resync the Host. Without a window, the next page visit re-registers.
 * @param event - pushsubscriptionchange event with replacement subscription data.
 */
async function handlePushSubscriptionChange(event) {
  try {
    if (event.newSubscription == null
      && event.oldSubscription?.options?.applicationServerKey != null
      && self.registration.pushManager !== undefined) {
      await self.registration.pushManager.subscribe(event.oldSubscription.options)
    }
  } catch (_resubscribeFailed) {
    // The page resyncs the Host subscription or creates a fresh one on its next visit.
  }
  try {
    await notifySubscriptionChanged()
  } catch (_clientNotificationFailed) {
    // No open page receives the refresh; the next page load synchronizes the new endpoint.
  }
}

/**
 * Ask every open same-scope page to resync its Host push subscription.
 */
async function notifySubscriptionChanged() {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  for (const client of windows) {
    if (!isScopeWindow(client)) continue
    client.postMessage({ type: PUSH_SUBSCRIPTION_CHANGED_EVENT })
  }
}

/**
 * Focus the application window and forward the notification's Session, or
 * open a new window linked to that Session when no window exists.
 * @param sessionId - Session to open, when the notification carried one.
 * @returns completion of focus or window opening.
 */
async function openNotificationTarget(sessionId) {
  const scope = new URL(self.registration.scope)
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  const candidates = windows.filter((client) => {
    try {
      const url = new URL(client.url)
      return url.origin === scope.origin && url.pathname.startsWith(scope.pathname)
    } catch (invalidClientUrl) {
      // A client with an unparseable URL is unrelated to this application scope.
      return false
    }
  })
  const target = candidates.find(client => client.focused) ?? candidates[0]
  if (target !== undefined) {
    try {
      await target.focus()
    } catch (focusError) {
      // The page still receives the message when the browser refuses focus.
      console.warn('[service-worker] Could not focus a notification target:', focusError)
    }
    target.postMessage({ type: NOTIFICATION_OPEN_EVENT, sessionId })
    return
  }
  const url = new URL(self.registration.scope)
  if (sessionId !== undefined) url.hash = `session=${encodeURIComponent(sessionId)}`
  await self.clients.openWindow(url.href)
}

/**
 * Forward the top-level navigation to the network and show the cached offline
 * page only when the Host cannot be reached. Forwarding the navigation request
 * preserves redirects and cookies; the Host accepts its cross-site navigation
 * form when a service worker forwards it with an empty destination.
 * @param request - Navigation request.
 * @returns The network response, or the offline page when the network fails.
 */
async function handleNavigation(request) {
  try {
    return await fetch(request)
  } catch (_networkError) {
    const offline = await caches.match(OFFLINE_URL, { cacheName: CACHE_NAME })
    return offline ?? Response.error()
  }
}

/**
 * Serve a content-hashed asset from the build cache, filling it on the first request.
 * @param request - Same-origin GET request under the scope's assets directory.
 * @returns The cached response or the network response after caching it.
 */
async function cacheFirst(request) {
  const cached = await caches.match(request, { cacheName: CACHE_NAME })
  if (cached !== undefined) return cached
  const response = await fetch(request)
  if (response.status === 200 && response.type === 'basic') {
    const cache = await caches.open(CACHE_NAME)
    await cache.put(request, response.clone())
  }
  return response
}
