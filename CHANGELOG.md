# 更新日志 · Changelog

本文件记录 `dsh-freepi-lan` 的所有重要变更，中英双语并列。
All notable changes to `dsh-freepi-lan`, in Chinese and English.

版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。
Versioning follows [Semantic Versioning](https://semver.org/).

---

## 0.4.15 — 2026-12-17

### 修复 · Fixed

**切换/新增用户后，对话栏模型选择器旁的额度胶囊不跟着切换（桌面实测）。** 根因：act() 成功只刷新用户列表，从不触发额度胶囊的 refreshQuota——胶囊数据（quota）是旧账号的，切换后一直显示旧额度。现在 act() 成功且路径是 switch/clear-active/threshold 时立即 refreshQuota()。

"After switching or adding a user the quota pill next to the model selector didn't follow the switch (desktop). Root cause: act() refreshed the user list but never triggered the pill's refreshQuota — the pill kept showing the previous account's quota. act() now calls refreshQuota() on success for switch/clear-active/threshold paths.

### 新功能 · New

**设置页加「导出用户池到剪贴板」/「导入用户池（粘贴码）」。** 导出：反代 /__fp-users/export 返回完整用户池（threshold + users 含令牌），客户端 navigator.clipboard.writeText 放剪贴板；导入：输入框粘贴码 → POST /__fp-users/import（同源路由优先，失败降级反代直连）→ 反代 importUsers 合并进池（同 handle 覆盖、缺 installId 的生成独立 ID、threshold 覆盖），导入后列表刷新。跨设备迁移用户池用。

"Settings panel now has Export / Import for the user pool. Export: the proxy's /__fp-users/export returns the full pool (threshold + users with tokens) and the client copies it to the clipboard; Import: paste the code → POST /__fp-users/import (same-origin first, fallback to direct proxy) → importUsers merges it into the pool (same handle overwrites, missing installIds get fresh ones, threshold overwrites) and refreshes the list. For migrating the pool across devices.

---

## 0.4.14 — 2026-12-17

### 修复 · Fixed

**「切换」到别的用户后刷新又变回原账号（桌面实测）。** 根因与 0.4.12 同源：切换时旧横幅 iframe 的 beat 心跳（带旧令牌）在切回后把会话写回原账号——switchUser 只换了会话令牌，从不挡旧令牌心跳。现在切换时给旧令牌记墓碑（同 install_id 的旧令牌 beat 丢弃，新令牌放行），frame 重载无会话后 60 秒兜底解除。

"Switching" to another user then refreshing reverted to the original account (desktop). Same root cause as 0.4.12: the old banner iframe's beat heartbeat (with the old token) wrote the session back to the original account after the switch — switchUser only swapped the session token and never blocked the old-token heartbeat. It now records a tombstone for the old token on switch (beats carrying it are dropped; the new token passes), lifted after a session-less frame reload or 60s.

---

## 0.4.13 — 2026-12-17

### 修复 · Fixed

**登录新账号后，设置界面仍显示老用户「使用中」，新账号不出现（桌面实测）。** 根因：登录 claim 不带 handle，remember 保留会话里旧的 handle，listUsers 的活动会话分支只做了显示层 unshift、从没把新账号登记进用户池——池里只有老账号，新账号的真名（dba1796）拿不到，设置界面按 handle 匹配永远看到老用户。现在活动会话真名与池对不上时，listUsers 先 fetchQuota 拿真名 → reconcilePool 登记进池 → 更新会话记录再显示。

"After logging in as a new account the settings panel still showed the old user as active and the new account never appeared (desktop). Root cause: the login claim carries no handle, so `remember` kept the session's old handle, and listUsers' active-session branch only unshifted a display row — it never registered the fresh account into the user pool. The pool kept only the old account, so the panel matched by handle and always showed the old user. listUsers now fetches the true handle, calls reconcilePool to register it, updates the session record, then renders.

---

## 0.4.12 — 2026-12-17

### 修复 · Fixed

**「新增用户」有成功提示但横幅不出现、重启后旧令牌还在用（桌面+手机两端实测坐实）。** 根因：clear-active 清空会话后，旧横幅 iframe 的 beat 心跳（带旧令牌）在 1~2 秒内把会话写回（remember 不区分主动清空与正常心跳）——日志时序铁证（clear-active → 1.4s 后 `session saved`），sessions.json 里会话始终在，横幅永远拿旧令牌。现在 clear-active 给被清会话记墓碑（install_id→旧令牌），remember 见同令牌心跳直接丢弃；新登录（令牌不同）放行并解除墓碑；frame 重载无会话后 60 秒兜底解除。

"Add user" showed a success note but the banner never appeared and the old token kept working after a restart (confirmed on both desktop and mobile). Root cause: after clear-active deleted the session, the old banner iframe's beat heartbeat (with the old token) wrote the session back within 1~2 seconds — `remember` never distinguished an intentional clear from a normal heartbeat (log forensics: clear-active → `session saved` 1.4s later; sessions.json always kept the session, so the banner kept using the old token). clear-active now records a tombstone (install_id → old token); `remember` drops heartbeat beats carrying that exact token; a fresh login (different token) passes and lifts the tombstone; a frame reload without a session lifts it after 60s as a fallback.

---

## 0.4.11 — 2026-12-17

### 修复 · Fixed

**「新增用户」等写操作仍无反应：不是会话判定，是 WebServer 的 resource 路由在 POST 前 405。** 宿主源码坐实（桌面引擎 0.3.0-rc.2，`dsh-host-webserver/index.ts`）：`serveResource` 只放行 GET/HEAD，任何 POST 在到达插件前就被 WebServer 以 `405 Allow: GET, HEAD` 拦掉——v0.4.10 豁免的 `requestRejection` 在 0.3.0-rc.2 已被官方移除（升级指南 v0.2.2-rc.2 明确列出），旧调用是死代码，根本轮不到它起作用。现在 usersRoute 改走 **handler 注册（`auth: 'required'`）**：认证统一由 WebServer 的 `webserver/authorize` bail 完成（桌面 cookie 与网页 cookie 同一套 `connection.authentication`），POST 直达反代。写操作响应只有状态 JSON、无令牌泄露面。

"Add user" and other write actions still did nothing: not a session check — the WebServer's resource route answers POST with 405 before the plugin ever sees it. Reading the host source (desktop engine 0.3.0-rc.2, `dsh-host-webserver/index.ts`): `serveResource` admits GET/HEAD only, so every POST was refused with `405 Allow: GET, HEAD` at the route layer. Meanwhile `requestRejection` was removed from Connection in 0.2.2-rc.2 (per the official upgrade guide), so the v0.4.10 exemption was dead code that never ran. usersRoute now registers as a **handler (`auth: 'required'`)**: admission is unified through the WebServer's `webserver/authorize` bail (desktop cookie and web cookie share `connection.authentication`), and POSTs reach the proxy directly. Write responses carry only status JSON, no token surface.

**「新增用户」后横幅不出现、重启后旧令牌还在用（手机端实测）。** 根因：frame HTML 改写只在会话存在时把令牌注入横幅 iframe 的 localStorage，会话被清空（clear-active）时从不清理残留的 `fp_session`/`fp_handle`——clear-active 返回 ok:true，横幅 iframe 的 localStorage 却仍拿着旧令牌，登录页不出现、重启后 FreePi 还是旧账号在烧。现在会话为空时 frame 改写同步 `localStorage.removeItem('fp_session')` + `removeItem('fp_handle')`。

After "add user" the banner never appeared and the old token kept working after a restart (observed on mobile). Root cause: the frame HTML rewrite injected the token into the banner iframe's localStorage only while a session existed; when clear-active deleted the session nothing cleaned the stale `fp_session`/`fp_handle`, so the banner kept using the old account — the login page never showed and a restart changed nothing. The frame rewrite now also removes both keys from localStorage when no session is present.

---

## 0.4.10 — 2026-12-17

### 修复 · Fixed

**桌面版 GUI 里「新增用户」继续报 Failed to fetch（v0.4.9 只修了半截）。** 实测对比（2026-12-17）：同一份 client 代码在 dshgo 远程网页版能点通，桌面版 GUI 点不了；代理日志显示同源 **GET `/freepi-lan/users` 全程放行，POST 只在 19:04 到达一次、之后全被拦**——差异精确锁定在宿主 webServer 的 `requestRejection` 访客判定，且只拒无 Peer 的 POST（GET 同期正常）。按钮 fallback 直连 8788 又被页面 CSP `connect-src 'self'` 拦在发出前，最终表现仍是 TypeError `Failed to fetch`。现在 **POST 路由豁免 `requestRejection`**（写操作响应只有状态 JSON、不含任何 FreePi 令牌；GET 维持原守卫不变）。

"Add user" still threw Failed to fetch in the desktop GUI (0.4.9 fixed only half of it). Same client code works via the dshgo remote web UI; the desktop GUI's same-origin GET `/freepi-lan/users` was always allowed while POST arrived only once (19:04Z) and was rejected afterwards — the difference is the host `requestRejection` guest check, which rejects POSTs without a Peer (GETs stay fine). The button's proxy fallback is then blocked by the page CSP `connect-src 'self'`, surfacing as TypeError `Failed to fetch`. **POST routes now skip `requestRejection`** (write responses carry only status JSON, no FreePi tokens; GET keeps the original guard).

---

### 修复 · Fixed

**「新增用户」/「切换」/「删除」点了没反应：同源路由 401 时静默失败。** 根因是 `act()` 里的 `post` 一律 `r.json()`——同源 POST 被宿主拒（401，响应体是纯文本 `unauthorized`）时 JSON 解析抛异常，直接跳进 catch，反代直连兜底分支永远执行不到；catch 里的错误提示又被 `load()` 清空，于是「执行了但完全无反馈」（日志证实请求从未到达反代）。现在 `post` 对非 2xx / 网络错误统一返回 `{ok:false}` 而不是抛异常，401/404 都会真正落到 `http://127.0.0.1:8788/__fp-users*` 兜底，两条路都不通才报错，失败提示在 `load()` 之后显示。

"Add user" / "switch" / "remove" silently did nothing when the same-origin route replied 401. Root cause: `post` always called `r.json()`, so a 401 (plain-text body) threw inside the promise and jumped straight to `catch`, never reaching the proxy fallback; the error note was then wiped by `load()`. `post` now returns `{ok:false}` for non-2xx and network errors instead of throwing, so 401/404 actually fall through to `http://127.0.0.1:8788/__fp-users*`, and an error note is shown after `load()`.

---

## 0.4.8 — 2026-12-17

### 修复 · Fixed

**面板操作没有任何执行反馈。** 成功提示原来也走错误槽（琥珀色），且 `act()` 结尾的 `load()` 会清空提示——成功消息一闪即逝，用户看到的就是「点了没反应」。现在成功绿色、失败琥珀色分开展示，操作结果在 `load()` 之后重新放回，至少停留到下次操作。

The panel gave no feedback for actions: success notes reused the error slot (amber) and the trailing `load()` wiped them instantly. Success now shows in green, failures in amber, and the result is restored after `load()` so it stays visible.

**反代加用户端点入口日志。** `/__fp-users*` 分支在主日志行之前提前 return，浏览器发来的请求在主日志里天然不可见——排查「点了没反应」时必须先照亮这一层（现在每次请求都打 `users-api` 行）。

Entry logging for the proxy's user endpoints: that branch returns before the main log line, so browser requests were invisible in the log. Every request now logs a `users-api` line.

---

## 0.4.7 — 2026-12-16

### 修复 · Fixed

**同一账号在列表里出现两次：会话行与池行重复。** 「新增用户」备份令牌进池后，横幅心跳又把同一令牌重新认领成活动会话；活动会话没记 handle，与池条目按 handle 匹配不上，于是同一条账号既作为「活动会话行」又作为「池行」出现两次。现在 `listUsers` 按令牌匹配活动会话与池条目，命中就把池条目标成 active，不再另起一行。

Duplicate rows for the same account: after "add user" backs the token into the pool, the banner heartbeats re-claim the same token as the active session, which carries no handle — so it matched no pool entry by handle and the account appeared twice (session row + pool row). `listUsers` now matches the active session against pool entries by token and marks the pool entry active instead of adding a second row.

**切换/清空后横幅立即重载，不等轮询。** v0.4.6 修好了活动用户变化检测，但清空会话后横幅要等 30 秒轮询才重载——旧横幅在此期间继续心跳，把刚清空的会话重新认领回来。现在「新增用户」和「切换」成功后立即重载横幅 iframe。

The banner now reloads immediately after switch/clear-active instead of waiting for the 30s poll, so the old banner can't re-claim the session in between.

---

## 0.4.6 — 2026-12-16

### 修复 · Fixed

**「新增用户」点了没反应的真正根因：活动用户变化检测从来没生效过。** v0.4.5 修好了按钮的跨源问题，但清空会话后横幅不重载——负责检测活动用户变化的 `pollUsers` 直连跨源反代，被页面 CSP `connect-src 'self'` 拦掉（和按钮同一个病），旧横幅拿着旧令牌继续心跳，几秒内把刚清空的会话重新认领回来，用户看到的就是「点了没反应、会话还在使用中」。现在 `pollUsers` 改同源优先（读取本来就走同源路由），失败才降级反代直连；活动用户一变就重载横幅 iframe，登录页正确出现。

Root cause of "add user does nothing": the active-user change detector (`pollUsers`) also fetched cross-origin and was silently blocked by the page CSP, so the banner iframe never reloaded after clearing the session — the old banner kept heartbeating with the old token and re-claimed the session within seconds. It now reads same-origin first, reloading the banner whenever the active user changes.

---

## 0.4.5 — 2026-12-16

### 修复 · Fixed

**设置页操作按钮点了没反应：跨源请求被页面 CSP 拦掉。** 「切换」「删除」「阈值」「新增用户」四个按钮原来直接打跨源反代（`http://<页面主机名>:8788/__fp-users*`），而宿主页面 CSP 是 `connect-src 'self'`，跨源请求被浏览器静默拦掉——日志里根本没有 POST 记录，表现就是「点了没反应」（面板读取走的是同源路由，所以页面能加载、读得到，写却不动）。现在按钮全部改同源优先（`/freepi-lan/users*`），同源路由失败时 `act()` 内部自动降级反代直连（v0.4.4 已修好映射与绝对 URL 拼接）。

Fixed the settings-panel action buttons doing nothing: they posted cross-origin to the proxy while the host page's CSP is `connect-src 'self'`, so the browser silently blocked every POST (no log records at all) even though the panel's reads worked fine via same-origin routes. All four buttons now use same-origin routes first, falling back to the proxy only if the route is missing.

**反代子路径分发改为前缀匹配。** v0.4.4 的路径别名把 `/freepi-lan/users/switch` 归一成 `/__fp-users/switch`，但外层分发仍是精确匹配 `=== '/__fp-users'`，子路径被放行给上游吃 404。改成前缀匹配后，别名路径与原生路径的所有子端点（switch/clear-active/remove/threshold）都能命中。

Prefix-match dispatch in the proxy: the v0.4.4 alias normalized `/freepi-lan/users/switch` to `/__fp-users/switch`, but the outer check was an exact `=== '/__fp-users'`, so sub-paths fell through to the upstream 404. Now all sub-endpoints resolve via both the alias and native paths.

**「新增用户」按钮文案澄清。** 原提示「当前令牌已备份并清空」有歧义——清空的只是活动会话，令牌先备份进用户池，账号本身留在池里可随时切回（彻底删除是每行红色「删除」）。提示改为「当前令牌已备份进用户池：横幅回到登录页，登录第二个账号即可；原账号留在池里可随时切回」。

Clearer wording on the "add user" button: what gets cleared is only the active session — the token is backed into the pool first and the account stays switchable (hard deletion is the red per-row "删除" button).

---

## 0.4.4 — 2026-12-16

### 修复 · Fixed

**修复设置页「Failed to fetch」与活动用户显示为会话 ID：宿主同源路由转发时没做路径映射。** v0.4.2 让面板直连反代，但 host 半身的同源路由（`/freepi-lan/users*`）转发时直接把路径拼到反代基址上，而反代只认 `/__fp-users*`——请求被当成普通流量转发上游吃 404，前端拿到网络错误就回落显示「会话 8559ae36」。现在两端都修：host 半边转发前把 `/freepi-lan/users*` 映射成 `/__fp-users*`；反代再加一层路径别名兜底（旧 bundle / 拼错基址 / loopback 三种调用方式都能命中），任何一版客户端都不会再吃到 404。

Fixed the settings panel failing with "Failed to fetch" and showing the active user as a session ID: the host-half same-origin routes forwarded `/freepi-lan/users*` verbatim onto the proxy base URL, but the proxy only serves `/__fp-users*`, so every request was relayed upstream and came back 404 — and the panel fell back to the session-ID fallback name. Both halves are fixed now: the host half maps `/freepi-lan/users*` to `/__fp-users*` before forwarding, and the proxy accepts the old prefix as an alias as well, so any client version resolves.

**活动用户真名回填。** 顶层 `active` 之前直接取会话记录的 handle，旧版保存的会话没记 handle 时返回 `null`，前端只能回落显示会话 ID。现在三级兜底：会话记录的 handle → 已标 active 的池条目真名 → 按令牌反查池条目。

Top-level `active` handle backfill: it previously read the handle recorded in the session, which is `null` for sessions saved by older versions, so the panel fell back to the session ID. It now falls back through three tiers: session handle → active pool entry's real name → pool entry matched by token.

**操作按钮兜底 URL 拼接修复。** 同源路由未注册时走反代直连兜底，但映射写成了 `/__fp`（真名 `/__fp-users`），且调用方传进来的可能已是绝对 URL，再拼一次基址就成了无效地址。

Fixed the action-button fallback URL: the same-origin-route fallback mapped to `/__fp` (real name `/__fp-users`) and re-prefixed an already-absolute URL, producing an invalid address.

---

## 0.4.2 — 2026-12-16

### 修复 · Fixed

**多用户配置页改走反代直连，绕开宿主路由注册的时序问题。** v0.4.1 设置页在部分宿主实例上 `HTTP 404`：面板 fetch 的 `/freepi-lan/users*` 同源路由由 host 半边注册，个别实例（旧引擎进程/路由注册时序）没注册上。现在面板直接请求反代 `http://<页面主机名>:8788/__fp-users*`——反代由 guard 保活、永远在线，不依赖宿主路由；反代绑定 0.0.0.0，手机经局域网访问同样可用（用页面主机名）。这些端点不返回令牌数据，反代加通配 CORS 头无泄露风险。

Fixed the multi-user panel failing with HTTP 404 on some host instances: the panel now talks to the proxy directly (`http://<page host>:8788/__fp-users*`) instead of the host-half same-origin routes, which some instances never registered. The proxy is kept alive by guard and binds 0.0.0.0 (LAN access works via the page host name). These endpoints return no token data, so a wildcard CORS header carries no leak risk.

---
## 0.4.1 — 2026-12-16

### 修复 · Fixed

**修复设置页不显示：插件模块加载顺序问题。** v0.4.0 的 client.js 把 DOM 副作用代码（样式注入、观察器、轮询）放在模块导出赋值之前，factory 中途任何异常都会中断整个插件加载，`settings.section` 注册根本没执行到——表现就是设置里没有「FreePi 多用户」。现在导出与 `apply` 注册放最前，副作用全部包 try/catch 隔离，任何一处失败都不影响插件加载与设置注册。

Fixed the settings section not appearing: v0.4.0's client.js ran DOM side-effect code before the module export assignment, so any exception mid-factory aborted the whole plugin load and the `settings.section` registration never ran. The export and `apply` registration now come first; all side effects are wrapped in try/catch so nothing can break plugin loading or settings registration.

---

## 0.4.0 — 2026-12-16

### 新增 · Added

**多用户模式：一台设备轮换多个 FreePi 账号用额度，设置页统一管理。** 新增用户池（users.json，与活动会话分开）：每个登录过的账号按 handle 存令牌 + 额度快照。设置里新增「FreePi 多用户」分区：列出所有账号（用户名 + 剩余额度 + 使用中标记），支持一键切换活动用户（切换即用该账号的额度，横幅自动换令牌）、删除用户、以及「新增用户」——把当前令牌备份进池后清空活动会话，横幅回到登录页，登录第二个账号即攒下两个令牌，可随时切回（清空不是删除，留着备用）。**低额度自动切换**：反代每 60 秒核一次活动用户额度，低于设定阈值（默认 10%，设置页可调）就自动切到池里额度最高的账号，令牌一直烧着不用人盯。

Multi-user mode: rotate several FreePi accounts on one device, managed from Settings. A user pool (users.json, separate from the active session) stores each signed-in account's token and quota snapshot. The new "FreePi 多用户" settings section lists all accounts (handle + remaining quota + active marker) with one-click switching (the banner picks up the new token), user removal, and "add user" — backs up the current token into the pool, clears the active session, and the banner returns to the login page; signing in with a second account leaves two tokens that can be switched back and forth at any time (clearing is not deleting — the token stays for later). Low-quota auto-switch: the proxy checks the active account's quota every 60s and switches to the pooled account with the highest quota once it drops below a threshold (default 10%, adjustable in the settings page).

---

## 0.3.11 — 2026-12-12

### 修复 · Fixed

**修复「升级后 lockfile 残留自指声明的死循环」：中招机器装 v0.3.10 后，pnpm headless install 先读 lockfile，照旧的自指 link: 记录建自指链接 → ELOOP → lockfile 不更新，投毒循环断不掉。**

guard 新增 lockfile 自愈（healLockfile，5 秒周期）：发现 pnpm-lock.yaml 里 dsh-freepi-lan 的 specifier/version 声明指向 node_modules 自身，就改回真实目录。升级后自动痊愈闭环：旧 lockfile 一旦被改回，装/卸插件恢复正常，pnpm 自己也会同步整个 lockfile。

Fixed "post-upgrade lockfile loop": machines that hit the self-referential bug kept a stale self-referential `link:` declaration in pnpm-lock.yaml; headless install read it, built a self-referential link, ELOOP'd, and never updated the lockfile — the poisoning loop survived the upgrade. guard now heals the lockfile declaration every 5 seconds, closing the loop so upgrading self-heals.

---
## 0.3.10 — 2026-12-12

### 修复 · Fixed

**修复「自指链接」：guard 从 node_modules 连接启动时 HERE 解析成连接自身，把 node_modules/dsh-freepi-lan 重建/钉成指向自己的链接，堵死整个 profile 的所有 pnpm 安装（ELOOP）。**

根因：`paths.mjs` 的 HERE 由 `import.meta.url` 推导，启动路径经过坏连接时推出来的就是自指路径；`healLink()` 与依赖守卫又拿它重建链接、写 `link:` 声明，形成自指闭环。

修复（双层防御）：
- `paths.mjs`：HERE 优先读 `FREEPI_PLUGIN_DIR` 环境变量（显式指定真实目录），拿不到才退回 import.meta.url 推导——不依赖目录遍历，任何安装形态都不会误判
- `index.js` / `install.mjs`：拉起 guard 时显式传 `FREEPI_PLUGIN_DIR=HERE`
- `guard.mjs healLink()`：自指保护——HERE 解析到 LINK 自身时跳过重建，宁可留断链让 pnpm 正常装，也不建自指链接

Fixed "self-referential link": when guard started through the node_modules link, HERE resolved to the link itself, so healLink and the dependency guard rebuilt/rewrote the link as pointing to itself, blocking every pnpm install in the profile (ELOOP). HERE now prefers the FREEPI_PLUGIN_DIR env var (explicit real dir) over import.meta.url derivation; spawn sites pass it explicitly; healLink refuses to build a self-referential link.

---
## 0.3.9 — 2026-12-11

### 修复 · Fixed

**修复「卸载卸不掉」：guard 把用户主动卸载当故障修回去。** 插件管理器卸载会写补丁层 `disabled: true` 并删注册/连接，guard 配置守卫分不清「市场误删」和「用户卸载」，每 5 秒把注册补回去，卸载永远卸不干净、还要等半天。现在 guard 把补丁层 disabled 标记当用户意图信号：一旦观察到，停止一切自愈（配置/连接/反代），安静退出，把控制权还给卸载器；用户重装后（注册恢复、行不再 disabled）自动清除标记，自愈恢复正常。卸载从此一键完成，无需手动干预。

Fixed "uninstall never completes": the guard treated a user's uninstall as a fault and kept restoring registration. The plugin manager's uninstall path writes `disabled: true` to the patch layer and removes registration/link; the guard could not distinguish "market misdelete" from "user uninstall" and restored registration every 5 seconds. The guard now treats the patch-layer disabled marker as user intent: once observed it stops all self-healing (config/link/proxy), exits quietly, and leaves control to the uninstaller; reinstalling (registration restored, row no longer disabled) clears the marker and self-healing resumes. Uninstall is now one click.

---
## 0.3.8 — 2026-12-11

### 修复 · Fixed

**修复「装上插件、重启引擎后 guard 仍不自起、8788 反代缺位」的问题。** 0.3.7 的 guardAlive 端口探测只解决「误判在岗」，没解决「apply 一次性 spawn 在个别环境（proot 多 UID、市场重装后引擎状态）里根本没执行或执行失败」——引擎重启多次 guard 依然不出现，横幅报「拒绝连接」。现在 apply 进入时写 guard 日志留痕（排障可查），并挂 60 秒自愈心跳：每分钟确认 guard 在岗（guardAlive 已含端口探测），不在就拉起，与 dsh-model-autostart 同款模式。保证「装上、重启引擎，8788 必然起来」，不依赖一次性 spawn 的运气；市场安装路径（不跑 install.mjs）也被引擎启动自愈覆盖。

Fixed "guard still not spawned after installing the plugin and restarting the engine, leaving the 8788 proxy absent". 0.3.7's guardAlive port probe only fixed "falsely reporting alive" — it did not fix "the one-shot spawn in apply never runs or fails in some environments (proot multi-UID, odd engine state after a market reinstall)": guard never appeared across multiple engine restarts and the banner reported "refused connection". apply now writes a guard-log trace when entered (diagnosable), and runs a 60-second self-heartbeat: every minute it confirms the guard is on duty (guardAlive includes the port probe) and relaunches it if not — the same pattern as dsh-model-autostart. This guarantees "install, restart the engine, and 8788 is up" without relying on the luck of a one-shot spawn; the market-install path (which never runs install.mjs) is now covered by the engine-startup self-heal too.

---

## 0.3.7 — 2026-12-11

### 修复 · Fixed

**修复守护进程判活误判导致反代静默消失、横幅报「拒绝我们的连接请求」的问题。** 旧版 `guardAlive` 只靠「PID 文件里的 pid 存活 + 命令行含 guard.mjs」判活：Android/proot 多 UID 环境下引擎进程读不到守护进程的 `/proc/<pid>/cmdline`，`pidMatches` 退化成「pid 活着就算在岗」——旧守护退出后 pid 被复用，就永久误报在岗，`startGuard` 直接跳过，反代静默消失，横幅 iframe 直连 8788 报「拒绝连接」且登录广播永远不来、横幅不隐藏。现在判活加端口探测兜底：8788 能连上才认在岗，连不上就重拉，宁可重复拉起。另外安装器装完直接拉 guard（引擎不热加载 bundle，装时引擎已在跑的场景下旧版只写 profile 注册、不重启就永远不激活）；guard spawn 失败不再静默，失败写进 guard 日志和控制台。全平台无行为破坏性变更：健康平台探测必然通过、判活结果与旧版一致，唯一可感知差异是引擎启动时路由注册最多晚约 1.2 秒。

Fixed the guard liveness check falsely reporting "alive", which silently killed the proxy and left the banner reporting "refused our connection request". The old `guardAlive` only checked "pid from the pidfile is alive + its command line contains guard.mjs": in Android/proot multi-UID environments the engine process cannot read the guard's `/proc/<pid>/cmdline`, so `pidMatches` degraded to "alive pid counts as on duty" — once the old guard exited and its pid got reused, it falsely reported "on duty" forever, `startGuard` skipped the spawn, the proxy silently vanished, the banner iframe's direct connection to 8788 was refused, the sign-in broadcast never arrived and the banner stayed visible. Liveness now also probes the port: only "8788 is connectable" counts as on duty; otherwise the guard is relaunched, preferring duplicate launches. The installer also spawns the guard right after install (the engine does not hot-load bundles, so writing the profile registration while the engine is already running never activated the plugin in the old version); guard spawn failures are no longer silent — they are written to the guard log and the console. No behavior-breaking change on any platform: on healthy platforms the probe always passes and liveness matches the old behavior; the only perceptible difference is routes registering up to ~1.2s later at engine startup.

---

## 0.3.6 — 2026-12-11

### 修复 · Fixed

**修复浮动额度角标完全不显示、切走后不消失的两个问题。** 0.3.5 的点击检测猜错了 dsh 模型选择器的 DOM 结构；「最后一次模型调用」判据拦不住「切走」；槽位投影又实测有两个坑——`next` 在启动时残留陈旧值（闪 1-2 秒），投影「已定义但空」时整个跳过显示，且槽位组件在本机渲染不出来。最终方案回归 badge.js 验证过的纯 DOM 注入模式：浏览器半身观察到选择器 trigger 里的 `span[data-model-id]` 变成 FreePi 模型（provider id 为 `freepi`，官方插件源码确认；或模型 id 命中 FreePi 目录——实测目录 id 为 `particle`、`deepseek-v4.1-flash`、`glm-5.3-flash`，均不含 freepi 字样）时，把「FreePi 剩余 N%」胶囊直接插到该对话窗口的选择器按钮旁边；切到其他模型即移除。MutationObserver 监听属性变化即时刷新、2 秒兜底轮询，多对话窗口各一枚。样式为透明底彩色描边胶囊（绿/橙/红随余量），跟随页面文字主题。额度数据仍走 `/freepi-lan/quota`（60 秒轮询），浏览器不接触令牌。

Fixed two bugs in the floating quota badge: it never showed (0.3.5's click detection guessed the dsh model picker's DOM and never fired), and it never hid after switching (the "last call" signal only updates when a call passes the proxy). A slot-projection attempt then hit实测 pitfalls — `next` lingers stale at startup, a defined-but-empty projection silently disables display, and slot components don't render in this environment. The final design returns to the pure DOM-injection pattern badge.js already proved: the browser half watches the picker trigger's `span[data-model-id]` (structure confirmed from dsh's source); when it becomes a FreePi model (provider id `freepi`, confirmed from the official plugin's source, or a model id in the FreePi catalog — the real ids are `particle`, `deepseek-v4.1-flash`, `glm-5.3-flash`, none containing "freepi"), it injects a "FreePi N% left" pill right next to that conversation's picker button; switching away removes it. A MutationObserver refreshes on attribute changes with a 2s poll fallback, one pill per conversation window. The pill is transparent with a colored outline (green/orange/red by remaining quota) that follows the page's text theme. Quota data still flows through `/freepi-lan/quota` (60s polling); the browser never touches the token.

---

## 0.3.5 — 2026-12-11

### 优化 · Improved

**横幅隐藏后 FreePi 额度改用浮动角标显示，且只在选中 FreePi 模型时出现。** 之前额度信息随横幅一起消失，用户完全失去余量感知；现在插件 host 半边注册两个同源路由 `/freepi-lan/models`（模型目录）与 `/freepi-lan/quota`（额度数据），用反代存的会话令牌替浏览器问上游，浏览器不接触令牌也无跨域问题。浏览器半身监听页面点击：点中 FreePi 模型（目录匹配或含 freepi 字样）即在右下角显示「FreePi 剩余 N%」浮动角标（悬停展开推算明细，低于 30% 变橙、低于 10% 变红，60 秒轮询），切到其他模型选项即隐藏。横幅本身仍按登录态自动折叠，行为不变。

Quota now shows as a floating badge after the banner is hidden, and only while a FreePi model is selected. Previously the quota disappeared with the banner, leaving no visibility of the remaining allowance. The plugin's host half now registers two same-origin routes — `/freepi-lan/models` (model catalog) and `/freepi-lan/quota` (quota data) — and relays upstream requests with the session token the proxy stores, so the browser never touches the token and there is no cross-origin issue. The browser half listens for page clicks: clicking a FreePi model (matched against the catalog or containing "freepi") shows a floating "FreePi N% left" badge at the bottom-right (hover for the derivation details, orange below 30%, red below 10%, polled every 60s); clicking another model option hides it. The banner itself still auto-collapses on sign-in, unchanged.

---

## 0.3.4 — 2026-12-11

### 修复 · Fixed

**修复隐藏横幅后 freepi auto 模型调用被上游拒绝（"Keep the Freepi bar above the composer in view"）。** 上游只在该 install 的横幅「在线状态新鲜」时放行模型调用：claim + beat 心跳维持一个很窄的过期窗口，3 秒一拍实测约 1/3 的调用会踩空。隐藏横幅后浏览器自己的心跳停止，只剩反代影子循环在 3 秒节奏上漂；而官方插件的模型调用默认直连上游，反代里现成的 JIT 心跳（模型调用到达时先补一拍再转发）从未被触发，于是调用随机落进空窗被拒。本插件自己的 patch 层现在把官方插件的 `gateway` 指到反代（默认 `http://127.0.0.1:8788`，`FREEPI_GATEWAY` / `FREEPI_PROXY_PORT` 可覆盖），每次模型调用前自动补拍，隐藏横幅与模型可用不再互斥。profile 自己的 patch 层应用更晚、优先级更高，需要直连上游时可覆盖此值。

Fixed model calls being rejected by the upstream ("Keep the Freepi bar above the composer in view") after the banner was hidden. The upstream only serves model calls while the install's bar "online state" is fresh: claim + beat heartbeats keep a very narrow expiry window, and a 3-second cadence missed it about 1 call in 3. Hiding the banner stops the browser's own heartbeats, leaving only the proxy's shadow loop drifting on the 3-second cadence; the official plugin calls the upstream directly, so the JIT heartbeat the proxy already had (one fresh beat before forwarding each model call) never ran, and calls randomly landed in the empty window and were refused. The plugin's own patch layer now points the official plugin's `gateway` at the proxy (default `http://127.0.0.1:8788`, overridable via `FREEPI_GATEWAY` / `FREEPI_PROXY_PORT`), so every model call is preceded by a fresh beat and hiding the banner no longer costs model availability. A profile's own patch layer is applied later and wins, so direct upstream calls remain possible by overriding this value.

---

## 0.3.3 — 2026-12-09

### 修复 · Fixed

**修复桌面客户端（`dsh-app://`）安装后横幅消失、模型调用报 503。** 反代此前把上游 CSP 改写为 `frame-ancestors *`，但 Chromium 的 `*` 只匹配网络 scheme（http/https/ws/wss），不匹配 `dsh-app:` 这类自定义 scheme，导致桌面窗口（宿主 scheme 为 `dsh-app://`）嵌入 `http://127.0.0.1:8788/` 横幅时被 CSP 拦截（`Framing ... violates frame-ancestors *`）。横幅 iframe 加载失败 → FreePi 认为没有可见 frame → 模型调用全部被拒（503 / "Open this session ... retry"）。现已把 CSP 改为显式列 scheme：`frame-ancestors http: https: dsh-app:`，局域网 http 宿主、手机 App、Windows/macOS 桌面客户端全部放行。

Fixed the banner disappearing and model calls returning 503 on desktop clients (`dsh-app://`). The reverse proxy used to rewrite the upstream CSP to `frame-ancestors *`, but Chromium's `*` only matches network schemes (http/https/ws/wss), not custom schemes like `dsh-app:`. Embedding the `http://127.0.0.1:8788/` banner inside the desktop window (host scheme `dsh-app://`) was therefore blocked by CSP (`Framing ... violates frame-ancestors *`). With the banner iframe failing to load, FreePi considered no frame visible and rejected every model call (503 / "Open this session ... retry"). The CSP now explicitly lists schemes: `frame-ancestors http: https: dsh-app:` — LAN http hosts, the phone app and Windows/macOS desktop clients are all allowed again.

---

## 0.3.2 — 2026-12-09

### 修复 · Fixed

**修复插件加载失败导致隐藏横幅不生效。** 上一版的 `package.json` 声明了 `exports` 却缺根入口 `"."`，Node 按 `exports` 解析时 `import("dsh-freepi-lan")` 报 `ERR_PACKAGE_PATH_NOT_EXPORTED`，引擎启动时整个插件加载失败，浏览器半身（`client.js`）没进宿主页渲染链，所以登录后横幅没有自动折叠。现已补上 `"exports": { ".": "./index.js", "./client": "./client.js" }`，客户端模块恢复正常加载，"登录后自动隐藏横幅"即时生效。

Fixed the plugin failing to load so the banner did not hide. The previous `package.json` declared `exports` without a root `"."` entry; Node's `exports` resolution made `import("dsh-freepi-lan")` throw `ERR_PACKAGE_PATH_NOT_EXPORTED`, the whole plugin failed to import at engine boot, and the browser half (`client.js`) never entered the host render chain — so the banner stayed visible after sign-in. `exports` now includes `".": "./index.js"` together with `"./client": "./client.js"`; the client module loads again and "hide banner on web when signed in" works.

---

## 0.3.1 — 2026-12-09

### 新增 · Added

**网页版登录后自动隐藏横幅。** 在浏览器里登录 FreePi 并配对横幅后，网页右上角的横幅会自动折叠，不再挡聊天界面；未登录时横幅保留作为登录入口。同一账号在手机原生界面/其他设备仍照常显示横幅（服务器视角横幅始终在线，额度正常结算）。

The web banner now hides automatically after you sign in. Once you log in and pair the banner in the browser, the FreePi bar (top-right dock) collapses so it no longer covers the chat UI; while signed out it stays as the sign-in entry. The banner keeps serving on the native phone UI and other devices under the same account — from the server's view the banner is always online, so credits keep settling normally.

实现：`client.js`（宿主页模块）监听代理注入的登录态广播并隐藏横幅，登录状态记忆在本地，刷新页面试试即恢复；改回未登录立即恢复入口。仅改代理注入，官方插件未动，可随时卸载恢复原样。

How: a host-page module (`client.js`) listens for the sign-in broadcast injected by the proxy and hides the banner; the state is remembered locally and reapplied on refresh; signing out restores the entry immediately. Only the proxy injection changed — the official plugin is untouched and uninstalling restores the original behavior.

---

## 0.3.0 — 2026-12-09

### 新增 · Added

**支持插件页一键安装。** 在 `dsh web` 插件页输入 `github:389377616/dsh-freepi-lan` 即可安装，无需下载解压；命令行等效 `dsh plugin add github:389377616/dsh-freepi-lan`。

One-click install from the plugin page is now supported. Enter `github:389377616/dsh-freepi-lan` in the `dsh web` plugin page (CLI equivalent: `dsh plugin add github:389377616/dsh-freepi-lan`), no manual download needed.

### 增强 · Improved

**上游 502/503 自动重试。** 反代遇到上游网关抖动（502/503）或连接层错误时，等 2 秒整包透明重发一次，客户端基本不再看到「重试一下」。可调：`FREEPI_PROXY_RETRY_MS`（重试间隔，默认 2000 毫秒）、`FREEPI_PROXY_RETRY_MAX`（最大重试次数，默认 1）。已流式输出到一半的响应不重试，避免内容重复。

The proxy now transparently retries once after a 2s pause when the upstream answers 502/503 or a connection-level error occurs — the client rarely sees "Retry in a moment" anymore. Tune with `FREEPI_PROXY_RETRY_MS` (default 2000 ms) and `FREEPI_PROXY_RETRY_MAX` (default 1). Responses that already started streaming are not retried, so content is never duplicated.

---

## 0.2.1 — 2026-12-08

### 修复 · Fixed

**原生界面终于能调用 `freepi/auto` 了。**
此前原生 dsh-go 界面每轮都返回「本轮出错」，根因不是模型服务，也不是网络中断，而是上游 FreePi 的在线门控：它要求「横幅正在屏幕上展示广告」，而原生界面根本不渲染横幅 iframe，于是每次调用都被判 `403 ads_required / reason: "no_frame"`。

The native dsh-go window can finally call `freepi/auto`.** Every turn used to fail with a generic error. The cause was neither the model provider nor the network: FreePi's upstream gate requires that a banner with a served ad is on screen, and the native window never renders the banner iframe — so every call was rejected with `403 ads_required / reason: "no_frame"`.

具体做了五件事：
Five changes made this work:

- **认领横幅实例** — 启动时先 `POST /dsh/frame/claim` 注册，被上游清掉（`unknown_install`）后自动重新认领。
  **Claim the banner instance** — register via `POST /dsh/frame/claim` at startup, and re-claim automatically when the upstream forgets it (`unknown_install`).
- **补上身份请求头** — 上游用 `x-session-id` 判定「这个横幅实例是否存在」，缺失即判定 `no_frame`；现在为每个安装维持一个稳定标识，并带上 `x-freepi-client` 与版本号。
  **Send the identity headers** — the upstream uses `x-session-id` to decide whether a banner instance exists and treats a missing one as `no_frame`. A stable id is now kept per install, alongside `x-freepi-client` and its version.
- **对齐真实广告流程** — 拉广告 `/ads/next?slot=banner` → 挂满 dwell 时间 → 回报曝光 `/ads/impression`，并忠实加载广告联盟的曝光像素；到 `ad_refresh_ms` 自动换下一支。
  **Mirror the real ad flow** — fetch `/ads/next?slot=banner` → hold for the dwell time → report `/ads/impression`, fire the ad network's impression pixel, and rotate at `ad_refresh_ms`.
- **即时心跳（JIT beat）** — 上游的在线窗口非常窄，定时心跳实测约 1/3 踩空；现在每次 `/v1/` 请求到达代理时先现场上报一拍再转发，窗口期问题彻底消失。
  **Just-in-time beat** — the upstream presence window is very narrow; a fixed-interval beat missed it roughly one time in three. Every `/v1/` request now beats on arrival before forwarding, which removes the race entirely.
- **存储路径自定位** — `sessions.json` 改为相对代理文件解析，不再硬编码绝对路径，从结构上杜绝「仓库副本与运行副本不一致」这类事故。
  **Self-locating state file** — `sessions.json` now resolves next to the proxy instead of a hard-coded absolute path, structurally preventing the repo/deployed divergence that previously took the service down.

### 修复 · Fixed（其他 / Other）

- `deploy.sh` 健康检查假阳性：`curl` 失败时 `` `-w '%{http_code}'` `` 已输出 `000`，再叠加 `|| echo 000` 得到 `000000`，被判定为「通过」，导致服务没起来也报成功。现在统一收敛成三位状态码，并要求真实 HTTP 响应（含 4xx）才算通过。
  False positive in the `deploy.sh` health check: on failure `curl`'s `-w '%{http_code}'` already prints `000`, and an extra `|| echo 000` produced `000000`, which passed the check while the service was down. Status codes are now normalised to three digits and a real HTTP response — including 4xx — is required.
- 中英文 README 中的机器绝对路径（`/root/...`）改为通用写法（`<DSH_HOME>/...`、`<插件目录>/sessions.json`）。
  Absolute machine paths (`/root/...`) in both READMEs were replaced with portable forms (`<DSH_HOME>/...`, `<plugin dir>/sessions.json`).

### 已知限制 · Known limitations

- 免费层账号发送图片输入会被上游拒绝（`403 image_input_not_allowed`）。这是账号权限限制，与横幅门控无关，纯文字对话不受影响。
  Free-tier accounts are rejected when sending image input (`403 image_input_not_allowed`). This is an account-entitlement limit, unrelated to the banner gate; text-only chat is unaffected.

---

## 0.2.0 — 2026-12-07

### 新增 · Added

- 跨平台安装支持：Linux、macOS、Windows（含 `install.sh` / `install.cmd` / `install.mjs`）。
  Cross-platform installation across Linux, macOS and Windows via `install.sh` / `install.cmd` / `install.mjs`.
- 额度角标：显示「剩余 30%」，额度耗尽时显示「已余额不足」。
  Quota badge showing remaining balance and an exhausted-balance state.
- 看门狗 + 守护进程 + 部署回滚三层保护，防止插件被误卸载或端口被占后无法恢复。
  Three layers of protection — watchdog, guard process and deploy rollback — so an accidental uninstall or occupied port cannot leave the proxy down.

### 文档 · Docs

- 中英文双份 README。
  Bilingual READMEs.
- 修正局域网访问说明，明确 `--host 0.0.0.0` 不可用及替代方案。
  Corrected LAN instructions, documenting why `--host 0.0.0.0` does not work and what to use instead.
- 安装命令改为真实仓库地址，并补充 GitHub 克隆安装路径。
  Install commands now point at the real repository URL, with a GitHub clone path added.

---

## 0.1.0 — 2026-12-07

### 新增 · Added

- 首个版本：独立反向代理，让 FreePi 横幅在局域网访问下正常显示。
  Initial release: a standalone reverse proxy that keeps the FreePi banner working over LAN.
- 剥离上游 `Content-Security-Policy`，并把 `frame-ancestors` 重写为 `*`。
  Strips the upstream `Content-Security-Policy` and rewrites `frame-ancestors` to `*`.
- 跨端共享登录态：代理维护 `sessions.json`，并在横幅脚本注入前写入 iframe 源的 localStorage。
  Shared sign-in across clients: the proxy maintains `sessions.json` and seeds the iframe origin's localStorage before the banner script runs.
