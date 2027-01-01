---

## 0.4.35 — 2027-01-01

### 修复 · Fixed

**lockfile 自愈三处残留缺陷导致 profile 级 pnpm 死锁（装卸任何插件都被卡死），本条修复把毒记录根治。** Android dsh-go web profile（proot Ubuntu 24.04，pnpm 11.28.5，nodeLinker=hoisted）用户报告：卸载**另一个插件** dsh-narrator 时 `pnpm remove` 中途崩溃（`Symlink path is the same as the target path`），卸载只做了一半，此后该 profile 内任何插件的 add / remove / update 全部卡在同一处。根因是 pnpm 升级/卸载中断把 `pnpm-lock.yaml` importer 记录的 version 锁成 `link:node_modules/dsh-freepi-lan`（指向条目自身的自指记录），headless install 先读 lockfile 照记录建链必炸、lockfile 永远得不到更新，形成死循环。0.4.34 的 healLockfile 有三处洞：① 正则按「key 行下一行就是 link: 值」写，而 pnpm v11 importer 是 specifier/version **两行布局**（key 行下面是 specifier: file:...，隔一行才是 version: link:...），正则永远不命中——自愈是死代码；② 就算命中，从 node_modules 内真实目录启动的 guard 写回 `link:${HERE}` 恰好等于自指值本身，修了个寂寞（healLink 有 HERE===LINK 保护，healLockfile 没对齐）；③ 自指来源未堵（file: tgz + hoisted 半路锁死）。修复（新增 `lockfile-heal.mjs` 纯函数模块，guard 调用）：按行解析 importer 记录（天然跳过 packages/snapshots 段的 `pkg@版本:` key 与内联依赖清单）；version 自指/嵌套判定（对齐 healLink 的 resolve 双向比较）；写回策略两条——**tgz 在场 → version 直接写回 pnpm 自己的成功态 `file:<tgz相对路径>`**（实测校准：hoisted 下 file: tgz 安装成功的 lockfile version 就是这个形态，无自指，零副作用）；**tgz 不在场 → 把插件真实目录或条目本体复制到 `<profile>/local-pkgs/dsh-freepi-lan` 稳定副本，version 写回 `link:local-pkgs/dsh-freepi-lan`**（报告现场手动验证过的形态），specifier 仅在自身也解析进条目内部（必然中毒）时一并改写；替换逐行进行、保缩进保 CRLF、幂等。配套：guard 轮询新增 `maintainStableCopy`（声明/lockfile 已是稳定形态时刷新副本；cpSync 必须 `dereference: true`，junction/symlink 条目源否则 EPERM）与 `repairRegistration` 恢复模式（依赖声明整个缺失=半卸载残留时，从 local-tarballs 的 tgz 解包稳定副本并把声明重建为 `file:./local-pkgs/<pkg>`——node_modules 之外的目录依赖在 hoisted 下不产出自指记录，实测成功态 version 是普通 semver）；卸载候选确认期（≥10 秒）冻结一切自愈防对抗；pnpm remove 式卸载判定补稳定目录形态（副本不会被卸载器动，信号=声明+node_modules 入口同时消失）；`exitForUninstall` 与 `install.mjs --uninstall` 清理稳定副本目录；`extractTarball` 极简 tgz 解包（node:zlib + 手写 tar 头解析，剥 package/ 前缀，拒路径穿越）。本地验证（pnpm 11.28.5 实机）：单元 15 项（v11 两行布局、pkg@ver 不误命中、自指/嵌套判定、双路径写回、spec 不误伤、CRLF、幂等、真实 tgz 解包）+ 端到端 7 项（真实 guard 进程 + 真实 pnpm：毒 version 修复 → install 成功 → remove 其它插件成功 → 半卸载声明重建为稳定目录形态 → install 成功 → remove 本尊成功）；既有回归 4 套件（failover 23 + version-gate 10 + notice-heal 11 + session-namespace 21）全过。已知边界：本地 pnpm 对毒记录的实际行为是「重新解析归一」而非必崩（崩溃与否取决于 .modules.yaml 与条目的 relink 状态机，报告现场必崩），修复不依赖崩溃形态——毒记录在场即治。

