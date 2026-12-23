/**
 * DeepSeek Harness Web service worker.
 *
 * The build substitutes its version placeholder with a digest of the emitted
 * shell, so a new build activates a fresh cache and removes the previous one. The
 * authenticated index and every API or plugin request stay network-only; only
 * content-hashed Vite assets and the offline page are cached.
 */
const VERSION = '__DSH_BUILD_VERSION__'
const CACHE_PREFIX = 'dsh-web-shell-'
const CACHE_NAME = `${CACHE_PREFIX}${VERSION}`
const OFFLINE_URL = new URL('./offline.html', self.location.href).href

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
    event.respondWith(handleNavigation(request))
    return
  }
  if (url.pathname.slice(scope.pathname.length).startsWith('assets/')) {
    event.respondWith(cacheFirst(request))
  }
})

/**
 * Fetch the authenticated index normally and show the cached offline page only
 * when the Host cannot be reached.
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
