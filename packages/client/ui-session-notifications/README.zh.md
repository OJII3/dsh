---
description: "页面内浏览器提醒与运行中宿主发出的 Web Push 投递，并提供常规设置中的通知偏好。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-session-notifications

[English](README.md) | 中文

## 概述

使用本包，在回合结束或会话开始等待输入时通知用户。运行中的页面通过观察器显示浏览器原生通知；宿主运行时还持有 Web Push 订阅，使手机或浏览器在应用关闭、置于后台或锁屏后也能收到同样的通知。它还在**设置 → 常规 → 通知**中提供**会话通知**开关。点击通知会聚焦应用并打开对应会话。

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

Web bundle 的 `ui-session-notifications` 行加载宿主服务和浏览器插件。浏览器插件注入 `sessions`、`slots`、`locale`、`uiSession`、`uiSession:sessionStatus`、`uiWorkspace`、`remote:sessionPush`、`remote` 和 `remoteAccess`。桌面端载体与 LiveShare 查看者不会激活它；没有浏览器 Notification API 的页面不注册设置行。宿主服务拥有生成的 `sessionPush` Remote 命名空间，只向用户自己的浏览器订阅发送 Web Push。

浏览器插件观察[会话状态表](../ui-session-status/README.zh.md)。宿主阅读基线到达后，它静默记录当前完成轮次和待交互请求，随后为每个新完成的回合和每个新发布的输入请求显示一条通知。即使之前的完成仍未读，宿主推进轮次号仍会触发通知。状态表标记为失败的回合使用失败文案。页面内路径会跳过可见且聚焦的主视图正文正在显示的会话。持久化头部 `origin` 为 `subagent` 的会话不产生页面内或 Web Push 通知。当 Web Push 处于 `active` 时，Service Worker 推送路径是宿主推送事件——回合完成以及批准、计划审阅和问题请求——的唯一交付路径，包括页面可见时；页面内观察器不再交付这些事件。当 Web Push 不是 `active`（包括 `syncing`、`retrying`、`error`、`unavailable`、`inactive` 和 `unsupported`）时，页面内观察器不再抑制这些事件，并在保存的偏好和权限允许时本地交付；过渡或重试期间宿主仍可能发送的并发推送会造成重复提醒，但不会丢失事件。仅存在于客户端的待交互请求（例如通用 `input`）仍只在页面内处理，即使页面隐藏也会交付。

每条通知携带会话显示标题、本地化事件正文、应用图标以及 data 中的会话身份。选择通知会聚焦已有应用窗口，并通过 Service Worker 消息请求页面打开该会话；没有窗口时，Service Worker 以 `#session=<id>` 打开应用，插件在启动后打开该会话。没有 Service Worker 注册可调用 `showNotification` 时，使用页面自有的 `Notification`。

### 宿主 Web Push 服务

宿主服务从 `session/event` 的 `turn/end` 事件检测新完成的回合，并从受作用域的 `approval/request` 和 `user-questions/request` 瀑布事件检测待处理输入请求。它只从实时事件开始，不回放历史：已恢复的会话以及服务启动时已经待处理的请求不会产生通知。重复或更低的轮次号会被忽略。只有请求批次恰好包含一个问题、`intent.kind === 'plan-review'` 且带有 `detail`、`multiSelect !== true`、选项不超过两个，并且存在标签等于 `intent.approve` 的选项时，用户问题请求才会被归类为 `plan-review`；否则归类为 `question`。这与客户端计划审阅卡片一致。有效待交互请求遵循相同的客户端优先级（计划审阅高于问题高于批准），因此较低优先级的请求只有在成为会话当前有效请求时才提醒。通知文本使用随每个浏览器订阅保存的语言；标题是会话显示标题，按 UTF-8 字节预算截断。负载只包含 `version`、`sessionId`、`title`、`body` 和 `tag`。除该标题和事件正文外，不发送任何对话内容。

