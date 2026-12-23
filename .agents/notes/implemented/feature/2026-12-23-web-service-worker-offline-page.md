# Agent Note: Web service worker and offline page

Status: implemented

English | [中文](2026-12-23-web-service-worker-offline-page.zh.md)

## Problem

The Web build already ships install metadata and launcher-ready icons, so a browser can add it to the home screen. An installed app still opened a browser network-error page when the Host was unreachable, and the Settings surface offered no way to trigger the browser's install prompt. The earlier [install manifest note](../../archived/feature/2026-08-06-web-install-manifest.md) rejected a service worker because caching the shell without defining invalidation, failure behavior, and upgrade semantics would promise an offline contract the app cannot keep. The app's index is rendered per admitted Peer and carries startup data, while client plugin bundles are dynamic Host resources, so treating all responses as cacheable would also persist authenticated or stale content.

## Decision

`apps/web` emits `sw.js` beside `offline.html`. The build substitutes a digest of the emitted shell and the public directory into the worker's version placeholder, so each build activates a fresh `dsh-web-shell-*` cache and deletes older shell caches during activation. The worker precaches only `offline.html`; it caches same-origin GET responses under the registration scope's `assets/` directory after a successful 200 response, and it leaves the authenticated index, API requests, plugin bundles, and every non-GET request on the network. Top-level document navigation requests always reach the network first and fall back to the cached offline page only when the network fails, so an offline start never presents a stale index or a session UI without a Host. Frame navigations stay with the browser so the Host's request-trust check still sees their frame destination.

`apps/web/public/offline.html` is self-contained, follows the system color scheme, and selects its localized heading, body, and retry label from the browser language for the eight shipped locales. It states that the Host is unreachable and retries the current navigation. The worker registers from the browser entry relative to the document base with the same directory as its scope, so a deployment under a path prefix keeps the worker, cache, and offline page under that mount. Registration is skipped in the Desktop `app://` shell and in the Liveshare viewer page, and a refused or unsupported registration leaves the online-only page working.

The General Settings install row is owned by `ui-settings-general`'s `PwaInstallSource`, which prevents the browser's default prompt, stores one deferred prompt, and publishes standalone, installed, prompt, guidance, and failure state. The row appears in ordinary Web browsers, hides itself in a standalone or installed page, and is not registered in Desktop or a Liveshare viewer. Selecting Install opens the deferred browser prompt when one exists; otherwise the row explains the browser's own install option. A refused prompt shows a localized alert and keeps the row available.

## Alternatives considered

**Cache the rendered index and boot shell for full offline launch.** The index is authenticated per Peer and its boot manifest, session data, and plugin resources come from the live Host. Serving a cached copy would either leak one admission's page to another or present a shell that cannot reach its Host, and the app has no offline session transport to define. The offline page states that boundary instead.

**Cache every same-origin GET response.** Plugin bundles and API responses are dynamic Host resources that can change with the Host release, profile, or authorization state. Only content-hashed Vite assets under `assets/` have an immutable URL identity, so only that directory is cached.

**Keep one static worker and cache version.** A static worker would not update when only the emitted assets or offline page changed, leaving stale unhashed public files in the cache. Deriving the version from the build digest makes the worker update and prunes the previous cache on activation.

**Show the install action only after `beforeinstallprompt`.** Browsers without that event, including iOS Safari and Firefox, would never see an install entry point. Keeping the row visible with browser-menu guidance covers those browsers while the deferred prompt remains the fast path where available.

**Use a PWA build plugin with a generic precache manifest.** A generic precache would include the authenticated index or dynamic plugin paths unless configured around the app's serving rules, and the worker's behavior is small enough to state directly. The custom build step emits one file and hashes the public directory without adding a dependency.

## Consequences

An installed Web app can launch offline to an explanatory page, but it still needs a reachable Host to load sessions; offline use remains an explicit Host-unreachable state rather than a cached session view. First-load assets enter the cache only once the worker controls the page, so a first visit followed immediately by a network outage shows the offline page while later visits reuse cached hashed assets. Each build changes the cache version and drops the previous build's cached assets.

The install row adds one deterministic General Settings row to Web dialog snapshots; Desktop snapshots and Liveshare viewer pages omit it. [`pwa-manifest.e2e.ts`](../../../../apps/web/tests/pwa-manifest.e2e.ts) checks the emitted worker version and offline page, [`pwa-offline.e2e.ts`](../../../../apps/web/tests/pwa-offline.e2e.ts) exercises worker control, cached asset membership, offline navigation, recovery, and the install row in a real browser, and the package tests pin the prompt state machine and row states. Real-device installation and standalone launch remain a device check.
