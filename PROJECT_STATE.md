# PROJECT_STATE.md — dsh-freepi-lan 当前状态

## 当前状态（2027-01-01 lockfile 自愈根治，待推送）

> 0.4.35：修复 0.4.34 lockfile 自愈三处残留缺陷导致的 profile 级 pnpm 死锁（Android dsh-go 用户报告：卸载其它插件中途失败、此后全 profile 装卸卡死）。已本地验证，**未推送**（按 AGENTS.md 等用户确认）。

- 毒形态：升级/卸载中断把 `pnpm-lock.yaml` importer 的 version 锁成 `link:node_modules/dsh-freepi-lan`（自指），headless install 读它必炸且 lockfile 不更新 → 死循环
- 三处洞：正则不匹配 v11 两行布局（死代码）；写回 `link:${HERE}` 在条目形态下=自指值（空转）；自指来源未堵
- 修复：新增 `lockfile-heal.mjs`（locateRecords/healDecision/applyHeal/extractTarball 纯函数）；tgz 在场写回 pnpm 成功态 `file:<tgz相对路径>`（实验 1 校准），否则复制稳定副本到 `local-pkgs/dsh-freepi-lan` 写回 `link:local-pkgs/dsh-freepi-lan`（报告现场验证过的形态）；guard 新增 maintainStableCopy（cpSync 必须 dereference:true，junction/symlink 源否则 EPERM）+ repairRegistration 恢复模式（半卸载声明缺失 → 解包 tgz 重建 `file:./local-pkgs/<pkg>`）；卸载候选期冻结自愈；exitForUninstall/install.mjs --uninstall 清理副本
- 实验结论（本机 pnpm 11.28.5）：hoisted+file: tgz 成功态 version=`file:local-tarballs/...tgz`（非自指）；毒记录的实际行为多为「重新解析归一」而非必崩（崩不崩取决于 .modules.yaml/条目 relink 状态机，报告现场必崩）——修复不依赖崩溃形态
- 验证：单元 15 + 端到端 7（真实 guard + 真实 pnpm 全流程）+ 既有 4 套件 65 项全过；node --check 通过
- 改动文件：guard.mjs、lockfile-heal.mjs（新）、install.mjs、package.json（0.4.35 + files）、test-lockfile-heal.mjs（新）、test-lockfile-e2e.mjs（新）、CHANGELOG.md
- 报告原件：D:\Desktop\freepi-lan-guard-bug报告.md（附注的 guard 僵尸边缘情况：healLockfile 路径 A 不依赖 HERE 在场，僵尸 guard 仍可治毒；未做自杀重拉，风险收敛）

## 历史状态（2026-12-31 guard 升级竞争修复）

> 0.4.32：修复 guard 守护进程把正常升级/卸载当破坏处理、与 pnpm 竞争重建出自指死链（ELOOP）导致插件无法升级的问题。Android web profile 现场实证，已推送。

- 触发：Android（dsh-go web profile）`dsh plugin add dsh-freepi-lan` 升级失败——guard ① 把市场写入的 semver specifier 回写成自指 `link:`（远端白名单漏裸 semver），② pnpm 清掉 node_modules 条目后重建，自指保护被 `realpathSync(LINK)` ENOENT 短路（`HERE === LINK` 比较在同一个 try 里被跳掉），建出 target=自身死链，后续一切 pnpm 操作 ELOOP，只能手杀 guard 删死链重装
- 三层修复（guard.mjs）：包管理器活动让位 30 秒（package.json / pnpm-lock.yaml / node_modules/.modules.yaml mtime 变动即静默）；回写判定反转（只补缺失或错向 link:，semver/npm:/file:/远端源一律尊重；入口形态 HERE===LINK 一个字不写）；自指保护重写（resolve 比较先于 realpath + 建后回读校验，死链当场拆除走复制兜底）
- 生命周期配套：`install.mjs --stop-guard`（pid 身份确认；POSIX SIGHUP 优雅退出，Windows SIGTERM + 反代显式停）；反代独立 pid 文件 `freepi-lan-proxy.pid`；两个 pid 文件由 stopGuard/卸载路径代清；guard 新增 pnpm remove 式卸载识别（插件目录+deps 声明同时消失持续 10 秒 → guard 退出让位，判定优先于让位窗口）；package.json 挂 `preuninstall` 钩子
- 验证：行为级 12/12（semver 不回写 / 错向修回 / 入口形态不建链不注入 / 拆链重建非自指）+ 端到端竞争 17/17（真实 guard 进程 vs 模拟 pnpm：升级竞走后 specifier 不回写、条目为新版且非自指、guard 存活；卸载形态 guard ≤25s 退出且删除状态不复活；--stop-guard Windows 无 SIGHUP 路径全过）+ 回归 4 套件 55 项全过
- 版本：0.4.32（package.json + CHANGELOG 中英双语条目）；本轮推送含文档四件套同步
- 未采纳留档：sessions.json 移出 node_modules 会丢全部登录令牌（用户池可经导入恢复但活动会话要重登），让位窗口 + 建链校验已消解竞争，数据搬迁留作后续单独评审