"Three residual defects in the lockfile self-heal caused a profile-wide pnpm deadlock (every plugin add/remove/update in the profile stuck) — this release kills the poison record at the source. Android dsh-go web profile (proot Ubuntu 24.04, pnpm 11.28.5, nodeLinker=hoisted): removing an UNRELATED plugin (dsh-narrator) crashed mid-way (`Symlink path is the same as the target path`) leaving a half-done uninstall, after which every package operation in the profile failed at the same spot. Root cause: an interrupted upgrade/uninstall locked the importer record's version as `link:node_modules/dsh-freepi-lan` (self-referential); headless install reads the lockfile first, builds that link, and dies before the lockfile is ever updated. The 0.4.34 healLockfile had three holes: (1) its regex assumed the link: value sat on the line right after the key, but pnpm v11 importers use a two-line specifier/version layout — the regex never matched, the heal was dead code; (2) even on a match, a guard started from the real dir inside node_modules writes back `link:${HERE}` which IS the self-referential value (healLink had the HERE===LINK guard, healLockfile did not); (3) the poison source (file: tgz + hoisted, locked mid-way) was never addressed. Fix (new `lockfile-heal.mjs` pure module, used by guard): line-based importer-record parsing (naturally skips `pkg@version:` keys in packages/snapshots and inline dep lists); self-ref/nested detection aligned with healLink's resolve-based bidirectional comparison; two write-back strategies — **if the tgz exists, write pnpm's own success-state `file:<tgz relpath>`** (calibrated by experiment: that is exactly what a successful hoisted file: tgz install records, no self-reference, zero side effects); **otherwise copy the real dir or the entry itself to `<profile>/local-pkgs/dsh-freepi-lan` and write `link:local-pkgs/dsh-freepi-lan`** (the form field-verified by the reporting user), rewriting the specifier only when it too resolves inside the entry; per-line replacement preserving indent/CRLF, idempotent. Support: guard gains `maintainStableCopy` (refreshes the copy when declaration/lockfile are already in stable form; cpSync must use `dereference: true` or junction/symlink sources EPERM) and a `repairRegistration` recovery mode (declaration entirely missing = half-uninstall residue: unpack the tgz from local-tarballs into the stable copy and rebuild the declaration as `file:./local-pkgs/<pkg>` — directory deps outside node_modules never produce self-referential records in hoisted mode); all self-heal freezes during the 10s uninstall-candidate window; pnpm-remove uninstall detection covers the stable-dir form; `exitForUninstall` and `install.mjs --uninstall` clean the stable copy; `extractTarball` is a minimal tgz unpacker (node:zlib + hand-written tar header parsing, strips the package/ prefix, rejects path traversal). Verified locally on pnpm 11.28.5: unit 15 (v11 layout, pkg@ver non-matches, self-ref/nested detection, both write-back paths, specifier untouched when clean, CRLF, idempotence, real-tgz unpack) + end-to-end 7 (real guard process + real pnpm: poison healed → install OK → remove of another plugin OK → half-uninstalled declaration rebuilt to the stable-dir form → install OK → self-remove OK); existing suites (failover 23 + version-gate 10 + notice-heal 11 + session-namespace 21) all pass. Known boundary: local pnpm re-resolves rather than crashes on the poison (crashing depends on the .modules.yaml/entry relink state machine; the reported field case always crashed) — the heal does not depend on the crash form: the poison record is treated whenever present."

---

## 0.4.34 — 2027-01-01

### 修复 · Fixed

**多用户切换后「This conversation belongs to another Freepi account」仍复发——真正的「对话归属」判定键不是 `x-session-id`，而是请求体里的 system prompt 内容；0.4.31 的头前缀从未影响过它。** 真机抓包对照（Android dshgo，会话 session-263851b2，owner=389377616）：切到 dba1796 后同一 body 被拒；同一 body 换全新 `x-session-id`（前缀已正确改写为 `dba1796:…`、令牌亦为 dba）仍被拒；把 body 里的 system prompt 追加一个标记 → 立即被接受并正常流式回复；改最后一条消息、删 tools、改 model → 依旧被拒。结论：上游按 system prompt 内容把「对话」绑死在首次使用它的账号上，与 `x-session-id` 无关（前缀机制是安慰剂）。修复：`FREEPI_SESSION_PER_ACCOUNT` 开启时，反代在 `/v1/` POST 的 JSON 请求体里给 system prompt 追加按当前活动账号稳定的命名空间标记 `[freepi-lan-namespace: <handle>]`（无 system 消息则在最前插入一条只含标记的 system 消息），同一账号恒定、不同账号互不相同——切号续聊上游视为新对话，绑定校验永不触发；命名空间由 `activeAccountNamespace()` 统一计算（令牌反查用户池纠偏，与 0.4.33 同源）。顺带修正 `modelInfo.parsed` 复用同一 parsedBody，避免 409 模型切换重新序列化时丢掉标记。`FREEPI_SESSION_PER_ACCOUNT=0` 关闭回退旧行为。离线回归：test-session-namespace 16 项（新增 body 标记三例）+ failover 23 + version-gate 10 + notice-heal 11 全过。

"Real-device capture (Android dshgo, session 263851b2, owner 389377616): after switching to dba1796 the same body was rejected; with a brand-new x-session-id (prefix correctly rewritten to dba1796:… and token = dba) still rejected; appending one marker to the system prompt in the body → accepted and streamed normally; altering the last message, removing tools, or changing model → still rejected. Conclusion: upstream ties the conversation to the first account by the system-prompt content, not by x-session-id (the header prefix was a placebo). Fix: with FREEPI_SESSION_PER_ACCOUNT on, the proxy appends an account-stable namespace marker `[freepi-lan-namespace: <handle>]` to the system prompt of /v1/ POST JSON bodies (inserts a marker-only system message when none exists); stable per account, distinct across accounts — upstream sees a new conversation after a switch and the binding check never fires. `activeAccountNamespace()` computes it once (token→pool reconciliation, same source as 0.4.33). modelInfo.parsed now reuses the same parsedBody so a 409 model failover re-serialization keeps the marker. FREEPI_SESSION_PER_ACCOUNT=0 disables. Offline: test-session-namespace 16 (3 new body-marker cases) + failover 23 + version-gate 10 + notice-heal 11 all pass."

---

## 0.4.33 — 2026-12-31

### 修复 · Fixed

**多用户切换后「This conversation belongs to another Freepi account」复发——切号瞬间的 handle/令牌错位让 0.4.31 的会话命名空间指错账号。** Android 实测时间线：22:39:26 切到 389377616 → 22:39:44 模型调用被上游以「对话属于另一个账号」拒答；22:39:58 切到 dba1796 → 正常；22:40:27 切回 → 再次被拒；状态稳定后同一流程完全复现不了。根因是活动会话条目的 `handle` 与 `token` 可能短暂不同源：`remember()` 处理横幅重载后的 beat/claim 时，若请求体没带 handle，`handle ?? prior.handle` 会把**旧账号的 handle** 保留给**新令牌**（`{ token: 新, handle: 旧 }`）；随后 `/v1/` 会话前缀用这个错位 handle 拼出 `<旧账号>:<会话id>`（该命名空间上游已绑旧账号），而 Authorization 却换成了新账号令牌——绑定校验正好撞上，于是「切 A 报错、切 B 正常」交替出现，状态沉淀后自愈。两层修复：**① remember() 继承守卫**——改为 `handle ?? (prior.token === token ? prior.handle : undefined)`，令牌变了绝不继承旧 handle，缺失时由 /v1/ 前缀退回令牌前 12 位（与鉴权天然同源）；**② 前缀令牌纠偏**——拼前缀前先按活动令牌反查用户池（池条目以 handle 为键、令牌为账号令牌，二者必然同账号），查到即用池里的 handle，从根上保证「前缀账号 ≡ 鉴权账号」。离线回归：test-session-namespace 8 项 + test-failover 23 项 + test-version-gate 10 项 + test-notice-heal 11 项全过。

