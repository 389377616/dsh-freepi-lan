# PROJECT_STATE.md — dsh-freepi-lan 当前状态

## 版本

- GitHub 最新发布：**v0.4.0（多用户模式，已推送 main + tag + Release）**
- GitHub 上更早的 v0.3.10/11/12 均为守护进程与自指链接修复
- 本地工作副本：**v0.4.0（多用户模式，已推送 GitHub）** —— 在 v0.3.12 之上新增：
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
- [ ] 引擎重启后实测设置页（设置 → FreePi 多用户）
