---
description: "Session notifications with in-page browser alerts and Web Push delivery from a running Host, plus the General Settings preference."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-session-notifications

English | [中文](README.zh.md)

## Summary

Use this package to notify users when a turn ends or a Session begins waiting for input. A running page shows the browser's native notification through its watcher; while the Host is running, it also owns Web Push subscriptions so a phone or browser receives the same notification after the app is closed, backgrounded, or locked. It contributes the **Session notifications** switch to **Settings → General → Notifications**. Notification clicks focus the application and open the affected Session.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The Web bundle's `ui-session-notifications` row loads the Host service and the browser plugin. The browser plugin injects `sessions`, `slots`, `locale`, `uiSession`, `uiSession:sessionStatus`, `uiWorkspace`, `remote:sessionPush`, `remote`, and `remoteAccess`. Desktop carriers and the LiveShare viewer do not activate it, and a page without the browser Notification API registers no Settings row. The Host service owns the generated `sessionPush` Remote namespace and sends Web Push to the user's own browser subscriptions only.

The browser plugin watches the [Session status table](../ui-session-status/README.md). After the Host reading baseline arrives, it seeds the current completions and pending interactions silently, then shows one notification for each newly completed turn and each newly published input request. A completion that advances the Host's turn number notifies even while an earlier completion remains unread. A turn shown as failed in the status table uses the failure copy. On the in-page path, the Session shown by the visible, focused main view in its open body is skipped. A Session whose durable header `origin` is `subagent` produces no in-page or Web Push notification. When Web Push is `active`, the Service Worker push path is the single owner for Host-pushed events — turn completions and approval, plan-review, and question requests — including while the page is visible; the in-page watcher does not deliver those events. While Web Push is not `active` (including `syncing`, `retrying`, `error`, `unavailable`, `inactive`, and `unsupported`), the in-page watcher no longer suppresses those events and delivers them locally when the stored preference and permission allow; a concurrent push the Host still sends during a transition or retry can duplicate the alert, but no event is lost. Client-only pending interactions, such as generic `input`, remain in-page-only and are delivered even when the page is hidden.

Each notification carries the Session's display title, a localized event body, the application icon, and the Session identity in its data. Selecting it focuses an existing application window and asks the page to open that Session through a Service Worker message; when no window exists, the Service Worker opens the application with `#session=<id>` so the plugin opens the Session after boot. A page-owned `Notification` is used when no Service Worker registration provides `showNotification`.

### Host Web Push service

The Host service detects new completed turns from `session/event` `turn/end` events and pending input requests from the scoped `approval/request` and `user-questions/request` waterfalls. It starts from live events, not history: restored Sessions and requests already pending when the service starts produce no notification. A repeated or lower turn number is ignored. A user-question request is classified as `plan-review` only when the batch has exactly one question with `intent.kind === 'plan-review'` and `detail`, `multiSelect !== true`, at most two options, and an option whose label equals `intent.approve`; otherwise it is `question`. This matches the Client plan-review card. The effective pending interaction follows the same Client precedence (plan review above question above approval), so a lower-precedence request alerts only when it becomes the Session's effective request. Notification text uses the locale retained with each browser subscription; the title is the Session display title, truncated to the UTF-8 byte budget. The payload contains only `version`, `sessionId`, `title`, `body`, and `tag`; no conversation content beyond that title and event body is sent.

The browser subscribes through `PushManager` with the Host's VAPID public key only while the notification preference is on and browser permission is `granted`. It registers the subscription and active locale with the Host, updates the locale when it changes, and removes both its browser subscription and its Host record when the preference is disabled or permission is revoked. Registration, locale updates, and removal run through one reconcile queue with a remembered endpoint. A transient failure — Host `info` or gateway/auth failure, Service Worker registration or subscription failure, or a Host `unavailable` response — preserves the browser subscription, the Host record, and the remembered endpoint; the page reports `retrying` (or `error` without an accepted subscription) and retries on `online`, focus/visibility return, and bounded backoff. Only disabling the preference, losing permission, or a definitive Host `disabled` response unsubscribes both sides. Removal queries the current `PushManager` subscription before any remembered-endpoint check, so a subscription whose localStorage was cleared is still removed. If Host removal fails, the browser unsubscribe still proceeds and the endpoint stays in a persisted pending-removal list retried on `online`, focus/visibility return, and the next reconcile. A subscription is keyed by its push service endpoint, so multiple browsers and devices are independent; on a later visit the plugin replaces a stale application-server key and removes the previous endpoint.