"Recurrence of the 'This conversation belongs to another Freepi account' refusal after account switches: a transient handle/token desync pointed 0.4.31's session namespace at the wrong account. Android field timeline: switch to 389377616 at 22:39:26 → model call refused at 22:39:44; switch to dba1796 → fine; switch back → refused again; unrepeatable once state settled. Root cause: a session entry's handle and token can briefly disagree — remember() handling a post-reload banner beat/claim that carries the NEW token without a handle in the body keeps the OLD account's handle via `handle ?? prior.handle` ({ token: new, handle: old }); the /v1/ prefix then builds `<old-account>:<session-id>` (already bound upstream to the old account) while Authorization carries the new account's token — the binding check fires, producing the alternating fail/ok pattern until the state settles. Two-layer fix: (1) remember() inheritance guard — `handle ?? (prior.token === token ? prior.handle : undefined)`, a changed token never inherits the old handle, and the missing-handle case falls back to the /v1/ token-prefix (same origin as auth by construction); (2) prefix token reconciliation — before building the prefix the active token is looked up in the user pool (pool entries are keyed by handle and hold that account's token, so the pair always agrees) and the pool handle wins, guaranteeing prefix account ≡ auth account. Offline regression: test-session-namespace 8 + test-failover 23 + test-version-gate 10 + test-notice-heal 11, all passing.

---

## 0.4.32 — 2026-12-31

### 修复 · Fixed

**guard 守护进程把正常升级当破坏处理，与 pnpm 竞争重建出「指向自身」的死链接（ELOOP），插件从此无法升级/卸载。** Android（dsh-go web profile，`/root/.dsh/profiles/web`）现场实证：guard 每 5 秒巡检，`dsh plugin add dsh-freepi-lan`（pnpm）在窗口内改写 `package.json`、清理 `node_modules` 条目，guard 把两者都当损坏——① 把市场写入的新版 specifier 当损坏**回写成 `link:<插件目录>`**（而本插件所有平台的安装形态就是「真实目录 = `profile/node_modules/dsh-freepi-lan`」，这个 link: 目标在 pnpm 眼里就是条目自身）；② 条目被 pnpm 清掉后立即重建，而**自指保护恰好被短路**：`HERE === LINK` 比较放在 `realpathSync(LINK)` 的同一个 try 里，条目刚被清掉时 `realpathSync` 先抛 ENOENT，catch 把整个保护块跳掉，`symlinkSync(HERE, LINK)` 建出 target=自身的符号链接；③ 任何包管理操作解析该路径即 ELOOP，升级/卸载死锁，只能 `kill $(cat .../freepi-lan-guard.pid)` 并删死链后重装。三层修复：**升级让位**——盯 `package.json`/`pnpm-lock.yaml`/`node_modules/.modules.yaml` 的 mtime，任一在两次巡检间变动即认定包管理器在工作，全部自愈静默 30 秒（不与 pnpm 赛跑）；**回写判定反转**——只有声明缺失或 link: 指向别的本地路径（真损坏）才补写，semver/`npm:`/`file:`/远端源一律尊重（旧白名单 `github:|https?:|git+` 漏掉 semver 正是回写根因），且 `HERE === LINK`（入口形态）时一个字都不写；**自指保护重写**——先做不触碰文件系统的 `resolve` 比较（拦死自指/嵌套两种形态），`realpath` 只做辅助，且建完**回读校验**：`realpath(LINK) !== realpath(HERE)` 当场拆除走复制兜底，死链不允许过夜。配套：`install.mjs --stop-guard`（带 pid 身份确认，SIGHUP 优雅退出：写墓碑→停反代→清 pid 文件），`--uninstall` 先调它；package.json 挂 `preuninstall` 钩子（`npm uninstall`/生命周期兼容的卸载器自动先停守护）；`install.mjs` 入口形态检测同样先 realpath 再比较，npm 真实目录形态不再自建链接；`--stop-guard` 同时显式停反代（Windows 无 SIGHUP 链，反代 pid 文件 `freepi-lan-proxy.pid` 供安装器定位）并代清两个 pid 文件；guard 新增 **pnpm remove 式卸载识别**——插件目录与 dependencies 声明同时消失且持续 10 秒 = 用户卸载，guard 主动退出让位（卸载判定优先于让位窗口，不被 30 秒静默挡住）；卸载退出路径统一清 pid 文件。**端到端竞争验证 17/17**（真实 guard 进程 vs 模拟 pnpm：升级三步竞走后新 specifier 不被回写、条目非自指、内容为新版、guard 存活；条目+声明持续消失时 guard ≤25 秒退出让位且删除状态不被复活；`--stop-guard` 在 Windows 无 SIGHUP 路径下 guard 退出 + pid 清理）。离线回归 4 套件 55 项全过。

