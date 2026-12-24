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