## 台账：2026-12-30 版本门槛热修与卸载/重装（历史）

> 2026-12-30 上游版本门槛收紧的热修：改代码 + 重启反代 + 实测通过，未推送。

- 发布版本：工作副本 `package.json` 已升 **0.4.27**（GitHub 远端仍为 0.4.26，待推送）
- 事件：2026-12-30 12:33Z 起上游把 free-pi-cli 最低版本抬到 **0.6.45**（前值 0.6.28），反代自报 0.6.42 被拒，`/v1/chat/completions` 返回 426
- 修复：`freepi-proxy.mjs` `CLIENT_VERSION` 默认值 0.6.42 → **0.6.45**，并新增**版本门槛自愈**（同日第二批）：上游再 426 时从错误体解析 required minimum → 持久化 `version-gate.json` → 立即重发当前请求；优先级门槛文件 > `FREEPI_CLIENT_VERSION` > 默认值；重启自动恢复，回落不倒退。详见 CHANGELOG 0.4.27
- 测试：`test-version-gate.mjs` 10/10、`test-failover.mjs` 23/23，`node --check` 通过
- 重启：杀掉旧反代（pid 7964），guard 8 秒内重拉（新 pid 见日志 12:45:05Z「守护启动」行），`/__fp-users` 200
- 实测：经代理 POST `/v1/chat/completions`（model=particle）返回 **200**、正常 assistant 回复，426 消失
- 遗留观察不变（见下节）：模型回复尾部仍带 freepi 官方「第三方工具将来会被拦截」预告，预案不变
- **2026-12-30 晚间：免费额度路线终结，插件已卸载（用户决定）**。上游把 `ads_required` 暂停升级到 IP/设备级：三组对照实验（dbA/主号 × 0.6.45/0.6.48 × 带/不带 x-turn-id）全部 200+拦截文案+usage 0+0，含 21:52 还放行的 dba1796——21:41 的地区伪装变体探测（zh-CN/America/New_York 头部轮换轰炸 /ads/next）大概率触发设备级风控。广告库存 204 + IP 暂停 ⇒ free 路线死局
- 卸载执行记录：guard 有**多个实例**（引擎每次启动都 spawn 一个，pid 文件只记最新，杀一个另一个还在自愈）——必须按 CommandLine 全量清杀；两个 profile（desktop/web）的 package.json deps/bundles、patch 层 freepi-lan 块与 freepi 块的 gateway 覆盖全部清除；安装目录已删。运行态备份：`E:\Github\dsh-freepi-lan-backup-{users,sessions,state}.json`
- 重装路径：`dsh plugin add github:389377616/dsh-freepi-lan`（0.4.27 已在远端），用户池经 `/__fp-users/import` 恢复备份 JSON；注意重装后 ads_required 状态跟 IP 走，不跟插件走
- **2026-12-30 深夜：全部恢复 + 风控本质确认。** ① IP 暂停是滚动临时的：23:05 复测两账号 node 直连全部放行（形状从未失效）→ 23:5x 又拦 → 触发⇄冷却周期短；② 用户卸载后官方直连 45 分钟一直正常 + 反代恢复后立刻 0+0 ⇒ **上游区分「真实浏览器横幅心跳」与「代理虚拟心跳」**，真实横幅可见时持续放行——反代的价值场景只剩「隐藏横幅/跨设备」，代价是周期性拦截；③ 插件已重装回 web profile（v0.4.27 tarball + install.mjs + 池子备份恢复，guard/反代 8788 在岗），**引擎尚未重启，当前会话仍为官方直连（最稳态）**；重启引擎后反代接管
- 重装踩坑记录（三条，均已排掉）：a) 插件管理器重装留半成品空目录（GitHub 抖动）→ 手动从 v0.4.27 tarball 安装；b) `dsh-freepi-lan` 目录变**悬空 Junction**（指向已删除的 desktop 目录）→ cmd rmdir 删链接后重建真实目录；c) install.mjs 从安装副本内部跑会写**自指 deps（link: 自己）**并建自指 Junction（ELOOP，一切读写静默失败）——正确 deps 形态是 desktop 的 `github:389377616/dsh-freepi-lan`（guard 尊重远端源不改写）；今后 install.mjs 一律从工作副本跑
- 发版流程补丁：gh-push 的 tag 命名 `dsh-freepi-lan_v*` 插件管理器不识别（它只认 `v*`），且 gh-push 建 Release 未上传 tgz 资产导致重装失败——已在 v0.4.27 手动补 tag+Release+双 tgz 资产；今后发版需手动补 v* tag 与资产

## 历史核对（2026-12-21）

> 本节为 2026-12-21 维护核对结论：只读核验 + 文档校准，未改代码、未发新版本、未推送、未重启进程。