浏览器仅在通知偏好开启且浏览器权限为 `granted` 时使用宿主 VAPID 公钥通过 `PushManager` 订阅；它会把订阅和当前语言注册到宿主，在语言变化时更新语言，并在偏好关闭或权限撤销时移除浏览器订阅和宿主记录。注册、语言更新和移除共用一个协调队列，并记住端点。临时失败——宿主 `info` 或 Gateway/认证失败、Service Worker 注册或订阅失败，或宿主返回 `unavailable`——会保留浏览器订阅、宿主记录和记住的端点；页面报告 `retrying`（没有已接受订阅时为 `error`），并在 `online`、焦点/可见性恢复和有界退避时重试。只有关闭偏好、失去权限或宿主明确返回 `disabled` 时才会同时注销两侧。移除操作在任何记住端点检查之前先查询当前 `PushManager` 订阅，因此 localStorage 被清除后的订阅仍会被移除。如果宿主移除失败，浏览器注销仍会继续，端点保留在持久化待移除列表中，并在 `online`、焦点/可见性恢复和下次协调时重试。订阅以推送服务端点为键，因此多个浏览器和设备彼此独立；之后的页面访问会替换过期的应用服务器密钥并移除之前的端点。

宿主只接受有界公网 HTTPS 端点（不含 userinfo、IP 字面量或 `localhost` 主机，仅允许默认 `443` 端口）、RFC 8291 密钥长度和有界语言；最多保留 32 个订阅，每个保存最新的密钥、过期时间、语言和时间戳。推送请求拒绝重定向（`redirect: 'error'`），因此已签名请求无法转移到其他源。推送服务报告 `404` 或 `410` 的投递会被清理；其他失败只记录状态或类别，不记录端点、密钥、标题或负载内容，也不会阻止其他订阅或会话工作。VAPID 密钥和订阅通过 `@deepseek-ai/dsh-home-paths` 保存在 `$DSH_HOME/state/client-ui-session-notifications` 下：默认子路径优先使用 profile 的 home，否则使用 `$DSH_HOME`，显式 `storageDir` 会展开开头的 `~`。文件以 `0600` 权限原子写入 `0700` 目录。VAPID 创建和每次订阅读取-修改-写入都会获取跨进程文件锁，在锁内重新读取当前文件，并只修改最新记录；投递每次发送都会读取当前持久化订阅。格式错误的已存记录会被丢弃。锁超时和存储失败会以安全的 `SessionPushError` 失败呈现，不暴露文件内容。完整推送负载上限为 3993 字节：`sessionId` 完整保留，标题在 `titleMaxBytes` 内截断，回退标题也符合同一预算，过长的 tag 会被哈希。如果某个订阅即使使用最小负载也超出上限，则跳过该草稿并记录安全警告，而不会加密发送。宿主的默认 VAPID 联系地址是项目仓库 URL。

服务的部署字段是经过验证的 `Config` 字段：`enabled`（默认 `true`）、`subject`（默认 `https://github.com/deepseek-ai/deepseek-harness`）、可选的 `publicKey` 和 `privateKey` 覆盖项（必须成对提供）、`storageDir`（默认 `$DSH_HOME/state/client-ui-session-notifications`）、`maxSubscriptions`（默认 `32`）、`titleMaxBytes`（默认 `120`）、`ttlSeconds`（默认 `86400`）和 `sendTimeoutMs`（默认 `10000`）。禁用时 `info()` 返回 `reason: 'disabled'`，`subscribe` 不可用，也不会生成密钥；`unsubscribe` 仍会在文件锁下持久移除该端点，因此重新启用不会让它复活。损坏的持久化密钥文件或不可用的存储会让 `info()` 返回 `reason: 'unavailable'`，而不会使宿主失败；页面保留重试和本地回退行为。

<a id="the-notification-preference"></a>
### 通知偏好