"Guard daemon treated normal upgrades as corruption and raced pnpm, rebuilding node_modules/dsh-freepi-lan as a symlink pointing at itself (ELOOP) — upgrades and uninstalls then deadlocked until the guard was killed by hand (Android dsh-go field report). Three layers fixed: (1) yield window — guard watches mtimes of package.json / pnpm-lock.yaml / node_modules/.modules.yaml; any change between 5s polls suspends all self-heal for 30s instead of racing the package manager; (2) write-back judgment inverted — only a missing specifier or a link: pointing elsewhere (real corruption) is healed; semver / npm: / file: / remote specs are respected (the old whitelist github:|https?:|git+ missed bare semver, which was the write-back root cause), and in the entry form (HERE === LINK, npm real-dir install) nothing is written at all; (3) self-reference guard rewritten — resolve-based comparison first (immune to the ENOENT short-circuit that bypassed the old realpath-in-try block), plus read-back verification after every rebuild: realpath(LINK) must equal realpath(HERE) or the link is removed on the spot and the copy fallback runs; a dead self-looping link never survives a cycle. Support: install.mjs --stop-guard (pid-identity-checked, SIGHUP graceful exit on POSIX writing the tombstone, stopping the proxy and clearing the pidfile), wired into --uninstall and a package.json preuninstall hook; install.mjs entry-form detection canonicalizes HERE via realpath before comparing; --stop-guard also stops the proxy explicitly (Windows has no SIGHUP chain; the proxy pidfile freepi-lan-proxy.pid lets the installer find it) and clears both pidfiles; guard learns pnpm-remove-style uninstall detection — plugin dir plus dependencies entry disappearing together for 10s means user uninstall, guard exits to yield (uninstall detection runs before the yield window so it is never blocked by the 30s quiet); every uninstall exit path clears the pidfiles. End-to-end race verification 17/17 (real guard process vs simulated pnpm: after the three-step upgrade race the new specifier stays, the entry is not self-referencing and holds the new version, guard survives; when dir+declaration stay gone the guard exits within 25s and the removal is not resurrected; --stop-guard works on the Windows no-SIGHUP path with pidfile cleanup). Offline regression suites 55/55."

---

## 0.4.31 — 2026-12-31

### 修复 · Fixed

**多用户轮换后，同一对话换号续聊被上游拒绝：「This conversation belongs to another Freepi account. Sharing or rotating accounts isn't allowed; use one account per person.」** 根因不在插件，在上游的账号绑定策略：官方插件每个模型调用都带 `x-session-id`（= DSH 会话 id，一个对话一个），上游把这条「对话」绑死在**第一次使用它的账号**上；而反代自 0.4.16 起把 `/v1/` 的 Authorization 换成当前活动账号的令牌——切号后同一 `x-session-id` 配上新令牌，上游就按「多人共用/轮换账号」拒绝。修法在反代：`/v1/` 请求的 `x-session-id` 按当前活动账号加前缀（`<账号>:<原id>`，handle 清洗成 URL 安全字符；旧会话没记 handle 时退回令牌前 12 位），每个账号各占独立会话命名空间——上游视角里切号 = 新会话，绑定校验永远撞不上；同账号前缀恒定，单账号行为与从前完全一致。DSH 每次请求都重发全量历史、上游会话不存上下文，所以切号接聊不丢任何内容，只是上游把它当新对话计数。`FREEPI_SESSION_PER_ACCOUNT=0` 可关闭回退旧行为。离线集成测试 `test-session-namespace.mjs` 8 项全过（双账号同 id 各自隔离、同账号两次请求前缀稳定、关闭开关透传、无头请求不伪造、无 handle 令牌兜底、handle 特殊字符清洗、非 /v1/ 路径不受影响）；既有 `test-failover.mjs` 23 项、`test-version-gate.mjs` 10 项、`test-notice-heal.mjs` 11 项回归全过。

"Fix for upstream rejecting a conversation after rotating accounts: the official plugin sends the DSH session id as x-session-id on every model call, upstream binds that conversation to the first account that used it, and the proxy swaps in the active account's token per 0.4.16 — so continuing the same conversation under a different account trips the 'one account per person' refusal. The proxy now prefixes /v1/ x-session-id with the active account (sanitized handle, falling back to the first 12 token chars for legacy sessions), giving each account its own conversation namespace: a switch looks like a fresh conversation upstream, the binding check never fires, and single-account behavior is byte-for-byte unchanged. FREEPI_SESSION_PER_ACCOUNT=0 restores the old pass-through. Offline suite test-session-namespace.mjs 8/8 plus all existing regressions pass."

---

## 0.4.30 — 2026-12-31

### 修复 · Fixed

**「200 内嵌公告」自愈 + 默认版本追平 0.6.49。** 2026-12-31 实测上游把版本风控从 426 降级成「正常 200 + 在模型输出尾部塞 Note from Freepi / paused until ads / out of date 公告」——0.4.27 的 426 自愈永远不触发。现在反代对 `/v1/` 响应（200 透传与 409 非满载透传分支）挂被动公告扫描器：只旁观 `data` 事件、只扫前 64KB、不碰流式管道；命中公告 → 查 npm 上 free-pi-cli 最新版（10 分钟缓存）→ 确实高于当前版本才走同一套 gate 自愈（持久化 `version-gate.json`，后续请求全部换新版本头）。当前这条被污染的响应原样放行（流式无法撤回），自愈只保证之后的请求干净。60 秒节流防「每响应都查 npm / 刷日志」；`FREEPI_NOTICE_HEAL=0` 关闭；`FREEPI_NPM_LATEST_URL` 可指向测试假源。离线集成 `test-notice-heal.mjs` 11 项全过（公告 200 放行 + gate 落盘 + 下一请求干净、重启恢复、npm 回落不倒退、开关对照、非满载 409 透传回归）；既有 `test-version-gate.mjs` 10 项（改用固定 `FREEPI_CLIENT_VERSION` 使断言不随默认值漂移）、`test-failover.mjs` 23 项回归全过。`DEFAULT_CLIENT_VERSION` 0.6.45 → 0.6.49（2026-12-31 npm 最新），新装不再吃一次公告才自愈。实现注记：扫描器声明必须在 409 转移分支之前——该分支会提前 return，声明放后面会让回调引用踩 TDZ 直接崩进程（E 场景回归覆盖）。