The Host accepts only bounded public HTTPS endpoints with no userinfo, IP literal, or `localhost` host, only the default `443` port, RFC 8291 key lengths, and bounded locales; it retains at most 32 subscriptions, each with the newest keys, expiry, locale, and timestamps. Push requests refuse redirects (`redirect: 'error'`) so a signed request cannot move to another origin. Deliveries that the push service reports as `404` or `410` are pruned; other failures are logged without endpoints, keys, titles, or payload content and do not stop other subscriptions or Session work. VAPID keys and subscriptions are persisted under `$DSH_HOME/state/client-ui-session-notifications` using `@deepseek-ai/dsh-home-paths`: the default child resolves from the profile home when present, otherwise `$DSH_HOME`, and an explicit `storageDir` expands a leading `~`. Files are written atomically with `0600` permissions in a `0700` directory. VAPID creation and every subscription read-modify-write take a cross-process file lock, re-read the current file under the lock, and mutate only the latest records; delivery reads the current persisted subscriptions for each send. Malformed stored records are dropped. Lock timeouts and storage failures surface as safe `SessionPushError` failures without exposing file contents. The complete push payload is capped at 3993 bytes: `sessionId` is retained in full, the title is truncated within `titleMaxBytes`, the fallback title fits the same budget, and an overlong tag is hashed. If even the minimum payload for a subscription exceeds the cap, that draft is skipped with a safe warning rather than encrypted. The Host's default VAPID contact is the project repository URL.

The service's deployment fields are validated `Config` fields: `enabled` (default `true`), `subject` (default `https://github.com/deepseek-ai/deepseek-harness`), optional `publicKey` and `privateKey` overrides (must be supplied together), `storageDir` (default `$DSH_HOME/state/client-ui-session-notifications`), `maxSubscriptions` (default `32`), `titleMaxBytes` (default `120`), `ttlSeconds` (default `86400`), and `sendTimeoutMs` (default `10000`). When disabled, `info()` reports `reason: 'disabled'`, `subscribe` is unavailable, and keys are not generated; `unsubscribe` still durably removes the endpoint under the file lock, so re-enabling does not resurrect it. A malformed persisted key file or unavailable storage makes `info()` report `reason: 'unavailable'` instead of failing the Host; the page keeps its retry and local fallback behavior.

<a id="the-notification-preference"></a>
### The notification preference

General Settings' Notifications group receives one **Session notifications** row. The row is a switch plus the permission problem when the browser has blocked the site, the active, retrying, or failed background handoff state, and the iOS Home Screen installation hint when the browser is iOS Safari outside an installed web app. The enabled preference is stored per browser under `dsh.session-notifications.enabled.v1` and defaults to on, so a permission granted outside the page takes effect immediately. Switching it on while permission is still undecided requests browser permission; the switch disables while that request is open and while permission is denied. Notifications are delivered only when the stored preference is on and permission is `granted`. Permission changes from browser site settings are followed through the Permissions API where available and are re-read on later enables otherwise.

When Web Push is `active`, the in-page watcher suppresses Host-pushed events regardless of page visibility, and the Service Worker shows a pushed notification unless a focused, visible same-scope page confirms that its main view is currently showing that Session. The Service Worker asks only visible, focused windows over a transferred `MessagePort` with a one-second timeout; no response, a timeout, a frozen or closed page, a different Session, or malformed data shows the notification. When Web Push is not `active`, the in-page watcher delivers Host-pushed events locally and can duplicate a concurrent push during transitions or retries; client-only pending interactions remain in-page-only and are still delivered when hidden. When Web Push is unsupported, unavailable, disabled, inactive, syncing, retrying, or in error, the local path is not suppressed.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`SessionNotificationSource` owns the snapshot store behind the Settings row, permission observation, the stored preference, and in-page delivery. It prefers `ServiceWorkerRegistration.showNotification` with a per-Session tag and `renotify` so a replacement alerts; otherwise it constructs a page `Notification` and routes its click through the same Session-opening callback. Disposal removes the permission listener and awaits in-flight display handoffs.

`SessionPushSync` owns the browser subscription state shown in Settings. It reconciles when the preference, permission, locale, online state, focus/visibility, or a Service Worker subscription-change message changes, periodically revalidates an `active` setup every 60 seconds, and serializes locale sync through the same queue as enable, disable, and rotation. It compares the existing subscription's application-server key with the Host key, replaces a stale subscription, registers the endpoint and locale through `ctx.remote.sessionPush`, and remembers the previous endpoint in localStorage. Transient failures preserve the subscription and schedule bounded retries; a definitive `disabled` Host response or authoritative disable/permission loss removes both sides, and failed Host removals are retried from a persisted pending list. The states are `unsupported`, `unavailable`, `inactive`, `syncing`, `active`, `retrying`, and `error`. The access-boundary gate `remoteAccess.whenAccess('sessionPush/subscribe')` installs push synchronization only for a Peer allowed to use the Host endpoint.

`installSessionNotificationWatcher` compares consecutive status-table snapshots. It resets observations whenever reading readiness drops and seeds the first ready snapshot without notifying. Completion changes are detected by the monotonically increasing `completedTurn` plus the status table's failure flag; input changes are detected by a changed `pendingInteraction.key`. The watcher and the page-side visibility responder share `viewedSession`, the exact visible, focused, open main-view check used by reading acknowledgements.

