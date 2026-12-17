#!/usr/bin/env node
// dsh-freepi-lan 通用安装器。
//
//   node install.mjs              # 装进默认 profile 并拉起
//   node install.mjs --profile web
//   node install.mjs --check      # 只检查环境，不改任何东西
//   node install.mjs --uninstall  # 从 profile 摘掉
//
// 在 Windows / macOS / Linux / Android(proot) 上行为一致：
// 不调用 bash、不依赖 chmod、不依赖符号链接权限。
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, copyFileSync, cpSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'

import { HERE, IS_WIN, PLATFORM, describeEnv, dshHome, isWritable, toLinkSpec } from './paths.mjs'

const PKG = 'dsh-freepi-lan'
const args = process.argv.slice(2)

const flag = (name) => args.includes(name)
const opt = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}

const PROFILE_NAME = opt('--profile', 'web')
const MODE_CHECK = flag('--check')
const MODE_UNINSTALL = flag('--uninstall')

const HOME = dshHome()
const PROFILE_DIR = resolve(opt('--dir', join(HOME, 'profiles', PROFILE_NAME)))
const PROFILE_PKG = join(PROFILE_DIR, 'package.json')
const MODULES = join(PROFILE_DIR, 'node_modules')
const LINK = join(MODULES, PKG)

const say = (s) => console.log(s)
const ok = (s) => console.log('  [OK] ' + s)
const warn = (s) => console.log('  [!]  ' + s)
const bad = (s) => console.log('  [X]  ' + s)

/* ── 环境检查 ─────────────────────────────────────────────── */

function envReport() {
  say('环境')
  say('  ' + describeEnv())
  ok(`Node ${process.version}`)

  const major = Number(process.versions.node.split('.')[0])
  if (major < 18) bad(`Node 版本过低（需要 18+），当前 ${process.version}`)
  else ok('Node 版本满足要求（18+）')

  const homeOk = existsSync(HOME)
  homeOk ? ok(`DSH_HOME 存在：${HOME}`) : bad(`DSH_HOME 不存在：${HOME}（先运行一次 dsh web）`)

  const profileOk = existsSync(PROFILE_PKG)
  profileOk ? ok(`profile 存在：${PROFILE_DIR}`) : bad(`profile 缺 package.json：${PROFILE_PKG}（先运行一次 dsh web）`)

  // 顺带确认 FreePi 官方插件在不在 —— 本插件是给它打补丁的
  if (profileOk) {
    try {
      const doc = JSON.parse(readFileSync(PROFILE_PKG, 'utf8'))
      const has = Boolean(doc.dependencies && doc.dependencies['dsh-free-pi-official'])
      has ? ok('已安装 dsh-free-pi-official') : warn('没找到 dsh-free-pi-official，本插件是它的补丁，先装它')
    } catch { warn('package.json 解析失败，跳过 FreePi 检查') }
  }

  const hereWritable = isWritable(HERE)
  hereWritable ? ok(`插件目录可写：${HERE}`) : warn(`插件目录只读：${HERE}（令牌会改存到日志目录）`)

  say('')
  return homeOk && profileOk && major >= 18
}

/* ── 连接 node_modules ────────────────────────────────────── */

function linkOrCopy() {
  mkdirSync(MODULES, { recursive: true })
  try { rmSync(LINK, { recursive: true, force: true }) } catch { /* 不存在 */ }

  // v0.4.18：防自引用。插件目录（HERE）与 node_modules 连接（LINK）重合、
  // 或 LINK 落在 HERE 之内时，symlinkSync 会造出指向自身的链接——引擎
  // realpath 解析时 ELOOP 死循环、致命退出（2026-12-17 手机实测）。
  const hereAbs = resolve(HERE)
  const linkAbs = resolve(LINK)
  if (hereAbs === linkAbs || linkAbs.startsWith(hereAbs + sep)) {
    bad(`插件目录与 node_modules 连接路径重合（${linkAbs}），拒绝创建自引用链接`)
    return false
  }

  // 已存在且是目录 → 直接在原位更新（junction / 复制形态都一样）
  // 符号链接优先；Windows 上普通用户没有权限，退到 junction；再不行复制。
  const attempts = IS_WIN ? ['junction', 'dir'] : ['dir']
  for (const type of attempts) {
    try {
      symlinkSync(HERE, LINK, type)
      ok(`已连接 node_modules（${type}）`)
      return true
    } catch (e) {
      warn(`${type} 失败：${e.code || e.message}`)
    }
  }

  try {
    cpSync(HERE, LINK, {
      recursive: true, force: true,
      filter: (src) => !src.endsWith('sessions.json'),
    })
    ok('已复制插件目录到 node_modules')
    return true
  } catch (e) {
    bad(`复制失败：${e.code || e.message}`)
    return false
  }
}

/* ── 改 profile 配置 ─────────────────────────────────────── */