常规设置的“通知”分组接收一个**会话通知**行。该行是一个开关，并在浏览器阻止该站点时显示权限问题、显示后台交接的启用、重试或失败状态，以及在 iOS Safari 未安装为 Web 应用时显示主屏幕安装提示。启用偏好按浏览器保存在 `dsh.session-notifications.enabled.v1`，默认开启，因此在页面外授予的权限会立即生效。权限仍未决定时打开开关会请求浏览器权限；请求进行期间以及权限被拒绝时开关禁用。只有保存的偏好开启且权限为 `granted` 时才发送通知。支持时通过 Permissions API 跟随浏览器站点设置中的权限变化，否则会在后续启用时重新读取权限。

当 Web Push 处于 `active` 时，页面内观察器无论页面是否可见都会抑制宿主推送事件；Service Worker 会显示推送通知，除非某个聚焦且可见的同作用域页面确认其主视图当前正在显示该会话。Service Worker 只通过转移的 `MessagePort` 询问可见且聚焦的窗口，并设一秒超时；无响应、超时、页面冻结或关闭、显示其他会话或数据格式错误时都会显示通知。当 Web Push 不是 `active` 时，页面内观察器会本地交付宿主推送事件，并可能在过渡或重试期间与并发推送重复；仅存在于客户端的待交互请求仍只在页面内处理，即使页面隐藏也会交付。当 Web Push 不受支持、不可用、已禁用、未启用、正在同步、正在重试或处于错误状态时，本地路径不会被抑制。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`SessionNotificationSource` 持有设置行背后的快照 store、权限观察、保存的偏好与页面内发送逻辑。它优先调用 `ServiceWorkerRegistration.showNotification`，用按会话区分的 tag 和 `renotify` 让替换显示继续提醒；否则构造页面 `Notification`，并让其点击走同一个打开会话的回调。卸载会移除权限监听并等待正在进行的显示交付。

`SessionPushSync` 持有设置中显示的浏览器订阅状态。它在偏好、权限、语言、在线状态、焦点/可见性或 Service Worker 订阅变化消息改变时进行协调，并每 60 秒定期重新验证 `active` 设置，同时把语言同步与启用、禁用和轮换放入同一队列串行执行。它比较现有订阅的 application-server key 与宿主密钥，替换过期订阅，通过 `ctx.remote.sessionPush` 注册端点和语言，并在 localStorage 中记住之前的端点。临时失败会保留订阅并安排有界重试；宿主明确的 `disabled` 响应或权威禁用/权限丢失会移除两侧，宿主移除失败则通过持久化待移除列表重试。状态包括 `unsupported`、`unavailable`、`inactive`、`syncing`、`active`、`retrying` 和 `error`。访问边界检查 `remoteAccess.whenAccess('sessionPush/subscribe')` 只为有权使用宿主端点的 Peer 安装推送同步。

`installSessionNotificationWatcher` 比较连续的状态表快照。阅读就绪状态降下时清空观察，并静默记录第一个就绪快照。完成变化通过单调递增的 `completedTurn` 和状态表的失败标记检测；输入变化通过 `pendingInteraction.key` 变化检测。观察器和页面侧可见性响应器共用 `viewedSession`，也就是阅读确认使用的可见、聚焦、已打开主视图检查。

宿主 `SessionPushService` 将监听器注册为 Cordis effect。`PushSubscriptionStore` 和 `VapidKeyStore` 使用 `@deepseek-ai/dsh-atomic-write` 的 `withFileLock` 锁定每次读取-修改-写入，在锁内重新读取当前文件，以 `0600` 文件和 `0700` 目录原子写入，并丢弃格式错误的已存记录。`PushDelivery` 每次投递读取当前持久化订阅，为每个订阅构建符合 3993 字节上限的本地化负载，通过由 `@block65/webcrypto-web-push` 支持的注入式传输发送，清理 `404`/`410` 端点，隔离失败并拒绝重定向。释放时会标记服务正在关闭、等待进行中的投递，并保留磁盘上的订阅和密钥。订阅变更方法是经过现有认证 Gateway 的普通生成 Remote 方法，作用于 `global` 资源，因此只有所有者 Peer 可以调用。

