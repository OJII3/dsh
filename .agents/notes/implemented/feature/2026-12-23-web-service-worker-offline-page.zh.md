# Agent Note: Web service worker and offline page

Status: implemented

[English](2026-12-23-web-service-worker-offline-page.md) | 中文

## Problem

Web 构建已经提供安装元数据与可直接用于启动器的图标，浏览器因此可以将它添加到主屏幕。但 Host 不可达时，已安装的应用仍会打开浏览器的网络错误页，设置界面也没有触发浏览器安装提示的入口。此前的[安装清单记录](../../archived/feature/2026-08-06-web-install-manifest.md)拒绝引入 service worker，因为没有定义失效、失败行为和升级语义就缓存外壳，会承诺应用无法兑现的离线约定。应用的 index 按获准的 Peer 渲染并携带启动数据，客户端插件 bundle 又是动态 Host 资源，因此把所有响应都视为可缓存还会保存需要认证的内容或过期内容。

## Decision

`apps/web` 在 `offline.html` 旁生成 `sw.js`。构建会把产物外壳和 public 目录的摘要替换进 worker 的版本占位符，因此每次构建都会启用新的 `dsh-web-shell-*` 缓存，并在激活时删除旧的 shell 缓存。worker 只预缓存 `offline.html`；它缓存注册作用域下 `assets/` 目录中同源 GET 请求的成功 200 响应，而需要认证的 index、API 请求、插件 bundle 以及所有非 GET 请求都留在网络路径。顶级文档导航请求始终先访问网络，只在网络失败时回退到已缓存的离线页，因此离线启动不会展示过期 index，也不会在没有 Host 时展示会话界面。框架导航留给浏览器，让 Host 的请求信任检查仍能看到其框架目的地。

`apps/web/public/offline.html` 自包含，跟随系统配色，并按浏览器语言为八种已交付语言选择标题、正文和重试标签。它说明 Host 不可达并重试当前导航。worker 从浏览器入口按文档基准以同一目录作为作用域注册，因此部署在路径前缀下时，worker、缓存和离线页都留在该挂载点内。Desktop 的 `app://` 外壳和 Liveshare 查看页跳过注册；注册被拒绝或不受支持时，在线页面仍可正常工作。

通用设置中的安装行由 `ui-settings-general` 的 `PwaInstallSource` 拥有；它阻止浏览器默认提示，保存一个延后的提示事件，并发布 standalone、installed、prompt、guidance 和失败状态。该行出现在普通 Web 浏览器中，在 standalone 或已安装页面中隐藏，在 Desktop 和 Liveshare 查看页中不注册。选择“安装”时，如果存在延后的浏览器提示就打开它，否则该行说明浏览器自身的安装选项。提示被拒绝时显示本地化警告，并保留该行可用。

## Alternatives considered

**缓存渲染后的 index 与启动外壳以实现完整离线启动。** index 按 Peer 认证，其启动清单、会话数据和插件资源都来自存活的 Host。提供缓存副本要么把一次准入的页面泄露给另一次准入，要么展示一个无法连接 Host 的外壳，而应用没有可定义的离线会话传输。离线页改为明确说明这一边界。

**缓存所有同源 GET 响应。** 插件 bundle 和 API 响应是会随 Host 版本、profile 或授权状态变化的动态 Host 资源。只有 `assets/` 下带内容哈希的 Vite 资源具有不可变的 URL 身份，因此只缓存该目录。

**保留一个静态 worker 与缓存版本。** 只变更产物资源或离线页时，静态 worker 不会更新，未哈希的 public 文件会继续停留在缓存中。用构建摘要生成版本会让 worker 更新，并在激活时清理旧缓存。

**只在 `beforeinstallprompt` 之后显示安装操作。** 没有该事件的浏览器（包括 iOS Safari 和 Firefox）将永远看不到安装入口。始终显示该行并提供浏览器菜单指引可以覆盖这些浏览器，同时在可用时继续走延后提示的快速路径。

**使用带通用预缓存清单的 PWA 构建插件。** 通用预缓存除非按应用的服务规则定制，否则会把需要认证的 index 或动态插件路径纳入缓存；而该 worker 的行为足够小，可以直接写明。自定义构建步骤只生成一个文件并哈希 public 目录，不增加依赖。

## Consequences

已安装的 Web 应用可以离线启动到说明页面，但加载会话仍需要可达的 Host；离线使用仍是明确的 Host 不可达状态，而不是缓存的会话视图。首次加载的资源只有在 worker 接管页面后才会进入缓存，因此首次访问后立刻断网会看到离线页，之后的访问会复用已缓存的哈希资源。每次构建都会改变缓存版本，并丢弃上一次构建缓存的资源。

安装行会让 Web 设置对话框快照新增一个确定性的通用设置行；Desktop 快照和 Liveshare 查看页不包含它。[`pwa-manifest.e2e.ts`](../../../../apps/web/tests/pwa-manifest.e2e.ts) 检查产出的 worker 版本与离线页，[`pwa-offline.e2e.ts`](../../../../apps/web/tests/pwa-offline.e2e.ts) 在真实浏览器中验证 worker 接管、缓存资源范围、离线导航、恢复以及安装行，包内测试固定提示状态机与行状态。真实设备上的安装与 standalone 启动仍属于设备检查。
