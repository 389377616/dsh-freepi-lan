// dsh-freepi-lan 守护进程（全平台通用）
//
// 两件事，都不需要重启引擎：
//  1. 反代看门狗：每 15 秒确认 8788 还活着，掉了立刻拉起。
//  2. 配置守卫：每 5 秒检查 profile 配置里 dsh-freepi-lan 还在不在。
//     插件市场卸载/重装 FreePi 会重写 profile/package.json 的 bundles 和 dependencies，
//     顺带把本插件挤掉，还可能被 pnpm 清掉 node_modules 连接。少了任何一样，
//     下次引擎启动横幅就没了 —— 这里发现就按原样补回去。
//
// 由 index.js 在引擎启动时 detached 拉起；引擎重启不影响本进程继续守着。
import { spawn } from 'node:child_process'
import {
  closeSync, cpSync, existsSync, lstatSync, openSync, readFileSync,
  renameSync, symlinkSync, unlinkSync, writeFileSync,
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
const PROFILE_DIR = profileDir()
const PROFILE_PKG = join(PROFILE_DIR, 'package.json')
const LINK = join(PROFILE_DIR, 'node_modules', PKG)

// Windows 忽略 mode；其它平台用 0600/0644 收一下权限
const MODE_FILE = IS_WIN ? undefined : { mode: 0o644 }

function append(path, row) {
  try {
    const fd = openSync(path, 'a')
    try { writeFileSync(fd, row) } finally { closeSync(fd) }
  } catch { /* 写不进去就静默，功能照旧 */ }
}

function log(line) {
  const row = `${new Date().toISOString()} ${line}\n`
  append(GUARD_LOG, row)
  append(LOG, row)
}

/* ── 1. 反代看门狗 ───────────────────────────────────────── */

function launchProxy() {
  let fd = 'ignore'
  try { fd = openSync(LOG, 'a') } catch { /* 无日志也能跑 */ }

  const child = spawn(process.execPath, [PROXY], {
    detached: true,
    windowsHide: true, // Windows：不要弹控制台黑窗
    stdio: ['ignore', fd, fd],
    env: { ...process.env, FREEPI_PROXY_HOST: HOST, FREEPI_PROXY_PORT: String(PORT) },
  })
  child.on('error', (e) => log(`反代启动失败：${e.message}`))
  child.unref()
  if (typeof fd === 'number') try { closeSync(fd) } catch { /* 子进程已持有 */ }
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
  let raw
  try { raw = readFileSync(PROFILE_PKG, 'utf8') } catch { return }
  let doc
  try { doc = JSON.parse(raw) } catch { return } // 正在被写，下一轮再来
  if (!doc || typeof doc !== 'object') return

  const changes = []

  const deps = (doc.dependencies && typeof doc.dependencies === 'object') ? doc.dependencies : {}
  const wantDep = toLinkSpec(HERE)
  if (deps[PKG] !== wantDep) {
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
  try {
    const st = lstatSync(LINK)
    if (st.isSymbolicLink() || st.isDirectory()) return // 目录形态也算可用
  } catch { /* 不存在，重建 */ }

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

/* ── 启动 ───────────────────────────────────────────────── */

async function main() {
  // index.js 靠这个文件判断守护是否在岗，必须和进程同时出现
  try { writeFileSync(PIDFILE, String(process.pid), MODE_FILE) } catch { /* 只影响判活效率 */ }

  log(`守护启动 pid=${process.pid} ${describeEnv()} profile=${PROFILE_DIR} proxy=${HOST}:${PORT}`)

  if (!(await portOpen(PORT))) launchProxy()

  setInterval(async () => {
    try { if (!(await portOpen(PORT))) { log('反代掉了，重新拉起'); launchProxy() } } catch { /* 下一轮 */ }
  }, 15000)

  setInterval(() => {
    try { healProfilePackage() } catch { /* 忽略 */ }
    try { healLink() } catch { /* 忽略 */ }
  }, 5000)

  // 启动时先修一次
  healProfilePackage()
  healLink()

  if (!existsSync(PROFILE_PKG)) {
    log(`提示：${PROFILE_PKG} 还不存在，等引擎首次启动生成后会自动补配置`)
  }
}

main()
