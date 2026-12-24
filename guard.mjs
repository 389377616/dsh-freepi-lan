// dsh-freepi-lan 守护进程（全平台通用）
//
// 四件事，都不需要重启引擎：
//  1. 反代看门狗：每 15 秒确认 8788 还活着，掉了立刻拉起。
//  2. 配置守卫：每 5 秒检查 profile 配置里 dsh-freepi-lan 还在不在。
//     插件市场卸载/重装 FreePi 会重写 profile/package.json 的 bundles 和 dependencies，
//     顺带把本插件挤掉，还可能被 pnpm 清掉 node_modules 连接。少了任何一样，
//     下次引擎启动横幅就没了 —— 这里发现就按原样补回去。
//  3. lockfile 自愈：旧版修复残留的自指 link: 声明在 pnpm-lock.yaml 里，headless
//     install 先读 lockfile 照旧建自指链接 → ELOOP → lockfile 不更新，死循环。
//     发现声明指向 node_modules 自身就改回真实目录，让升级后自动痊愈。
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
  closeSync, cpSync, existsSync, lstatSync, openSync, readFileSync,
  realpathSync, renameSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

import {
  GUARD_LOG, HERE, IS_WIN, PIDFILE, PROXY_LOG,
  describeEnv, profileDir, toLinkSpec,
} from './paths.mjs'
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

/** 观察到卸载：写墓碑、停反代、退出进程，把控制权还给卸载器。 */
async function exitForUninstall() {
  try { writeFileSync(TOMBSTONE, `${new Date().toISOString()} guard 观察到卸载，已退出\n`, MODE_FILE) } catch {}
  log('检测到用户主动卸载（补丁层 disabled 标记）：自愈全部停止，反代随 guard 结束，guard 退出')
  try { proxyChild?.kill('SIGTERM') } catch { /* 反代可能已退 */ }
  try { process.kill(process.pid, 'SIGTERM') } catch { process.exit(0) }
}

/* ── 2. profile 配置守卫 ─────────────────────────────────── */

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
  const wantDep = toLinkSpec(HERE)
  const cur = deps[PKG]
  // 远端源（github:/https: 等）尊重用户选择，不强制改回 link:——
  // 用户切到远端发布源后，pnpm outdated 才能发现新版。
  const isRemoteSpec = typeof cur === 'string' && /^(github:|https?:|git\+)/.test(cur)
  if (cur !== wantDep && !isRemoteSpec) {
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
  try {
    const st = lstatSync(LINK)
    if (st.isSymbolicLink() || st.isDirectory()) return // 目录形态也算可用
  } catch { /* 不存在，重建 */ }

  // 自指保护：HERE 若解析到 LINK 自身（自指链接形态），建出去就是
  // node_modules/dsh-freepi-lan -> 自身，任何遍历它的 pnpm 操作都 ELOOP。
  // 这种形态宁可留断链让 pnpm 正常装，也不重建自指。
  try {
    const hereReal = realpathSync(HERE)
    const linkReal = realpathSync(LINK)
    if (hereReal === linkReal || HERE === LINK) {
      log(`HERE 解析到 node_modules 连接自身（${HERE}）：跳过重建，避免自指链接堵死 pnpm`)
      return
    }
  } catch { /* realpath 失败（连接已断）就继续正常重建 */ }

  try { unlinkSync(LINK) } catch { /* 可能刚被别人删掉 */ }

  const errors = []

  // 1) 符号链接：非 Windows 一次就成
  for (const type of IS_WIN ? ['junction', 'dir'] : ['dir']) {
    try {
      symlinkSync(HERE, LINK, type)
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

/* ── lockfile 自愈 ───────────────────────────────────────── */

/** 旧版修复残留的自指 specifier：headless install 先读 lockfile，照旧记录
 *  建自指链接 → ELOOP → lockfile 不更新 → 循环断不掉（升级后自动痊愈的最后
 *  一环）。发现 lockfile 里 freepi-lan 的 link: 声明指向 node_modules 自身就改回。 */
function healLockfile() {
  if (uninstallObserved()) return // 用户卸载中，不动 lockfile
  const LOCKFILE = join(PROFILE_DIR, 'pnpm-lock.yaml')
  let text
  try { text = readFileSync(LOCKFILE, 'utf8') } catch { return } // 无 lockfile 不管
  if (!text.includes('node_modules/dsh-freepi-lan')) return // 无自指残留

  const selfRe = new RegExp(`(dsh-freepi-lan:\\n\\s+(?:specifier|version): )link:[^\\n]*node_modules/dsh-freepi-lan[^\\n]*`, 'g')
  const fixed = text.replace(selfRe, `$1link:${HERE}`)
  if (fixed === text) return
  try {
    const tmp = `${LOCKFILE}.guard-${process.pid}.tmp`
    writeFileSync(tmp, fixed, MODE_FILE)
    renameSync(tmp, LOCKFILE)
    log(`lockfile 里 dsh-freepi-lan 的自指声明已改回真实目录（升级残留修复）`)
  } catch (e) {
    log(`lockfile 修回失败：${e.message}`)
  }
}

/* ── 启动 ───────────────────────────────────────────────── */

async function main() {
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
    try { refreshUninstallState() } catch { /* 忽略 */ }
    try { healProfilePackage() } catch { /* 忽略 */ }
    try { healLink() } catch { /* 忽略 */ }
    try { healLockfile() } catch { /* 忽略 */ }
  }, 5000)

  // 启动时先修一次
  healProfilePackage()
  healLink()

  // 启动自检：用户已卸载（补丁层 disabled 标记）→ 停止自愈并退出，把控制权还给卸载器
  if (uninstallObserved()) {
    await exitForUninstall()
  }

  if (!existsSync(PROFILE_PKG)) {
    log(`提示：${PROFILE_PKG} 还不存在，等引擎首次启动生成后会自动补配置`)
  }
}

main()
