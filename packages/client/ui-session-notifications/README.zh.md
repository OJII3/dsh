---
description: "在回合结束或会话等待输入时发送浏览器通知，并提供常规设置中的通知偏好。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-session-notifications

[English](README.md) | 中文

## 概述

使用本包，在回合结束或会话开始等待输入时通过浏览器原生通知提醒用户。它还在**设置 → 常规 → 通知**中提供**桌面通知**开关。点击通知会聚焦应用并打开对应会话。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

Web bundle 的 `ui-session-notifications` 行加载空的宿主面和浏览器插件。浏览器插件注入 `sessions`、`slots`、`locale`、`uiSession`、`uiSession:sessionStatus` 和 `uiWorkspace`。桌面端载体与 LiveShare 查看者不会激活它；没有浏览器 Notification API 的页面不注册设置行。

浏览器插件观察[会话状态表](../ui-session-status/README.zh.md)。宿主阅读基线到达后，它静默记录当前完成轮次和待交互请求，随后为每个新完成的回合和每个新发布的输入请求显示一条通知。即使之前的完成仍未读，宿主推进轮次号仍会触发通知。状态表标记为失败的回合使用失败文案。可见且聚焦的主视图正文正在显示的会话会被跳过，避免重复前台对话中的提示。

每条通知携带会话显示标题、本地化事件正文、应用图标以及 data 中的会话身份。选择通知会聚焦已有应用窗口，并通过 Service Worker 消息请求页面打开该会话；没有窗口时，Service Worker 以 `#session=<id>` 打开应用，插件在启动后打开该会话。没有 Service Worker 注册可调用 `showNotification` 时，使用页面自有的 `Notification`。

<a id="the-notification-preference"></a>
### 通知偏好

常规设置的“通知”分组接收一个**桌面通知**行。该行是一个开关，并在浏览器阻止该站点时显示权限问题。启用偏好按浏览器保存在 `dsh.session-notifications.enabled.v1`，默认开启，因此在页面外授予的权限会立即生效。权限仍未决定时打开开关会请求浏览器权限；请求进行期间以及权限被拒绝时开关禁用。只有保存的偏好开启且权限为 `granted` 时才发送通知。支持时通过 Permissions API 跟随浏览器站点设置中的权限变化，否则会在后续启用时重新读取权限。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`SessionNotificationSource` 持有设置行背后的快照 store、权限观察、保存的偏好与发送逻辑。它优先调用 `ServiceWorkerRegistration.showNotification`，用按会话区分的 tag 和 `renotify` 让替换显示继续提醒；否则构造页面 `Notification`，并让其点击走同一个打开会话的回调。卸载会移除权限监听并等待正在进行的显示交付。

`installSessionNotificationWatcher` 比较连续的状态表快照。阅读就绪状态降下时清空观察，并静默记录第一个就绪快照。完成变化通过单调递增的 `completedTurn` 和状态表的失败标记检测；输入变化通过 `pendingInteraction.key` 变化检测。与阅读确认相同的可见、聚焦主视图检查会抑制前台会话的通知。

Service Worker 拥有 `notificationclick` 处理逻辑。它寻找同作用域窗口、聚焦并发送 `{ type: 'dsh:session-notification', sessionId }`，否则打开带会话 hash 的新作用域 URL。页面安装一个 Worker 消息监听器，并消费一次启动用的 `#session=` hash，同时保留其他 hash 字段和历史状态。

</details>

-----

<a id="further-exploration"></a>
## 进一步阅读

- [会话状态](../ui-session-status/README.zh.md)——本包观察的宿主阅读记录、运行状态与待交互请求。
- [工作区导航](../ui-workspace/README.zh.md)——打开通知指向的会话。
- [设置壳与常规分组](../ui-settings-general/README.zh.md)——拥有“通知”分组及其条目 slot。
- [客户端本地化](../locale/README.zh.md)——注册通知词典并解析当前语言。

-----

<a id="model-experience"></a>
## 模型体验

无；浏览器通知和该偏好不添加工具、提示词或会话事件。

#### KV Cache effect

无；本包既不组装也不发送提供方请求。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

这些限制定义了通知交付与浏览器偏好：

- **页面生命周期**——通知使用运行中的页面及其 Service Worker，且宿主连接必须存活。页面关闭、挂起或离线后不会送达；为已关闭 PWA 提供 Web Push 属于后续工作。
- **浏览器与载体范围**——桌面端与 LiveShare 查看者跳过本插件。浏览器必须提供 Notification API；浏览器拒绝权限或系统专注模式会抑制显示，但不会移除页面内状态。
- **主视图可见性**——前台检查依据主视图保留状态和打开状态，因此遮住对话的设置或辅助面板仍可能抑制该会话的通知。
- **按浏览器保存的偏好**——启用偏好属于单个浏览器配置，不通过宿主设置同步；清除站点数据会将其重置为开启。
- **每个会话一条通知**——新通知替换同一会话的旧通知，`renotify` 支持程度因浏览器而异。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
