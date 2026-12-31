// 跨平台路径与能力探测。Windows / macOS / Linux / Android(proot) 共用一套逻辑。
//
// 关键原则：不假设任何目录存在，不假设有写权限，拿不到就退回下一个候选。
// 所有路径都能被环境变量覆盖，方便异常环境（proot、容器、便携版）手工指定。
import { accessSync, constants, mkdirSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export const PLATFORM = process.platform
export const IS_WIN = PLATFORM === 'win32'
export const IS_MAC = PLATFORM === 'darwin'
export const IS_ANDROID = PLATFORM === 'android' ||
  (PLATFORM === 'linux' && /android/i.test(process.env.PREFIX || '') ) ||
  (PLATFORM === 'linux' && /com\.termux|proot/i.test(process.env.PWD || ''))
export const IS_LINUX = PLATFORM === 'linux'

/** 插件自身所在目录（不受 DSH_HOME 影响）。
 *  优先级：FREEPI_PLUGIN_DIR 环境变量 > import.meta.url 推导。
 *  为什么要环境变量兜底：自指链接（node_modules/dsh-freepi-lan -> 自身）存在时，
 *  import.meta.url 推出来的就是自指路径，guard 会用它重建出自指链接、钉出自指
 *  link: 声明，堵死整个 profile 的 pnpm 安装（ELOOP）。显式指定真实目录
 *  （安装器/启动脚本导出 FREEPI_PLUGIN_DIR）可从根上避免，遍历 package.json
 *  的隐式推导反而会在自指形态下误命中自指目录本身，不可用。 */
export const HERE = process.env.FREEPI_PLUGIN_DIR
  ? resolve(process.env.FREEPI_PLUGIN_DIR)
  : dirname(fileURLToPath(import.meta.url))

/** 可写性探测：目录存在且能写入。 */
export function isWritable(dir) {
  try {
    accessSync(dir, constants.W_OK)
    return true
  } catch {
    return false
  }
}

/** 尝试创建目录，成功且可写才算数。 */
function ensureDir(dir) {
  try {
    mkdirSync(dir, { recursive: true })
    return isWritable(dir)
  } catch {
    return false
  }
}

/** DSH 主目录：环境变量优先，否则 ~/.dsh（与官方 resolveDshHome 一致）。 */
export function dshHome(env = process.env) {
  const raw = env.DSH_HOME
  if (typeof raw === 'string' && raw.trim() !== '') return resolve(raw)
  return join(homedir(), '.dsh')
}

/**
 * 运行期文件（pid / 日志）存放目录。
 *
 * 顺序：环境变量 → DSH_HOME/logs → 系统临时目录 → 插件目录。
 * 每一级都真的建一下并试写，避免在只读根文件系统上拿到一个假路径。
 */
export const LOG_DIR = (() => {
  const candidates = [
    process.env.FREEPI_LOG_DIR,
    join(dshHome(), 'logs'),
    join(tmpdir(), 'dsh-freepi-lan'),
    HERE,
  ].filter((item) => typeof item === 'string' && item !== '')

  for (const dir of candidates) if (ensureDir(dir)) return dir
  return tmpdir() // 全都不行也返回一个路径，写失败由调用方静默处理
})()

export const PIDFILE = join(LOG_DIR, 'freepi-lan-guard.pid')
export const PROXY_PIDFILE = join(LOG_DIR, 'freepi-lan-proxy.pid')
export const PROXY_LOG = join(LOG_DIR, 'freepi-lan.log')
export const GUARD_LOG = join(LOG_DIR, 'freepi-lan-guard.log')
export const PAIRING_LOG = join(LOG_DIR, 'freepi-lan-pairing.log')

/**
 * 多用户池（v0.4.0）：每个登录过的 FreePi 账号一个条目（handle 作键），
 * 存令牌 + 缓存的额度快照 + 低额度切换阈值。与 sessions.json（当前活动会话）
 * 分开放：活动会话只有一份，用户池可以攒多个，随时切换。
 */
export const USERS_STORE = (() => {
  const env = process.env.FREEPI_USERS_STORE
  if (typeof env === 'string' && env.trim() !== '') return resolve(env)
  return isWritable(HERE) ? join(HERE, 'users.json') : join(LOG_DIR, 'users.json')
})()

/**
 * 会话令牌落盘位置。
 * 放插件目录里，保证「插件在哪，令牌就在哪」，跟 DSH_HOME 挪位置也不会丢。
 * 插件目录不可写时退回 LOG_DIR。
 */
export const SESSION_STORE = (() => {
  const env = process.env.FREEPI_PROXY_STORE
  if (typeof env === 'string' && env.trim() !== '') return resolve(env)
  return isWritable(HERE) ? join(HERE, 'sessions.json') : join(LOG_DIR, 'sessions.json')
})()

/** 默认 profile 目录。 */
export function profileDir(env = process.env) {
  const raw = env.FREEPI_PROFILE_DIR
  if (typeof raw === 'string' && raw.trim() !== '') return resolve(raw)
  return join(dshHome(env), 'profiles', 'web')
}

/**
 * 把路径转成 pnpm 认识的 link: 值。
 * Windows 的反斜杠在 package.json 里会被当转义，必须统一成正斜杠。
 */
export function toLinkSpec(dir) {
  const p = resolve(dir)
  return 'link:' + (IS_WIN ? p.replace(/\\/g, '/') : p)
}

/** 给日志用的一行环境摘要。 */
export function describeEnv() {
  return `platform=${PLATFORM}${IS_ANDROID ? '(android)' : ''} dshHome=${dshHome()} logDir=${LOG_DIR} store=${SESSION_STORE}`
}

export { sep }
