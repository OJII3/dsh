---
description: "Browser notifications for completed turns and Session input requests, with the General Settings notification preference."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-session-notifications

English | [中文](README.zh.md)

## Summary

Use this package to notify users through the browser's native notification surface when a turn ends or a Session begins waiting for input. It also contributes the **Desktop notifications** switch to **Settings → General → Notifications**. Notification clicks focus the application and open the affected Session.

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

The Web bundle's `ui-session-notifications` row loads the empty Host half and the browser plugin. The browser plugin injects `sessions`, `slots`, `locale`, `uiSession`, `uiSession:sessionStatus`, and `uiWorkspace`. Desktop carriers and the LiveShare viewer do not activate it, and a page without the browser Notification API registers no Settings row.

The browser plugin watches the [Session status table](../ui-session-status/README.md). After the Host reading baseline arrives, it seeds the current completions and pending interactions silently, then shows one notification for each newly completed turn and each newly published input request. A completion that advances the Host's turn number notifies even while an earlier completion remains unread. A turn shown as failed in the status table uses the failure copy. The Session shown by the visible, focused main view in its open body is skipped, so foreground work does not duplicate the in-app conversation.

Each notification carries the Session's display title, a localized event body, the application icon, and the Session identity in its data. Selecting it focuses an existing application window and asks the page to open that Session through a Service Worker message; when no window exists, the Service Worker opens the application with `#session=<id>` so the plugin opens the Session after boot. A page-owned `Notification` is used when no Service Worker registration provides `showNotification`.

<a id="the-notification-preference"></a>
### The notification preference

General Settings' Notifications group receives one **Desktop notifications** row. The row is a switch plus the permission problem when the browser has blocked the site. The enabled preference is stored per browser under `dsh.session-notifications.enabled.v1` and defaults to on, so a permission granted outside the page takes effect immediately. Switching it on while permission is still undecided requests browser permission; the switch disables while that request is open and while permission is denied. Notifications are delivered only when the stored preference is on and permission is `granted`. Permission changes from browser site settings are followed through the Permissions API where available and are re-read on later enables otherwise.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`SessionNotificationSource` owns the snapshot store behind the Settings row, permission observation, the stored preference, and delivery. It prefers `ServiceWorkerRegistration.showNotification` with a per-Session tag and `renotify` so a replacement alerts; otherwise it constructs a page `Notification` and routes its click through the same Session-opening callback. Disposal removes the permission listener and awaits in-flight display handoffs.

`installSessionNotificationWatcher` compares consecutive status-table snapshots. It resets observations whenever reading readiness drops and seeds the first ready snapshot without notifying. Completion changes are detected by the monotonically increasing `completedTurn` plus the status table's failure flag; input changes are detected by a changed `pendingInteraction.key`. The same visible, focused main-view check used by reading acknowledgements suppresses foreground Sessions.

The Service Worker owns the `notificationclick` handler. It finds a same-scope window, focuses it, posts `{ type: 'dsh:session-notification', sessionId }`, or opens a new scope URL with the Session hash. The page installs one Worker message listener and consumes a launch `#session=` hash once, preserving unrelated hash fields and history state.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Session status](../ui-session-status/README.md) — the Host reading records, running state, and pending interactions this package observes.
- [Workspace navigation](../ui-workspace/README.md) — opens the Session named by a notification.
- [Settings shell and General groups](../ui-settings-general/README.md) — owns the Notifications group and its item slot.
- [Client locale](../locale/README.md) — registers the notification dictionaries and resolves the active language.

-----

<a id="model-experience"></a>
## Model Experience

None, as browser notifications and the preference add no tools, prompts, or Session events.

#### KV Cache effect

None; the package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define notification delivery and the browser preference:

- **Page lifetime** — notifications use the running page and its Service Worker while the Host connection is live. Nothing is delivered after the page is closed, suspended, or offline; Web Push delivery for a closed PWA is deferred.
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