function patchProfile() {
  let doc
  try { doc = JSON.parse(readFileSync(PROFILE_PKG, 'utf8')) } catch (e) {
    bad(`读不出 ${PROFILE_PKG}：${e.message}`)
    return false
  }

  const backup = `${PROFILE_PKG}.bak`
  if (!existsSync(backup)) {
    try { copyFileSync(PROFILE_PKG, backup); ok(`已备份到 ${backup}`) } catch { /* 无妨 */ }
  }

  const changes = []

  const deps = (doc.dependencies && typeof doc.dependencies === 'object') ? doc.dependencies : {}
  const want = toLinkSpec(HERE)
  if (deps[PKG] !== want) { deps[PKG] = want; doc.dependencies = deps; changes.push('dependencies') }

  const profile = (doc.dsh && typeof doc.dsh === 'object' && doc.dsh.profile && typeof doc.dsh.profile === 'object')
    ? doc.dsh.profile : null
  if (!profile) {
    bad('profile 里没有 dsh.profile 段，这个 profile 结构不支持插件 bundle')
    return false
  }
  const bundles = Array.isArray(profile.bundles) ? profile.bundles : []
  if (!bundles.includes(PKG)) {
    const anchor = bundles.indexOf('dsh-free-pi-official')
    if (anchor >= 0) bundles.splice(anchor + 1, 0, PKG) // 紧跟在 FreePi 后面，保证改的是它
    else bundles.push(PKG)
    profile.bundles = bundles
    changes.push('bundles')
  }

  if (changes.length === 0) { ok('配置已是最新，无需改动'); return true }

  try {
    writeFileSync(PROFILE_PKG, JSON.stringify(doc, null, 2) + '\n')
    ok(`已更新：${changes.join('、')}`)
    return true
  } catch (e) {
    bad(`写配置失败：${e.message}`)
    return false
  }
}

/* ── 卸载 ────────────────────────────────────────────────── */

function uninstall() {
  say('卸载')
  try {
    const doc = JSON.parse(readFileSync(PROFILE_PKG, 'utf8'))
    if (doc.dependencies) delete doc.dependencies[PKG]
    if (doc.dsh?.profile?.bundles) {
      doc.dsh.profile.bundles = doc.dsh.profile.bundles.filter((x) => x !== PKG)
    }
    writeFileSync(PROFILE_PKG, JSON.stringify(doc, null, 2) + '\n')
    ok('已从 profile 配置移除')
  } catch (e) { warn(`配置清理跳过：${e.message}`) }

  try { rmSync(LINK, { recursive: true, force: true }); ok('已移除 node_modules 连接') } catch { /* 无 */ }
  try { rmSync(join(HERE, 'sessions.json'), { force: true }); ok('已清除本地令牌') } catch { /* 无 */ }

  say('')
  say('守护进程和反代不会自动退出，重启引擎后不再加载本插件。')
  say('要立刻停掉：结束系统里的 guard.mjs / freepi-proxy.mjs 进程。')
}

/* ── 主流程 ─────────────────────────────────────────────── */

say('========================================')
say(' dsh-freepi-lan 安装器')
say('========================================')
say('')

if (!envReport()) {
  say('环境不满足，先解决上面的 [X] 再来。')
  process.exit(1)
}

if (MODE_CHECK) {
  say('检查完成（--check 没有改动任何文件）。')
  process.exit(0)
}

if (MODE_UNINSTALL) {
  uninstall()
  process.exit(0)
}

say('安装')
if (!linkOrCopy()) process.exit(1)
if (!patchProfile()) process.exit(1)

/* ── 拉起守护（不依赖引擎重启） ─────────────────────────── */

// 引擎的 bundle 集合在启动那一刻固定，不热加载：装的时候引擎往往已经在跑，
// 只写 profile 注册不重启就永远不会激活，guard 不会被插件 spawn，反代缺位，
// 横幅报「拒绝连接」。装完直接在这里拉 guard，两种场景都覆盖。
// guard 自带看门狗和配置守卫，重复拉起也是安全的（端口被占会自行退出）。
say('守护进程')
try {
  const { spawn } = await import('node:child_process')
  const child = spawn(process.execPath, [join(HERE, 'guard.mjs')], {
    detached: true,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'ignore'],
    env: { ...process.env, FREEPI_PLUGIN_DIR: HERE, FREEPI_PROXY_HOST: '0.0.0.0', FREEPI_PROXY_PORT: '8788' },
  })
  child.unref()
  ok(`已拉起 guard（pid=${child.pid}），8788 反代即刻生效`)
} catch (e) {
  warn(`guard 拉起失败：${e.message}（重启引擎后由插件自动托管）`)
}

say('')
say('========================================')
say(' 装好了')
say('========================================')
say('')
say('接下来：')
say('  1. 重启引擎让插件 host 半边接管（路由/配对改写）；')
say('     反代已在安装时拉起，不重启也即刻可用')
say('  2. 打开界面确认 FreePi 横幅正常显示')
// 局域网访问：dsh web 明确拒绝绑定 0.0.0.0，正确做法是装 @xiazhi88/dshgo。
// 手机端 dsh-go 已自带等价能力，不用重复装。
const ON_PHONE = PLATFORM === 'android' || /proot/i.test(process.env.PREFIX || '')
if (!ON_PHONE) {
  say('  3. 要让别的设备用局域网 IP 打开，装 @xiazhi88/dshgo：')
  say('     dsh plugin add @xiazhi88/dshgo')
  say('     装完在 设置 → 局域网访问 里就有地址和二维码')
  say('     （dsh web 固定只监听 127.0.0.1，--host 0.0.0.0 会直接被拒绝）')
} else {
  say('  3. 手机端 dsh-go 自带局域网转发，同网段设备直接连 3081 即可')
}
say('')
say(`日志：${join(dshHome(), 'logs')}`)