The Host `SessionPushService` registers listeners as Cordis effects. `PushSubscriptionStore` and `VapidKeyStore` lock each read-modify-write with `@deepseek-ai/dsh-atomic-write` `withFileLock`, re-read the current file under the lock, write atomically with `0600` files in a `0700` directory, and drop malformed stored records. `PushDelivery` reads the current persisted subscriptions for each delivery, builds one localized payload per subscription under the 3993-byte cap, sends through an injectable transport backed by `@block65/webcrypto-web-push`, prunes `404`/`410` endpoints, contains failures, and refuses redirects. Disposal marks the service closing, awaits in-flight deliveries, and leaves retained subscriptions and keys on disk. Subscription mutation methods are ordinary generated Remote methods over the existing authenticated Gateway and touch the `global` resource, so only the owner Peer can call them.

The Service Worker owns the `notificationclick`, `push`, and `pushsubscriptionchange` handlers. `push` parses JSON payloads defensively, ignores malformed messages, asks focused visible same-scope windows whether their main view shows the payload's Session over a `MessageChannel` with a short timeout, suppresses only on a confirmed match, and shows otherwise. `notificationclick` focuses an existing window or opens the application with the Session hash. `pushsubscriptionchange` re-subscribes with the old options when `newSubscription == null` and old `applicationServerKey` options exist, then posts `dsh:push-subscription-changed` to open same-scope windows so a page resyncs the Host; with no open window, the next page visit re-synchronizes the Host record.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Session status](../ui-session-status/README.md) — the Host reading records, running state, and pending interactions this package observes.
- [Workspace navigation](../ui-workspace/README.md) — opens the Session named by a notification.
- [Settings shell and General groups](../ui-settings-general/README.md) — owns the Notifications group and its item slot.
- [Client locale](../locale/README.md) — registers the notification dictionaries and resolves the active language.
- [Remote access](../../api/remote-access/README.md) — the owner-only access rules over generated Remote methods.

-----

<a id="model-experience"></a>
## Model Experience

None, as browser notifications, Web Push delivery, and the preference add no tools, prompts, or Session events.

#### KV Cache effect

None; the package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define notification delivery and the browser preference:

- **Host must be running** — Web Push is sent by the running Host over the browser's push service. After the Host stops, no further notifications are sent; a later page visit re-registers a rotated subscription but does not replay missed events.
- **Installed PWA and HTTPS** — iOS requires iOS 16.4 or later and a Home Screen web app for Web Push; a normal Safari tab shows the installation hint instead. Browsers require a secure context, and some browsers or private modes expose no PushManager or refuse a subscription, in which case the page falls back to in-page notifications.
- **Cloudflare Access and remote access** — browser subscription and locale calls use the normal authenticated Host API, so a Cloudflare Access session is still required to manage settings and subscriptions. Push delivery itself goes from the Host to the browser's push service and then to the browser, not through the application reverse proxy. LiveShare viewers and other non-owner Peers cannot register or remove subscriptions.
- **Pending requests, ownership, and duplicate alerts** — Host push alerts for the built-in approval, plan-review, and question request events; a client-only pending interaction has no Host event and stays in-page only, delivered even when hidden. While Web Push is `active`, Host-pushed events use the push path only; if push service delivery fails in that state, those events are not duplicated locally. While Web Push is not `active` (including `syncing`, `retrying`, `error`, and `unavailable`), in-page delivery resumes and can duplicate a push the Host still sends during the transition or retry; transitions and retries therefore trade possible duplicate alerts for no missed Host-pushed notifications. A notification is created when the request arrives, so a request answered by an automated answerer before display can still leave a notification.
- **Subscription rotation and removal** — the Service Worker posts a resync message to open pages and tries the old subscription options when `pushsubscriptionchange` carries `newSubscription == null`; without an open page, the Host still holds the old endpoint until the next page visit syncs and removes it. Failed Host removals are retried from browser storage on later online/focus/visibility events and reloads. Losing `vapid.json` or changing VAPID keys invalidates existing browser subscriptions until each browser visits again.
- **Push endpoint policy** — custom and self-hosted push services are supported without a provider allowlist, but their endpoints must be public HTTPS on the default port with no userinfo and not an IP literal or `localhost`; signed requests refuse redirects.
- **Browser and carrier surface** — Desktop and LiveShare viewers skip the plugin. The browser must expose the Notification API; a browser that denies permission or the system focus mode suppresses display without removing the in-page status.
- **Main-view visibility** — the foreground check follows main-view retention and open state, so a settings or auxiliary panel covering the Conversation can suppress a notification for that Session.
- **Per-browser preference** — the enablement preference belongs to one browser profile and is not synchronized through Host settings; clearing site data resets it to on.
- **One notification per Session** — a new notification replaces the earlier one for the same Session, and `renotify` support varies by browser.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