"Self-heal for the new-style enforcement: upstream now injects an out-of-date/paused notice into an otherwise-200 model response instead of returning 426, so the old heal never fired. The proxy passively scans /v1/ responses (200 passthrough and non-capacity-409 passthrough) for the notice — a side-band data listener, first 64KB, never touching the stream — and on a hit checks the latest free-pi-cli on npm (10-min cache), persisting the gate only if it is actually higher; the polluted response passes through untouched (streaming cannot be recalled) and every later request uses the healed version. 60s throttle, FREEPI_NOTICE_HEAL=0 to disable, FREEPI_NPM_LATEST_URL overridable for tests; offline suite test-notice-heal.mjs 11/11. DEFAULT_CLIENT_VERSION bumped 0.6.45 → 0.6.49 so fresh installs don't eat one notice first. Implementation note: the scanner must be declared before the 409 failover branch — that branch returns early, and a later declaration would TDZ-crash the process from its own callbacks (covered by suite case E).

---

## 0.4.29 — 2026-12-31

### 修复 · Fixed

**「新增用户」后横幅不回登录页、旧账号取消不掉。** 点「＋ 新增用户」后 `clear-active` 实际执行成功（sessions.json 已清空、旧令牌备份进池），但横幅 iframe 从未被重载——运行日志里 0 次 `GET /dsh/frame`，旧 iframe 每 3 秒的心跳被墓碑拦下刷屏 `resurrect blocked`，横幅也就永远收不到「signedIn:false」广播，`data-fp-lan-hidden` 一直挂着、登录页出不来。三个叠加缺陷一次修掉（都在 client.js）：① `bannerIframes()` 用顶层 `querySelectorAll` 找横幅 iframe，新版桌面壳把横幅渲染进 open shadow root 后找不到——现在顶层落空时递归深入 shadowRoot 搜索（src 带 8788/freepi 的 iframe 只有横幅，不会误伤）；② `pollUsers()` 的同源→反代降级挂在 `.catch` 上，而同源路由没注册时返回 401 是正常响应不是 reject，兜底永远不触发——改成任何 `!r.ok` 都降级反代直连；③ active 轮询 30s → 3s，清令牌后横幅几秒内重载回登录页，不用等半分钟。

"Fix for the 'add user' flow silently stalling: clear-active actually succeeded (sessions.json emptied, token backed up to the pool) but the banner iframe was never reloaded — the log showed zero GET /dsh/frame while the stale iframe's 3s beats kept hitting the tombstone. Three stacked defects fixed in client.js: bannerIframes() now recurses into open shadow roots when the top-level selector finds nothing (the new desktop shell renders the banner inside a shadow root); pollUsers() falls back to the proxy on any !r.ok (a 401 from an unregistered same-origin route is a normal response, so the old .catch fallback never fired); and the active poll interval is 30s → 3s so the banner reloads to the login page within seconds of clearing.

---

## 0.4.28 — 2026-12-31

### 修复 · Fixed

**桌面端「导入用户池」点了没反应。** 导入按钮用 `window.prompt()` 取粘贴码，而 Electron 渲染进程从设计上不支持 `prompt()`（永远返回 null 只打一条告警），点按钮直接命中 `if (!code) return` 静默返回——没有任何提示。改成面板内联输入框：点「导入用户池」展开 textarea（Esc 可关闭），「取消 / 确认导入」两键；确认导入仍走同源 `/freepi-lan/users/import`，失败降级反代 `/__fp-users/import`。顺带补了导出的反代兜底：同源导出路由个别实例没注册（实测 401），现在 `!r.ok` 也退到反代直连（该兜底逻辑导入侧本来就有）。

"Desktop 'Import user pool' button did nothing: the prompt() dialog is unsupported in Electron renderers (always returns null with a warning), so the click silently hit 'if (!code) return'. Replaced with an inline textarea that expands on click (Esc to dismiss) plus Cancel/Confirm buttons; confirm still posts to the same-origin import route and falls back to the proxy. Also added the missing proxy fallback to the export path (the import path already had one).

---

## 0.4.27 — 2026-12-30

### 修复 · Fixed

**上游版本门槛提到 0.6.45，模型调用报 426「your free-pi-cli 0.6.42 is below the required minimum (0.6.45)」。** 2026-12-30 起 FreePi 上游把 free-pi-cli 最低版本从 0.6.28 提到 0.6.45，反代默认自报的 `0.6.42` 落到门槛之下，`/v1/chat/completions` 返回 426。这是同一个版本门槛的第三次收紧（0.6.28→0.6.42→0.6.45），改法与 0.4.24 相同：`freepi-proxy.mjs` 的 `CLIENT_VERSION` 默认值提到 `0.6.45`（`FREEPI_CLIENT_VERSION` 环境变量仍可覆盖）。实测：改完杀掉旧反代、guard 8 秒内重拉新代码，经代理 POST `/v1/chat/completions`（model=particle）返回 **200**、正常 assistant 回复，426 消失。这次是**追赶式升级**——上游已两次在两次发布之间抬门槛（0.6.42 是 12-21 的上游最新，12-30 就不够用了），后续上游再抬时优先用 `FREEPI_CLIENT_VERSION` 环境变量热覆盖应急，同时跟进改默认值。

