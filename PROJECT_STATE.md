# PROJECT_STATE.md — dsh-freepi-lan 当前状态

## 版本

- GitHub 最新发布：**v0.4.8（操作反馈 + 入口日志，main + tag + Release + 双资产）**；v0.4.4~0.4.7 已含其中
- GitHub 上更早的 v0.3.10/11/12 均为守护进程与自指链接修复
- 本地工作副本：**v0.4.8** —— 在 v0.4.0 之上：
  - v0.4.8 操作反馈（成功绿/失败琥珀分色，load 后放回）+ 反代用户端点入口日志
  - v0.4.7 列表去重（会话行与池行按令牌合并）+ 切换/清空后横幅立即重载
  - v0.4.7 列表去重（会话行与池行按令牌合并）+ 切换/清空后横幅立即重载
  - v0.4.6 新增用户根因修复（pollUsers 跨源被 CSP 拦 → 同源优先；横幅重载恢复）
  - v0.4.6 新增用户根因修复（pollUsers 跨源被 CSP 拦 → 同源优先；横幅重载恢复）
  - v0.4.5 按钮修复（跨源 POST 被 CSP 拦 → 同源优先；反代子路径前缀匹配）
  - v0.4.5 按钮修复（跨源 POST 被 CSP 拦 → 同源优先；反代子路径分发改前缀匹配；按钮文案澄清）
  - v0.4.4 设置页修复（Failed to fetch / 会话 ID 显示）：host 半边 `/freepi-lan/users*` →
  - v0.4.4 设置页修复（Failed to fetch / 会话 ID 显示）：host 半边 `/freepi-lan/users*` →
    `/__fp-users*` 路径映射；反代加路径别名兜底；顶层 `active` 三级兜底回填真名；
    client.js 操作按钮兜底 URL 拼接修复（详见 CHANGELOG 0.4.4）
  - v0.4.0 在 v0.3.12 之上新增：
  - 用户池 `users.json`（handle → 令牌 + 额度快照 + 阈值），与活动会话 `sessions.json` 分离
  - 反代新增 `/__fp-users` 端点（list/switch/clear-active/remove/threshold）
  - host 半边新增同源路由 `/freepi-lan/users*`（loopback 反代，浏览器不接触令牌）
  - 低额度自动切换：反代每 60 秒核活动用户额度，低于阈值（默认 10%）切到额度最高账号
  - client.js 注册设置分区「FreePi 多用户」（React settings.section）+ 活动用户变化自动重载横幅
  - CHANGELOG/README 已同步

## v0.4.0 多用户模式

- 活动会话永远一份（sessions.json，按 install_id）；用户池攒多个账号（users.json，按 handle）
- 登录流不变：横幅登录 → remember() 写活动会话 → reconcilePool 按 handle 登记进池
- 「新增用户」= backupActive（令牌备份进池）+ clearActive（清空活动会话）→ 横幅回登录页
- 「切换」= switchUser（令牌写进活动会话）→ client.js 轮询发现 active 变化 → 重载横幅 iframe
- 旧版会话无 handle：listUsers 作为「会话 xxxx」未命名行显示，「新增用户」时按 install_id 命名入池

## 安装状态

- 本机安装副本为**市场可管理真实目录**（`profiles\desktop\node_modules\dsh-freepi-lan`，非 junction）
- 依赖规格：release 压缩包直链 `https://github.com/389377616/dsh-freepi-lan/releases/latest/download/dsh-freepi-lan.tgz`
  （2026-12-16 改：原来用 `github:` 源，宿主更新要 git 连 GitHub，被本机 TLS 指纹过滤挡掉
  超时失败——和 dsh-purge-community 失败模式不同，它走的是 release 直链。改后与 purge 同款，
  普通 HTTPS 下载，不依赖 git/中继。资产名不带版本号，`latest/download` 自动跟随新 release）
- guard 的 isRemoteSpec 保护覆盖 https: 规格，市场更新不会被改写打断
- 本地改动（v0.4.0）已推送 GitHub；安装副本内容一致，市场「更新」可从远端拉取

## 待办

- [x] v0.3.6~v0.3.12 全部推送（main + tag + Release）
- [x] 本机切市场可管理安装模式（junction → 真实目录）
- [x] v0.4.0 多用户模式实现 + 本地验证（端点实测通过）
- [x] **推送 v0.4.0**（main + tag v0.4.0 + Release，已验证远端版本号）
- [x] **v0.4.4 本地修复完成**：反代侧双路径直连验证通过（`/__fp-users` 与 `/freepi-lan/users`
  均 200，顶层 active=389377616），日志 404 绝迹
- [x] **推送 v0.4.4**（main + tag v0.4.4 + Release，2026-12-16 21:22；资产双份
  `dsh-freepi-lan-v0.4.4.zip` + `dsh-freepi-lan.tgz`，release 页已验证）
- [x] **推送 v0.4.5**（main + tag v0.4.5 + Release + 双资产，2026-12-16 22:55；
  POST 别名阈值实测通过）
- [x] **推送 v0.4.6**（main + tag v0.4.6 + Release + 双资产，2026-12-16 23:20；
  根因：pollUsers 活动用户检测跨源被 CSP 拦，横幅不重载导致会话被旧横幅重新认领）
- [x] **推送 v0.4.7**（main + tag v0.4.7 + Release + 双资产，2026-12-16 23:31；
  listUsers 去重实测通过：列表单行 active）
- [x] **推送 v0.4.8**（main + tag v0.4.8 + Release + 双资产，2026-12-17 00:20；
  入口日志实测生效：users-api 行可见）
- [ ] host 半边改动生效需**引擎重启**（index.js 路径映射）；重启后实测设置页