Service Worker 拥有 `notificationclick`、`push` 和 `pushsubscriptionchange` 处理逻辑。`push` 防御性解析 JSON 负载，忽略格式错误的消息，通过带短超时的 `MessageChannel` 询问聚焦且可见的同作用域窗口其主视图是否显示负载中的会话，只在确认匹配时抑制，否则显示通知。`notificationclick` 聚焦已有窗口，或以会话 hash 打开应用。`pushsubscriptionchange` 在 `newSubscription == null` 且存在旧 `applicationServerKey` 选项时用旧选项重新订阅，然后向已打开的同作用域窗口发送 `dsh:push-subscription-changed` 以便页面重新同步宿主；没有打开的窗口时，下一次页面访问会重新同步宿主记录。

</details>

-----

<a id="further-exploration"></a>
## 进一步阅读

- [会话状态](../ui-session-status/README.zh.md)——本包观察的宿主阅读记录、运行状态与待交互请求。
- [工作区导航](../ui-workspace/README.zh.md)——打开通知指向的会话。
- [设置壳与常规分组](../ui-settings-general/README.zh.md)——拥有“通知”分组及其条目 slot。
- [客户端本地化](../locale/README.zh.md)——注册通知词典并解析当前语言。
- [远程访问](../../api/remote-access/README.zh.md)——生成 Remote 方法上的仅所有者访问规则。

-----

<a id="model-experience"></a>
## 模型体验

无；浏览器通知、Web Push 投递和该偏好不添加工具、提示词或会话事件。

#### KV Cache effect

无；本包既不组装也不发送提供方请求。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

这些限制定义了通知交付与浏览器偏好：

- **宿主必须运行**——Web Push 由运行中的宿主通过浏览器推送服务发送。宿主停止后不会发送后续通知；之后的页面访问会重新注册已轮换的订阅，但不会重放错过的通知。
- **已安装 PWA 与 HTTPS**——iOS 需要 iOS 16.4 或更高版本以及主屏幕 Web 应用才能使用 Web Push；普通 Safari 标签页会显示安装提示。浏览器需要安全上下文，部分浏览器或隐私模式不提供 PushManager 或拒绝订阅，此时页面回退到页面内通知。
- **Cloudflare Access 与远程访问**——浏览器订阅和语言调用使用正常的已认证宿主 API，因此管理设置和订阅仍需 Cloudflare Access 会话。推送投递本身由宿主发往浏览器推送服务再到达浏览器，不经过应用反向代理。LiveShare 查看者和其他非所有者 Peer 不能注册或移除订阅。
- **待处理请求、归属与重复提醒**——宿主推送提醒内置的批准、计划审阅和问题请求事件；仅存在于客户端的待交互请求没有宿主事件，只保留在页面内，即使隐藏也会交付。当 Web Push 处于 `active` 时，宿主推送事件只走推送路径；如果推送服务在该状态下投递失败，这些事件不会在本地重复显示。当 Web Push 不是 `active`（包括 `syncing`、`retrying`、`error` 和 `unavailable`）时，页面内交付恢复，可能在过渡或重试期间与宿主仍发送的推送重复；这种过渡与重试以可能重复提醒换取不错过宿主推送通知。通知在请求到达时创建，因此被自动应答器立即回答的请求仍可能留下通知。
- **订阅轮换与移除**——当 `pushsubscriptionchange` 携带 `newSubscription == null` 时，Service Worker 向已打开的页面发送重新同步消息并尝试旧订阅选项；没有打开的页面时，宿主仍保留旧端点，直到下一次页面访问同步并移除它。宿主移除失败会从浏览器存储在后续 online/焦点/可见性事件和重新加载时重试。丢失 `vapid.json` 或更换 VAPID 密钥会使现有浏览器订阅失效，直到各浏览器再次访问。
- **推送端点策略**——支持自定义和自托管推送服务，不设服务提供商白名单，但端点必须是默认端口的公网 HTTPS，不含 userinfo，且不是 IP 字面量或 `localhost`；已签名请求拒绝重定向。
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