**版本门槛自愈：上游再抬门槛不再需要发版，426 一次自动跟涨。** 上面那条是同一门槛的第三次收紧（0.6.28→0.6.42→0.6.45），每次都得改默认值+重启反代。0.4.27 直接把「追赶」自动化：反代收到上游 426 时，从错误体解析要求的最低版本（优先匹配「required minimum (X)」文案，JSON 与纯文本都认；兜底取错误体里出现的最大 semver），把 X 持久化到插件目录的 `version-gate.json`，**立即换新版本头重发当前请求**——用户侧无感，这一轮对话不失败；之后的请求与 `fetchQuota`/`postFrame` 心跳全部自动用新版本。重启后启动即从门槛文件恢复（并打一行 `version gate X -> Y` 日志）。优先级：门槛文件 > `FREEPI_CLIENT_VERSION` 环境变量 > 默认值（0.6.45）；门槛回落时已持久化的高版本不倒退（上游从不会要求「更旧」，持久值只会 ≥ 最低要求）。解析不出更高版本（门槛没涨、文案变了、body 与当前版本相同）时按原样透传，不瞎猜；重发封顶 3 次防极端循环。没有做「自报超高版本」方案：上游除了最低门槛还可能按版本做功能开关，自报一个不存在的 99.x 是赌它不检查。离线集成测试 `test-version-gate.mjs` 10 项全过（JSON/纯文本自愈、重启恢复、门槛回落不倒退、9.99.99 极端值），既有 `test-failover.mjs` 23 项回归全过。

"Two fixes in one: the immediate bump (upstream raised the free-pi-cli minimum to 0.6.45, so the proxy's self-reported 0.6.42 failed /v1/chat/completions with 426) and the permanent cure — the proxy now self-heals the version gate. On upstream 426 it parses the required minimum from the error body ('required minimum (X)', JSON or plain text, falling back to the largest semver found), persists it to version-gate.json, and immediately retries the current request with the new version header, so the user's turn never fails; all later requests and the quota/frame beats use the healed version. On restart the gate is restored from the file (with a startup 'version gate X -> Y' log line). Precedence: gate file > FREEPI_CLIENT_VERSION env > default (0.6.45). A persisted version never steps down when the gate drops. If the body yields nothing higher than the current version, the 426 passes through unchanged; heals are capped at 3 retries. Deliberately NOT shipping a 'report a huge version' approach — upstream may feature-gate or sanity-check by version. New offline suite test-version-gate.mjs: 10/10; existing test-failover.mjs regression: 23/23.
---

## 0.4.26 — 2026-12-26

### 新增 · Added

**模型满载（409 `model_at_capacity`）链式故障转移，busy 不再打断对话。** 2026-12-25 起上游 `particle` 路由频繁满载，单次 409 直接把整轮对话打成「本轮运行失败」。现在反代收到 409 且响应体 `code=model_at_capacity` 时链式转移：① 同模型等 2 秒重发一次（万一刚好挤进去）；② 仍 409 就改用上游响应里 `suggested_model` 建议的模型重发；③ 建议模型也忙就再试最后一轮（共 1+3=4 次尝试）；全部失败才把最后的 busy 错误原样透传。转移是逐跳的——每跳都重新听上游当次的 `suggested_model`（实测链 particle→deepseek-v4.1-flash→glm-5.3-flash）；每跳重发前照例补一拍 JIT 心跳（在线窗口窄）。成功时响应头 `x-freepi-failover: <实际模型>`（仅排障可见）；非满载 409（如 `code=conflict`）与非 JSON 请求不参与转移、行为与 0.4.25 完全一致。开关：`FREEPI_FAILOVER=0` 关闭，`FREEPI_FAILOVER_MAX`（默认 3）、`FREEPI_FAILOVER_MS`（默认沿用 `FREEPI_PROXY_RETRY_MS`，再默认 2000ms）可调。离线集成测试 23 项全过（含 502 重试回归、FAILOVER=0 对照）。

"The proxy now survives upstream model-capacity rejections (HTTP 409, code=model_at_capacity) instead of failing the whole turn. On a capacity 409 it chains: retry once with the same model, then re-issue with the upstream's suggested_model, then one final attempt with the suggested model (1+3=4 attempts); only if all fail does the busy error pass through unchanged. Each hop re-reads the fresh suggested_model (verified chain particle→deepseek-v4.1-flash→glm-5.3-flash) and re-beats the JIT heartbeat before resending. Success adds an x-freepi-failover header naming the model that actually answered; non-capacity 409s and non-JSON requests behave exactly as 0.4.25. Toggles: FREEPI_FAILOVER=0 to disable, FREEPI_FAILOVER_MAX (default 3), FREEPI_FAILOVER_MS (default follows FREEPI_PROXY_RETRY_MS, then 2000ms). Offline integration suite: 23/23 (incl. 502-retry regression and FAILOVER=0 control).

---

## 0.4.25 — 2026-12-24

### 修复 · Fixed

**主日志无上限增长（实测 18 MB / 29 万行，约 3.5 MB/天）。** `guard.mjs` 的 `append()` 纯追加、没有任何大小检查，反代的 stdout/stderr 也直连同一个文件，于是 `/dsh/frame/beat` 心跳（每 3 秒两次，且被 `users-api` 前缀重复记一行）加上 `/me/stats`、`/__fp-users` 轮询，把日志顶成无限增长。现在：① 每次落盘前 `statSync` 查大小，超过 `FREEPI_LOG_MAX_BYTES`（默认 8 MB）就滚成 `.1`，只保留一份，总量封顶 16 MB；② 滚动后旧 fd 仍指向 `.1` 会继续写大，所以滚完重拉反代让它重开文件（20 秒防抖）；③ 去掉 `users-api` 重复行；④ 心跳与状态轮询默认不记，`FREEPI_PROXY_VERBOSE=1` 可全量恢复。

"Main log grew without bound — 18 MB / 290k lines observed, ~3.5 MB/day. guard.mjs append() had no size check and the proxy's stdout/stderr went straight into the same file, so /dsh/frame/beat heartbeats (twice every 3s, one duplicate via the users-api prefix) plus /me/stats and /__fp-users polling drove it up forever. Now: size is checked before each write and the file rolls to .1 past FREEPI_LOG_MAX_BYTES (default 8 MB, one backup kept, so 16 MB hard cap); the proxy is restarted after a roll (20s debounce) because its O_APPEND fd would otherwise keep growing the renamed file; the duplicate users-api line is gone; heartbeats and status polling are silent unless FREEPI_PROXY_VERBOSE=1.