- 发布版本：**0.4.24**。GitHub main = `f60cdf61349dd7db02a6198013436b40a3863f39`；tag `dsh-freepi-lan_v0.4.24` 指向同一提交；Release `dsh-freepi-lan_v0.4.24` 为正式发布（非草稿），资产 `dsh-freepi-lan.tgz` 80532 字节
- 工作副本 `package.json` 版本 0.4.24，`CHANGELOG.md` 顶部为 `0.4.24 — 2026-12-21`（改动清单以 CHANGELOG 为准，此处不复述）
- 工作副本与桌面安装副本的 12 个核心文件 SHA256 逐一一致：`freepi-proxy.mjs`、`client.js`、`index.js`、`guard.mjs`、`package.json`、`CHANGELOG.md`、`badge.js`、`usage.mjs`、`paths.mjs`、`proc.mjs`、`install.mjs`、`cordis.patch.yml`
- 客户端版本头：`freepi-proxy.mjs` 同时改写 `x-client-version` 与 `x-freepi-client-version` 为 `CLIENT_VERSION`，默认 `0.6.42`，可用 `FREEPI_CLIENT_VERSION` 覆盖；远端 main 上的 `freepi-proxy.mjs` 同样含这两处改写（即 v0.4.24 双头修复）
- 上游核验（2026-12-21，经本机代理访问 npm registry）：`free-pi-cli` 的 `dist-tags.latest` = **0.6.42**，共 80 个发布版本；反代默认客户端版本与上游最新一致，暂无抬头压力
- 本机运行态（实测）：`0.0.0.0:8788` 由 PID 17088 监听；向 `/v1/chat/completions` 发 `model: "particle"` 的 POST 返回 **200**，上游 `model` 为 `deepseek/deepseek-v4.1-flash-1214` 且带正常 assistant 回复；安装目录 `state.json` 随后更新为 `{"model":"particle","at":1797828652334}`（2026-12-21T04:50:52.334Z），即运行中的反代具备新版「转发前写盘」行为
- 宿主同源只读路由（桌面 GUI `127.0.0.1:4231`）：`/freepi-lan/quota`、`/freepi-lan/models`、`/freepi-lan/state` 不带认证时返回 401，而不存在的路径返回 404——host 半边的路由已注册且受认证保护；未带登录会话，未验证 200 响应体
- 反代直连 `/__fp-users` 返回 200：`threshold: 5`、`active: "dba1796"`，用户池含 `dba1796`、`389377616` 等条目
- 桌面日志 `D:\DSH-Data\.dsh\logs\freepi-lan.log` 尾部可见持续的 `users-api GET /__fp-users`、`users-api GET /me/stats`、`users-api POST /v1/chat/completions` 成对入口日志
- **本轮未复核**：运行进程自身加载的版本（进程命令行不可读，结论由磁盘一致性 + 状态文件更新 + 200 应答推断）；手机端（未连 adb，旧记录见交接文档）；GitHub 之外的其它发布渠道

## 观察中（2026-12-21 起，用户决定先观察不动代码）

- 背景：上游模型回复末尾会附 freepi 官方说明——`api.freepi.ai` 仅供 freepi 自家应用，第三方工具应改用 dashboard API key + `https://inference.freepi.ai/v1` + `deepseek-v4.1-flash`，且「later 将拦截其他工具」。实测该提示是**模型的输出文本**（反代返回的 JSON 里没有 note 字段），不是接口注入；链路本身 200 正常
- 观察信号（出现任一即触发处置）：① 模型回复末尾反复出现该 note；② 反代调用开始返回 401/403/426；③ `state.json` 停止随调用更新
- 处置预案（触发后再做）：反代上游从 `api.freepi.ai` 换成 `https://inference.freepi.ai/v1`，认证从会话令牌改为 API key（Bearer），令牌/用户池体系跟着改——属正经改动，需单独验证+确认
- 现状：一切正常，维持观察

## 版本沿革（历史台账，原文保留；其中「最新发布」等表述只代表当时）

### 版本（截至 2026-12-17，原文）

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
- （2026-12-21 核对）安装副本是独立真实目录（无 LinkType / Target），不是 junction；只改工作副本**不会**自动同步到安装副本
- （2026-12-21 核对）安装目录另有运行态文件 `sessions.json`、`state.json`、`users.json`，仅存在于安装副本，不在工作副本里；同步/升级时不要覆盖或删除它们
- （2026-12-21 核对）反代是 detached 进程，覆盖文件后旧进程不会自动加载新代码；历史做法是终止监听 8788 的进程，由 guard 约 15 秒内重拉，再发一次带 `model` 的模型调用并观察 `state.json` 是否更新。本轮未重启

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
  - （2026-12-21 注：v0.4.4 历史遗留条目，保留原状。本轮核对三条同源只读路由已注册并返回 401 需认证、反代日志有正常入口记录；设置页手工点选未复测）
