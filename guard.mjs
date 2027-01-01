// dsh-freepi-lan 守护进程（全平台通用）
//
// 四件事，都不需要重启引擎：
//  1. 反代看门狗：每 15 秒确认 8788 还活着，掉了立刻拉起。
//  2. 配置守卫：每 5 秒检查 profile 配置里 dsh-freepi-lan 还在不在；检测到
//     pnpm/包管理器正在改 profile 时全部自愈让位 30 秒（升级窗口不与 pnpm 赛跑）。
//     插件市场卸载/重装 FreePi 会重写 profile/package.json 的 bundles 和 dependencies，
//     顺带把本插件挤掉，还可能被 pnpm 清掉 node_modules 连接。少了任何一样，
//     下次引擎启动横幅就没了 —— 这里发现就按原样补回去。
//  3. lockfile 自愈：pnpm v11 hoisted profile 里 file: tgz 升级/卸载中断会把
//     lockfile version 锁成 link:node_modules/<pkg>（自指），此后任何 headless
//     install 都在同一处 same-path 报错死锁，牵连 profile 内所有插件装卸。
//     发现自指/嵌套记录就把 version 改写到 node_modules 之外的稳定目录
//     （local-pkgs/dsh-freepi-lan），让毒记录失去生长的土壤。
//  4. 用户主动卸载识别：插件管理器卸载会写补丁层 disabled: true，
//     一旦观察到就停止一切自愈并安静退出，把控制权还给卸载器（v0.3.9）。
//
// 由 index.js 在引擎启动时 detached 拉起；引擎重启不影响本进程继续守着。
//
// v0.4.25：日志轮转。此前 append() 纯追加、无任何大小检查，实测每 3 秒两行
// 心跳（/dsh/frame/beat）把主日志顶到 18 MB / 29 万行，约 3.5 MB/天无限增长。
// 现在每次落盘前 statSync 查大小，超过 LOG_MAX_BYTES（默认 8 MB）就把现有文件
// rename 成 .1（保留一份），新写入进空文件。反代子进程持有的是 O_APPEND fd，
// 轮转后继续往同一个 inode 写，会绕过上限 —— 所以轮转时也要重拉反代。
import { spawn } from 'node:child_process'
import {
  closeSync, cpSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync,
  readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { basename, join, resolve } from 'node:path'

import {
  GUARD_LOG, HERE, IS_WIN, PIDFILE, PROXY_LOG, PROXY_PIDFILE,
  describeEnv, profileDir, sep, toLinkSpec,
} from './paths.mjs'
import { applyHeal, chooseStableLocation, extractTarball, healDecision, locateRecords } from './lockfile-heal.mjs'
import { portOpen } from './proc.mjs'

const PROXY = join(HERE, 'freepi-proxy.mjs')
const PORT = Number(process.env.FREEPI_PROXY_PORT || 8788)
const HOST = process.env.FREEPI_PROXY_HOST || '0.0.0.0'
const LOG = process.env.FREEPI_PROXY_LOG || PROXY_LOG

const PKG = 'dsh-freepi-lan'
const ROW_ID = 'freepi-lan'
const PROFILE_DIR = profileDir()
const PROFILE_PKG = join(PROFILE_DIR, 'package.json')
const PROFILE_PATCH = join(PROFILE_DIR, 'cordis.patch.yml')
const APP_PATCH = '/etc/dsh-app/dsh-web.patch.yml'
const LINK = join(PROFILE_DIR, 'node_modules', PKG)
const TOMBSTONE = join(HERE, '.uninstall-requested')
// node_modules 之外的稳定目录形态（v0.4.35）：插件真实目录的副本放在这里，
// lockfile 的自指声明统一改写成指向它——「指向 node_modules 条目自身」的
// 自指死链从源头消失（0.4.34 修复残留 + file: tgz 升级中断共同毒源）。
const STABLE_DIR = join(PROFILE_DIR, 'local-pkgs', PKG)

// Windows 忽略 mode；其它平台用 0600/0644 收一下权限
const MODE_FILE = IS_WIN ? undefined : { mode: 0o644 }

// v0.4.25：日志上限（默认 8 MB，FREEPI_LOG_MAX_BYTES=0 关闭轮转）
const LOG_MAX = Number(process.env.FREEPI_LOG_MAX_BYTES ?? 8 * 1024 * 1024)

function fileSize(path) {
  try { return statSync(path).size } catch { return 0 }
}

/** 超过上限就把文件滚成 `.1`（只保留一份），返回是否真的滚了 */
function rotateIfBig(path) {
  if (!(LOG_MAX > 0) || fileSize(path) < LOG_MAX) return false
  const prev = `${path}.1`
  try { if (existsSync(prev)) unlinkSync(prev) } catch { /* 被占着就下次再说 */ }
  try { renameSync(path, prev) } catch { return false }
  return true
}

function append(path, row) {
  try {
    const fd = openSync(path, 'a')
    try { writeFileSync(fd, row) } finally { closeSync(fd) }
  } catch { /* 写不进去就静默，功能照旧 */ }
}

let rotatingUntil = 0

function log(line) {
  const row = `${new Date().toISOString()} ${line}\n`
  rotateIfBig(GUARD_LOG)
  append(GUARD_LOG, row)
  // 主日志同时充当反代子进程的 stdout/stderr（O_APPEND fd）。滚动改名后旧 fd
  // 仍指向 `.1`，会把它继续写大 —— 所以滚完必须重拉反代，让它重开新文件。
  if (rotateIfBig(LOG) && Date.now() > rotatingUntil) {
    rotatingUntil = Date.now() + 20000
    try { proxyChild?.kill() } catch { /* 已经不在跑了 */ }
    append(LOG, `${new Date().toISOString()} log rotated (prev -> ${LOG}.1), proxy restarting\n`)
  }
  append(LOG, row)
}

/* ── 1. 反代看门狗 ───────────────────────────────────────── */

let proxyChild = null // 反代子进程句柄（卸载时随 guard 一起结束）

function launchProxy() {
  let fd = 'ignore'
  try { fd = openSync(LOG, 'a') } catch { /* 无日志也能跑 */ }

  const child = spawn(process.execPath, [PROXY], {
    detached: true,
    windowsHide: true, // Windows：不要弹控制台黑窗
    stdio: ['ignore', fd, fd],
    env: { ...process.env, FREEPI_PROXY_HOST: HOST, FREEPI_PROXY_PORT: String(PORT) },
  })
  proxyChild = child
  // 反代也留 pid 文件：guard 死了（或被 --stop-guard 终止）之后，反代仍要能被
  // 卸载器/安装器单独找到并停掉，否则 Windows 上没有 SIGHUP 链，反代变孤儿。
  try { writeFileSync(PROXY_PIDFILE, String(child.pid), MODE_FILE) } catch { /* 记不上就算了 */ }
  child.on('error', (e) => log(`反代启动失败：${e.message}`))
  child.on('exit', (code) => {
    if (uninstallObserved()) return // 用户卸载了，反代随 guard 一起走
    log(`反代退出（code=${code}），15 秒内重拉`)
  })
  child.unref()
  if (typeof fd === 'number') try { closeSync(fd) } catch { /* 子进程已持有 */ }
}

/* ── 用户主动卸载识别 ─────────────────────────────────────── */

/**
 * 用户主动卸载时插件管理器会写 `disabled: true`（dsh-plugin-manager 的
 * disableBundle 路径），并删 node_modules 连接、移除 bundles/dependencies 注册。
 * 配置守卫分不清「市场误删」和「用户卸载」，会把卸载当故障修回去 ——
 * 卸载永远卸不干净。这里把 disabled 标记当用户意图信号：
 * 一旦观察到，guard 停止一切自愈（配置/连接/反代），安静退出，把控制权还给卸载器。
 */
let uninstallSeen = null // null=未观察到；true=已确认卸载；false=曾观察到但用户已重装

function rowDisabledIn(text) {
  const blockRe = new RegExp(`- id: ${ROW_ID}\\n(?:.*\\n)*?[ \\t]+disabled: true`, 'm')
  return blockRe.test(text)
}

function uninstallObserved() {
  if (uninstallSeen === true) return true
  const sources = []
  try { sources.push(readFileSync(PROFILE_PATCH, 'utf8')) } catch {}
  try { sources.push(readFileSync(APP_PATCH, 'utf8')) } catch {}
  if (sources.some(rowDisabledIn)) {
    uninstallSeen = true
    return true
  }
  return pnpmRemoveObserved()
}

/**
 * pnpm remove 式卸载识别（v0.4.32）：`dsh plugin remove` / npm 卸载不写 disabled
 * 标记，只做三件事——删 node_modules 条目（= 删本插件真实目录）、从 dependencies
 * 摘声明、（有时）从 bundles 摘注册。三者同时消失 = 用户在卸载，立即退出让位；
 * 只要真实目录还在（升级中 pnpm 只是暂时拆掉重建），就不算卸载，照常等让位窗口。
 * v0.4.35 补充稳定目录形态（HERE = local-pkgs 副本）：卸载器不认识副本目录，
 * 只会删 node_modules 入口 + deps 声明，所以这一形态的卸载信号 = 声明消失
 * 且 node_modules 入口也没了（副本本体还在不算数）。
 */
let removeCandidateSince = 0

function pnpmRemoveObserved() {
  let depAbsent = false
  try {
    depAbsent = !(JSON.parse(readFileSync(PROFILE_PKG, 'utf8')).dependencies || {})[PKG]
  } catch { depAbsent = false } // package.json 正被写半截，不算
  const gone = (p) => { try { return !existsSync(p) } catch { return true } }
  const stableForm = resolve(HERE) === resolve(STABLE_DIR)
  const dirGone = stableForm
    ? (depAbsent && gone(LINK))
    : gone(join(HERE, 'package.json'))
  if (!depAbsent) { removeCandidateSince = 0; return false }
  if (!dirGone) { removeCandidateSince = 0; return false }
  // 首次观察到只挂起，连续两个周期（≥10 秒）仍在才确认——升级中目录+声明的
  // 同时消失往往只是亚秒级窗口；即便极慢设备上误判，引擎侧 60 秒心跳也会在
  // 升级完成后重拉新 guard，不会留下反代缺位。
  const now = Date.now()
  if (!removeCandidateSince) { removeCandidateSince = now; return false }
  if (now - removeCandidateSince >= 10000) {
    log('检测到插件目录与 dependencies 同时消失且持续（pnpm remove 式卸载）：自愈停止，guard 退出让位')
    removeCandidateSince = 0
    return true
  }
  return false
}

/** 用户重装后（注册恢复且行不再 disabled）清除意图标记，让自愈恢复。 */
function refreshUninstallState() {
  if (uninstallSeen !== true) return
  let patch
  try { patch = readFileSync(PROFILE_PATCH, 'utf8') } catch { return }
  if (!rowDisabledIn(patch)) {
    uninstallSeen = false
    try { unlinkSync(TOMBSTONE) } catch {}
    log('卸载标记已清除（用户重装），自愈恢复正常')
  }
}

/** 观察到卸载：写墓碑、停反代、清 pid 文件、退出进程，把控制权还给卸载器。 */
async function exitForUninstall() {
  try { writeFileSync(TOMBSTONE, `${new Date().toISOString()} guard 观察到卸载，已退出\n`, MODE_FILE) } catch {}
  log('检测到用户主动卸载：自愈全部停止，反代随 guard 结束，guard 退出')
  try { unlinkSync(PIDFILE) } catch { /* 没有就算了 */ }
  try { proxyChild?.kill('SIGTERM') } catch { /* 反代可能已退 */ }
  // 稳定副本是本守护写的自愈设施：用户卸载了本插件就一起清掉，不给 profile 留孤儿目录
  try { rmSync(join(PROFILE_DIR, 'local-pkgs', PKG), { recursive: true, force: true }) } catch {}
  try { process.kill(process.pid, 'SIGTERM') } catch { process.exit(0) }
}

/* ── 2. profile 配置守卫 ─────────────────────────────────── */

/* ── 包管理器活动让位 ─────────────────────────────────────── */
// pnpm add / 插件市场升级会在几十秒内反复改写 package.json、pnpm-lock.yaml 和
// node_modules/.modules.yaml，与守卫的 5 秒轮询赛跑必然互相踩：守卫把升级写入的
// 新 specifier 当损坏修回，升级又把守卫刚重建的连接清掉。这里盯这三个文件的
// mtime，任何一个在两次轮询之间变了、且变化发生在近 30 秒内，就认定包管理器
// 正在工作，全部自愈静默 30 秒，把窗口让干净。
const ACTIVITY_FILES = [
  PROFILE_PKG,
  join(PROFILE_DIR, 'pnpm-lock.yaml'),
  join(PROFILE_DIR, 'node_modules', '.modules.yaml'),
]
const ACTIVITY_SEEN = new Map()
let quietUntil = 0

function packageManagerBusy() {
  const now = Date.now()
  if (now < quietUntil) return true
  for (const file of ACTIVITY_FILES) {
    let mtime = 0
    try { mtime = statSync(file).mtimeMs } catch { continue }
    const prev = ACTIVITY_SEEN.get(file)
    ACTIVITY_SEEN.set(file, mtime)
    if (prev !== undefined && prev !== mtime && now - mtime < 30000) {
      quietUntil = now + 30000
      log('检测到包管理器活动（package.json / lockfile 变动），自愈让位 30 秒')
      return true
    }
  }
  return false
}

/** 原子写：先写临时文件再 rename，避免和 pnpm / 插件市场同时写时留下半个文件。 */
function writeJsonAtomic(path, value) {
  const tmp = `${path}.guard-${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', MODE_FILE)
  renameSync(tmp, path)
}

/**
 * 把插件补回 profile/package.json。
 * bundles 里插到 dsh-free-pi-official 后面（它一定在，因为这就是我们要护的东西），
 * 找不到就追加到末尾。dependencies 用 link: 指回插件目录。
 */
function healProfilePackage() {
  if (uninstallObserved()) return // 用户卸载中，不修配置
  let raw
  try { raw = readFileSync(PROFILE_PKG, 'utf8') } catch { return }
  let doc
  try { doc = JSON.parse(raw) } catch { return } // 正在被写，下一轮再来
  if (!doc || typeof doc !== 'object') return

  const changes = []

  const deps = (doc.dependencies && typeof doc.dependencies === 'object') ? doc.dependencies : {}
  // 稳定目录形态（v0.4.35）：声明写相对 file:，不写绝对路径（便携/跨盘都能解析）
  const wantDep = resolve(HERE) === resolve(STABLE_DIR)
    ? `file:./local-pkgs/${PKG}`
    : toLinkSpec(HERE)
  const cur = deps[PKG]
  // 外部源一律尊重，不强制改回 link:。旧版只豁免 github:/https:/git+ 三种前缀，
  // 插件市场 / `dsh plugin add` 写回的 semver specifier（^0.4.31 之类）不命中白名单，
  // 被当成损坏改回 link:<插件目录>——而本插件在所有平台的安装形态就是
  // 「真实目录位于 profile/node_modules 内」，这个 link: 目标在 pnpm 眼里就是
  // node_modules 条目自身，add 升级时按声明重建出「指向自身」的死链（ELOOP，
  // 升级死锁起点，Android 现场实证）。判定反转：只有声明缺失、或声明是 link:
  // 但指向别的本地路径（真正的损坏）才补写；semver / npm: / file: / 远端源全不动。
  const curLinkTarget = (typeof cur === 'string' && cur.startsWith('link:'))
    ? resolve(cur.slice(5))
    : null
  const missing = cur === undefined
  const mislinked = curLinkTarget !== null && curLinkTarget !== resolve(HERE)
  // 安装形态 = 插件真实目录就是 node_modules 条目本身时，link: 声明必然自指，
  // 一个字都不能写——升级完全交给 pnpm。
  if ((missing || mislinked) && resolve(HERE) !== resolve(LINK)) {
    deps[PKG] = wantDep
    doc.dependencies = deps
    changes.push('dependencies')
  }

  const profile = (doc.dsh && typeof doc.dsh === 'object' && doc.dsh.profile && typeof doc.dsh.profile === 'object')
    ? doc.dsh.profile
    : null
  if (profile) {
    const bundles = Array.isArray(profile.bundles) ? profile.bundles : []
    if (!bundles.includes(PKG)) {
      const anchor = bundles.indexOf('dsh-free-pi-official')
      if (anchor >= 0) bundles.splice(anchor + 1, 0, PKG)
      else bundles.push(PKG)
      profile.bundles = bundles
      changes.push('bundles')
    }
  }

  if (changes.length === 0) return
  try {
    writeJsonAtomic(PROFILE_PKG, doc)
    log(`profile 配置被改动了，已修回：${changes.join('、')}（引擎下次启动即恢复；当前进程不受影响）`)
  } catch (e) {
    log(`profile 配置修回失败：${e.message}`)
  }
}

/**
 * node_modules 里的连接可能被真实 pnpm install 清掉，断了就重连。
 *
 * 平台差异：
 *  - Linux / macOS / Android：普通符号链接即可（macOS 同样不需要特权）
 *  - Windows：符号链接要管理员权限或开发者模式，普通用户会 EPERM；
 *    改用目录联接（junction，重解析点，不需要特权）；
 *    连 junction 都失败（比如在 FAT32 / 网络盘上）就复制整个目录。
 *
 * 三条路都失败才算真失败，日志里写清楚卡在哪一步。
 */
function healLink() {
  if (uninstallObserved()) return // 用户卸载中，不重建连接
  let st = null
  try { st = lstatSync(LINK) } catch { /* 不存在，重建 */ }
  if (st && (st.isSymbolicLink() || st.isDirectory())) return // 目录形态也算可用

  // 自指保护（重写）。旧版把字符串比较 `HERE === LINK` 放进 realpathSync(LINK)
  // 的同一个 try：LINK 刚被 pnpm 清掉时 realpathSync 先抛 ENOENT，catch 把
  // 整个保护块跳掉，随后的 symlinkSync(HERE, LINK) 就建出 target=自身的死链
  // （Android 升级 ELOOP 现场实证）。本插件在所有平台的安装形态都是
  // 「真实目录 = node_modules/dsh-freepi-lan」，一旦该目录被 pnpm 拆走重建，
  // HERE 与 LINK 就是同一路径——这里先做不触碰文件系统的 resolve 比较，拦死
  // 自指/嵌套两种死链形态，realpath 只做辅助。
  const hereAbs = resolve(HERE)
  const linkAbs = resolve(LINK)
  if (hereAbs === linkAbs || linkAbs.startsWith(hereAbs + sep) || hereAbs.startsWith(linkAbs + sep)) {
    log(`插件目录与 node_modules 连接重合（${HERE}）：跳过重建，避免自指死链堵死 pnpm`)
    return
  }
  let hereReal = ''
  try { hereReal = realpathSync(HERE) } catch { return } // 真实目录读不到，无法安全重建

  try { unlinkSync(LINK) } catch { /* 可能刚被别人删掉 */ }

  const errors = []

  // 1) 符号链接：非 Windows 一次就成。建完立刻回读校验——链接的真实解析
  //    必须落在插件真实目录上；解析回 LINK 自身（自指）或别处一律当场拆除，
  //    不让死链过夜，宁可走复制兜底。
  for (const type of IS_WIN ? ['junction', 'dir'] : ['dir']) {
    try {
      symlinkSync(HERE, LINK, type)
      let back = ''
      try { back = realpathSync(LINK) } catch { /* 解析失败按死链处理 */ }
      if (back !== hereReal) {
        try { unlinkSync(LINK) } catch {}
        throw new Error(`回读=${back || '不可解析'} ≠ ${hereReal}`)
      }
      log(`node_modules 连接被清掉了，已重建（${type}）`)
      return
    } catch (e) {
      errors.push(`${type}=${e.code || e.message}`)
    }
  }

  // 2) 兜底：复制目录。占空间，但任何文件系统都能用
  try {
    cpSync(HERE, LINK, {
      recursive: true,
      force: true,
      filter: (src) => !src.endsWith('sessions.json'), // 令牌不复制，避免两处不同步
    })
    log('软链与联接都不可用，已复制插件目录到 node_modules')
  } catch (e) {
    log(`node_modules 连接全部失败：${errors.join(' ')} 复制=${e.code || e.message}`)
  }
}

/* ── lockfile 自愈（v0.4.35 重写）────────────────────────── */

/**
 * 修 pnpm-lock.yaml importer 里本插件的自指/嵌套 version（headless install 死锁
 * 的直接毒源）。0.4.34 版是死代码：正则按「key 行下一行就是 link: 值」写，pnpm
 * v11 importer 是 specifier/version 两行布局，永远匹配不上；就算匹配上，条目形态
 * 下写回 link:${HERE} 也恰好等于自指值（空转修复）。现在走 lockfile-heal.mjs：
 *  - specifier 指向本插件 tgz 且文件在场 → 写回 pnpm 成功态 file: 形态（零副作用）；
 *  - 否则确保 <profile>/local-pkgs/dsh-freepi-lan 稳定副本在场，写回 link: 该副本；
 *  - specifier 自身也解析进条目内部时一并改写（否则修完下一次 install 原路中毒）。
 */
function healLockfile() {
  if (uninstallObserved()) return // 用户卸载中，不动 lockfile
  const LOCKFILE = join(PROFILE_DIR, 'pnpm-lock.yaml')
  let text
  try { text = readFileSync(LOCKFILE, 'utf8') } catch { return } // 无 lockfile 不管
  if (!text.includes(PKG)) return

  const records = locateRecords(text, PKG)
  if (records.length === 0) return

  let patched = text
  const notes = []
  for (const location of records) {
    const decision = healDecision(location.fields, HERE, LINK, PROFILE_DIR, PKG)
    if (decision.action === 'none') {
      if (decision.reason) notes.push(decision.reason)
      continue
    }
    const next = applyHeal(patched, location, decision)
    if (next === patched) continue // 幂等：已是目标值
    patched = next
    notes.push(decision.reason)
  }
  if (patched === text) return
  try {
    const tmp = `${LOCKFILE}.guard-${process.pid}.tmp`
    writeFileSync(tmp, patched, MODE_FILE)
    renameSync(tmp, LOCKFILE)
    log(`lockfile 自指声明已修复：${notes.join('；')}`)
  } catch (e) {
    log(`lockfile 修回失败：${e.message}`)
  }
}

/** 列出本插件可用的 tgz（local-tarballs 目录，dsh-freepi-lan[-版本].tgz），新版在前。 */
function listPluginTarballs() {
  const dir = join(PROFILE_DIR, 'local-tarballs')
  const files = []
  try {
    for (const name of readdirSync(dir)) {
      const stem = name.replace(/\.tgz$/i, '')
      if ((stem === PKG || stem.startsWith(`${PKG}-`)) && name.toLowerCase().endsWith('.tgz')) {
        files.push(join(dir, name))
      }
    }
  } catch { /* 目录不存在 */ }
  // 版本号大的排前面（semver 主.次.补丁逐段数值比较，解析不了的不升级）
  return files.sort((a, b) => {
    const ver = (p) => (basename(p).replace(/\.tgz$/i, '').replace(`${PKG}-`, '').match(/\d+(?:\.\d+)*$/) || ['0'])[0]
      .split('.').map(Number)
    const [x, y] = [ver(a), ver(b)]
    for (let i = 0; i < 3; i++) {
      const d = (y[i] || 0) - (x[i] || 0)
      if (d !== 0) return d
    }
    return 0
  })
}

/**
 * 轮询维护稳定目录副本（v0.4.35）：仅当依赖声明或 lockfile version 已处于稳定
 * 形态（file:./local-pkgs/... / link:local-pkgs/...）才动手；副本缺失或 HERE 版本
 * 更新时刷新副本。升级让位窗口内不跑（外层已挡）。
 */
function maintainStableCopy() {
  if (uninstallObserved()) return
  const declaredStable = (() => {
    try {
      return (JSON.parse(readFileSync(PROFILE_PKG, 'utf8')).dependencies || {})[PKG] === `file:./local-pkgs/${PKG}`
    } catch { return false }
  })()
  const lockStable = (() => {
    try {
      const text = readFileSync(join(PROFILE_DIR, 'pnpm-lock.yaml'), 'utf8')
      return locateRecords(text, PKG).some((rec) => {
        const v = rec.fields.version?.value ?? ''
        return v === `link:local-pkgs/${PKG}` || v === `file:local-pkgs/${PKG}`
      })
    } catch { return false }
  })()
  if (!declaredStable && !lockStable) return // 形态未确立，不动

  let needCopy = false
  try {
    const stableVer = String(JSON.parse(readFileSync(join(STABLE_DIR, 'package.json'), 'utf8')).version ?? '')
    const hereVer = String(JSON.parse(readFileSync(join(HERE, 'package.json'), 'utf8')).version ?? '')
    if (resolve(HERE) !== resolve(STABLE_DIR) && hereVer && hereVer !== stableVer) needCopy = true
  } catch {
    needCopy = true // 副本缺失（首次恢复）或读不出
  }
  if (!needCopy) return
  try {
    // 复制源：HERE 优先（旧形态真实目录），缺席退条目本体；都不在则跳过
    let src = HERE
    try { if (!existsSync(join(HERE, 'package.json'))) src = LINK } catch { src = LINK }
    if (!existsSync(join(src, 'package.json'))) { log('稳定副本维护：源目录缺席，跳过'); return }
    mkdirSync(join(PROFILE_DIR, 'local-pkgs'), { recursive: true })
    rmSync(STABLE_DIR, { recursive: true, force: true })
    cpSync(src, STABLE_DIR, {
      recursive: true,
      force: true,
      dereference: true, // HERE 可能是 junction/symlink 条目，必须解引用复制内容
      filter: (file) => !file.endsWith('sessions.json') && !file.endsWith('.uninstall-requested'),
    })
    if (!existsSync(join(STABLE_DIR, 'package.json'))) throw new Error('复制结果不完整')
    log(`稳定副本已更新：local-pkgs/${PKG}（源=${resolve(src) === resolve(LINK) ? 'node_modules 条目' : '插件目录'}）`)
  } catch (e) {
    log(`稳定副本维护失败：${e.message}`)
  }
}

/**
 * 恢复模式（v0.4.35）：依赖声明整个缺失（半途而废的 add/remove 后，反代还活着、
 * 引擎侧包还在内存里）→ 不动 lockfile，把声明重建为稳定目录形态
 * file:./local-pkgs/<pkg>：node_modules 之外的目录依赖在 hoisted 下不会产出
 * link:node_modules/<pkg> 毒 version（实测：成功态 version 是普通 semver）。
 * 副本来源优先解包 local-tarballs 的 tgz（可能比现场目录更新），失败退复制目录。
 */
function repairRegistration() {
  if (uninstallObserved()) return
  let doc
  try { doc = JSON.parse(readFileSync(PROFILE_PKG, 'utf8')) } catch { return }
  const deps = (doc.dependencies && typeof doc.dependencies === 'object') ? doc.dependencies : {}
  if (deps[PKG] !== undefined) return // 声明还在：无论什么形态都不替人改主意（healLockfile 管毒形态）

  // 1) 优先解包 tgz（保持版本来源与安装器一致）
  const tarballs = listPluginTarballs()
  for (const tgz of tarballs) {
    try {
      mkdirSync(join(PROFILE_DIR, 'local-pkgs'), { recursive: true })
      rmSync(STABLE_DIR, { recursive: true, force: true })
      extractTarball(readFileSync(tgz), STABLE_DIR)
      JSON.parse(readFileSync(join(STABLE_DIR, 'package.json'), 'utf8')) // 解包结果必须像回事
      deps[PKG] = `file:./local-pkgs/${PKG}`
      doc.dependencies = deps
      writeJsonAtomic(PROFILE_PKG, doc)
      log(`恢复模式：已从 ${basename(tgz)} 解包稳定副本，依赖声明重建为 file:./local-pkgs/${PKG}`)
      return
    } catch (e) {
      log(`恢复模式：${basename(tgz)} 解包失败（${e.message}），试下一个/退回目录复制`)
    }
  }
  // 2) 退回：复制插件真实目录或条目本体
  const stable = chooseStableLocation(HERE, LINK, PROFILE_DIR, PKG)
  if (!stable || !existsSync(join(stable, 'package.json'))) {
    log('恢复模式：无 tgz 且无可复制的目录，跳过')
    return
  }
  try {
    deps[PKG] = `file:./local-pkgs/${PKG}`
    doc.dependencies = deps
    writeJsonAtomic(PROFILE_PKG, doc)
    log('恢复模式：依赖声明重建为 file:./local-pkgs/...（副本已就位）')
  } catch (e) {
    log(`恢复模式：声明写回失败：${e.message}`)
  }
}

/* ── 启动 ───────────────────────────────────────────────── */

async function main() {
  // SIGHUP = 卸载/升级方（install.mjs --stop-guard）发来的优雅退出信号：
  // 写墓碑停自愈、停反代、清 pid 文件、退出。与"观察到 disabled 标记"同一条路。
  if (!IS_WIN) {
    try {
      process.on('SIGHUP', () => { exitForUninstall() })
    } catch { /* 平台不支持就算了 */ }
  }

  // index.js 靠这个文件判断守护是否在岗，必须和进程同时出现
  try { writeFileSync(PIDFILE, String(process.pid), MODE_FILE) } catch { /* 只影响判活效率 */ }

  log(`守护启动 pid=${process.pid} ${describeEnv()} profile=${PROFILE_DIR} proxy=${HOST}:${PORT}`)

  if (!(await portOpen(PORT))) launchProxy()

  setInterval(async () => {
    try {
      if (uninstallObserved()) { await exitForUninstall() }
      if (!(await portOpen(PORT))) { log('反代掉了，重新拉起'); launchProxy() }
    } catch { /* 下一轮 */ }
  }, 15000)

  setInterval(() => {
    try {
      // 卸载判定放在让位检查之前：pnpm remove 式卸载本身就是包管理器活动，
      // 不能被 30 秒让位窗口挡住——卸载要尽快退出让位（10 秒连续观测防
      // 升级误判，见 pnpmRemoveObserved）。
      if (uninstallObserved()) { exitForUninstall() }
    } catch { /* 下一轮 */ }
    try { refreshUninstallState() } catch { /* 忽略 */ }
    if (packageManagerBusy()) return // 包管理器窗口内全部自愈让位
    if (removeCandidateSince) return // 卸载候选确认期（≥10 秒）：一切自愈冻结，防把卸载当损坏修回去
    try { healProfilePackage() } catch { /* 忽略 */ }
    try { healLink() } catch { /* 忽略 */ }
    try { healLockfile() } catch { /* 忽略 */ }
    try { maintainStableCopy() } catch { /* 忽略 */ }
    try { repairRegistration() } catch { /* 忽略 */ }
  }, 5000)

  // 启动时先修一次
  if (!packageManagerBusy()) {
    healProfilePackage()
    healLink()
    try { healLockfile() } catch { /* 忽略 */ }
    try { maintainStableCopy() } catch { /* 忽略 */ }
    try { repairRegistration() } catch { /* 忽略 */ }
  }

  // 启动自检：用户已卸载（补丁层 disabled 标记）→ 停止自愈并退出，把控制权还给卸载器
  if (uninstallObserved()) {
    await exitForUninstall()
  }

  if (!existsSync(PROFILE_PKG)) {
    log(`提示：${PROFILE_PKG} 还不存在，等引擎首次启动生成后会自动补配置`)
  }
}

main()