---

## 0.4.24 — 2026-12-21

### 修复 · Fixed

**版本门槛修复实测通过（0.4.23 的补全版）。** 0.4.23 首版只改了 `x-freepi-client-version`，上游仍 426——下载 free-pi-cli 0.6.42 源码坐实：模型调用实际发的是 **`x-client-version`**（另有 `x-session-id`）。0.4.24 两个头都改写，实测模型调用 200、上游正常应答。此条为最终生效版本。

"Complete version-gate fix (supersedes 0.4.23's partial attempt). 0.4.23 only rewrote x-freepi-client-version and upstream still 426'd — downloading free-pi-cli 0.6.42 source showed model calls actually send x-client-version (plus x-session-id). 0.4.24 rewrites both headers; verified live: model call 200, upstream answers normally.

---

## 0.4.23 — 2026-12-21

### 修复 · Fixed

**FreePi 上游强制客户端版本 ≥0.6.28，官方插件自报 0.1.0-beta.3 被拒。** 上游开始校验 free-pi-cli 版本，模型调用报「your free-pi-cli is below the required minimum (0.6.28)」。反代是全部请求的必经之路：转发头统一改写 `x-client-version`（真实 free-pi-cli 0.6.x 模型调用实际发的头名；反代下载 0.6.42 源码坐实）与 `x-freepi-client-version`，覆盖模型调用、fetchQuota、postFrame 心跳/claim。`FREEPI_CLIENT_VERSION` 环境变量可覆盖跟进新版。

"FreePi's upstream now enforces a minimum client version (0.6.28) and rejects the official plugin's self-reported 0.1.0-beta.3. The proxy rewrites x-freepi-client-version to 0.6.28 on every upstream-bound request (fetchQuota and postFrame beats/claims included). FREEPI_CLIENT_VERSION env var overrides it to follow newer minimums.

---

## 0.4.22 — 2026-12-18

### 修复 · Fixed

**模型选择器旁的额度胶囊在同一行出现两枚。** `ensurePill()` 按「选择器根容器」去重，但一行里可能匹配到两个选择器根、或升级重启后模块双实例化（各自注入一枚同 id 胶囊）。现在按「行」去重：`ensurePill()` 先查行内是否已有 `#fp-lan-quota-pill`，有就复用，没有才新建；移除分支与卸载清理同步改为按行。

"Two quota pills could appear on one composer row: ensurePill() deduped per model-selector root, but a row can match two roots, or the module can double-instantiate after upgrades/restarts (each injecting its own same-id pill). Now deduped per row: ensurePill() reuses an existing #fp-lan-quota-pill in the row if present, creating one only when absent; removal and unmount cleanup follow the row key.

---

## 0.4.21 — 2026-12-18

### 增强 · Enhanced

**启动自愈：升级清掉 sessions.json 后自动恢复登录态。** 实测（2026-12-18）`dsh plugin add` 覆盖升级会整目录替换插件目录，登录态 sessions.json 被清掉（用户池 users.json 因文件占用侥幸存活，不可依赖）。现在反代每次启动检查会话存储：为空且用户池非空时自动认领池里第一个用户（写 sessions.json + 起心跳），横幅立即恢复折叠。与导入自动认领共用 `autoAdoptIfEmpty()`；「新增用户」主动清空后的 65 秒抑制窗口内不触发（那是登录新账号的意图），窗口外正常自愈。

"Startup self-heal for a wiped session store. A dsh plugin add upgrade replaces the whole plugin directory and wipes sessions.json (the user pool only survives by file-occupation luck). The proxy now checks the session store on every start: empty pool non-empty → auto-adopts the first pooled user (writes sessions.json + starts the beat), restoring the collapsed banner at once. Shares autoAdoptIfEmpty() with import auto-adopt; a 65s suppression window after an explicit clear (add-user flow) prevents adopting while the user intends to sign in to a new account.

---

## 0.4.20 — 2026-12-18

### 增强 · Enhanced

**导入用户池后自动认领第一个用户（新设备导入即登录）。** 之前 `importUsers()` 只写用户池（users.json），不写活动会话（sessions.json）——新设备上导入后横幅仍是登录页形态，必须手动点一次「切换」才认登录态。现在导入完成后，若本机没有活动会话，自动 `switchUser()` 认领池中第一个用户，sessions.json 当场生成，横幅立即折叠；已有会话的原设备导入不打断当前账号。导入响应新增 `autoAdopted` 字段告知客户端认领了谁。

"Importing the user pool now auto-adopts the first user. Previously importUsers() only wrote the user pool (users.json), not the active session (sessions.json) — on a fresh device the banner stayed in login-page form until the user manually clicked Switch. Now, after import, if there is no active session on this device, it auto-switchUser()s the first pooled user, generating sessions.json immediately so the banner collapses at once; imports on a device that already has a session leave the current account untouched. The import response gains an autoAdopted field.

---

## 0.4.19 — 2026-12-18

### 修复 · Fixed

**设置页阈值保存后重开显示旧值。** 阈值输入框用 `defaultValue`（非受控）——保存成功后 `act()` 里的 `load()` 虽然刷新了 `data`，但已挂载的输入框不会重新取值，重开面板时组件未真正重挂载就拿到旧 state。修复：给输入框加 `key="threshold-" + data.threshold`，值变化即强制重挂载重新取值。

"The settings-page threshold input kept showing the stale value after saving. It used defaultValue (uncontrolled): after act()'s load() refreshed data, the mounted input never re-read it, so reopening showed the old state. Fix: key the input on the threshold value so it remounts and re-reads when it changes.

---

## 0.4.18 — 2026-12-17

### 修复 · Fixed

**安装器防自引用符号链接（手机 ELOOP 死锁的预防）。** `linkOrCopy()` 在插件目录（HERE）与 node_modules 连接路径（LINK）重合、或 LINK 落在 HERE 之内时，`symlinkSync` 会造出指向自身的链接——引擎 `realpath` 解析时 ELOOP 死循环、致命退出。2026-12-17 手机实测：卸载旧版后 proot 里留下自引用链接，引擎 exit 1 且安全模式也封终端。`linkOrCopy()` 现在先做路径重合检查，重合即拒绝安装。

"Installer now refuses a self-referential symlink. linkOrCopy() checks that the plugin directory and the node_modules link path do not coincide (or that the link lives inside the plugin directory) before creating the link; a coincidence would produce a link pointing at itself, which makes the engine's realpath ELOOP-loop to a fatal exit (observed on Android/proot 2026-12-17). Refuses installation when the paths coincide.

---

## 0.4.17 — 2026-12-17

### 修复 · Fixed

**宿主「已安装插件」页里 dsh-freepi-lan 名字下没有简介，别的插件都有。** 宿主插件管理页不读 package.json 的 description，而是直接读插件导出的 locale JSON 里的 `meta.title` / `meta.description`（不激活插件即可读取）。补 `locale/en.json` 与 `locale/zh.json`（title: FreePi LAN / FreePi 局域网），package.json 加 `"./locale/*.json"` 导出与 files 条目，对齐 dsh-handoff-session 的写法。

"The host's installed-plugins page showed no description under dsh-freepi-lan while other plugins had one. The host plugin manager reads meta.title / meta.description from the plugin's exported locale JSON, not package.json description. Added locale/en.json and locale/zh.json (title: FreePi LAN / FreePi LAN-zh) plus the "./locale/*.json" export and files entry in package.json, matching dsh-handoff-session.

---

## 0.4.16 — 2026-12-17

### 修复 · Fixed

**跨设备导入用户池后，横幅一直显示登录页不折叠 + FreePi 模型调用 401 unauthorized（Android/proot 实测）。** 两处叠加，都在 freepi-proxy.mjs：

1. **frame 注入按 sessions[queryId] 查会话**，queryId 是本机 install_id，但导入/切换写入 sessions.json 的键是源设备的 install_id，两边对不上 → `session=no`，横幅拿不到 fp_session。现在 frame HTML 注入前若本机 id 无会话，把当前活动令牌兜底绑到本机 id（sessions[queryId] = 活动会话），横幅永远跟随当前活动账号。
2. **上游 /v1/ 只认会话令牌**，而官方插件带的是本机安装密钥 fpi_...，账号切换/导入后 401。现在 /v1/ 转发前统一把 `headers.authorization` 换成 `sessions[activeInstallId()]` 的活动令牌；fpi_ 安装密钥仍只用于心跳/claim，不用于模型调用。

"After cross-device import of the user pool the banner stayed on the login page and FreePi model calls returned 401 unauthorized (Android/proot). Two stacked root causes, both in freepi-proxy.mjs:

1. Frame injection looked up sessions[queryId] where queryId is the local install_id, but import/switch wrote sessions.json keyed by the source device's install_id — they could never match, so the frame got session=no and no fp_session. Now before injecting frame HTML, if the local id has no session the active token is bound to it (sessions[queryId] = active session), so the banner always follows the current active account.
2. Upstream /v1/ only accepts session tokens, but the official plugin sends the local install key (fpi_...), which 401s after account switch/import. Now before forwarding /v1/, headers.authorization is replaced with the active session token from sessions[activeInstallId()]; the fpi_ install key is still used for heartbeat/claim only, never for model calls.

---

## 0.4.15 — 2026-12-17

### 修复 · Fixed

**切换/新增用户后，对话栏模型选择器旁的额度胶囊不跟着切换（桌面实测）。** 根因：act() 成功只刷新用户列表，从不触发额度胶囊的 refreshQuota——胶囊数据（quota）是旧账号的，切换后一直显示旧额度。现在 act() 成功且路径是 switch/clear-active/threshold 时立即 refreshQuota()。

"After switching or adding a user the quota pill next to the model selector didn't follow the switch (desktop). Root cause: act() refreshed the user list but never triggered the pill's refreshQuota — the pill kept showing the previous account's quota. act() now calls refreshQuota() on success for switch/clear-active/threshold paths.

### 新功能 · New

**设置页加「导出用户池到剪贴板」/「导入用户池（粘贴码）」。** 导出：反代 /__fp-users/export 返回完整用户池（threshold + users 含令牌），客户端 navigator.clipboard.writeText 放剪贴板；导入：输入框粘贴码 → POST /__fp-users/import（同源路由优先，失败降级反代直连）→ 反代 importUsers 合并进池（同 handle 覆盖、缺 installId 的生成独立 ID、threshold 覆盖），导入后列表刷新。跨设备迁移用户池用。

"Settings panel now has Export / Import for the user pool. Export: the proxy's /__fp-users/export returns the full pool (threshold + users with tokens) and the client copies it to the clipboard; Import: paste the code → POST /__fp-users/import (same-origin first, fallback to direct proxy) → importUsers merges it into the pool (same handle overwrites, missing installIds get fresh ones, threshold overwrites) and refreshes the list. For migrating the pool across devices.
# 更新日志 · Changelog

本文件记录 `dsh-freepi-lan` 的所有重要变更，中英双语并列。
All notable changes to `dsh-freepi-lan`, in Chinese and English.

版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。
Versioning follows [Semantic Versioning](https://semver.org/).

---

## 0.4.9 — 2026-12-17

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
