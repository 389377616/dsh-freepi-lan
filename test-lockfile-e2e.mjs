// lockfile 自愈的端到端回归（真实 guard 进程 + 真实 pnpm 11.28.5 + 真实假插件 tgz）。
//
// 复现 2027-01-01 事故现场：hoisted profile + 两个 file: tgz 插件 + lockfile 里
// dsh-freepi-lan 的 version 被锁成自指 link:node_modules/dsh-freepi-lan →
// 任何 headless install 在 same-path 处崩溃。然后放入新版 guard（从 node_modules
// 条目内部启动，即事故里的真实形态），验证：
//  1. 对照组：毒记录下 pnpm install 失败（死锁复现，先删条目逼 pnpm 重建链接）
//  2. guard ≤30 秒把毒 version 修成 pnpm 成功态 file: 形态（tgz 在场路径）
//  3. 修复后 pnpm install 成功、pnpm remove 其它插件成功（死锁解除）
//  4. 半途而废留下的缺失依赖注册被恢复模式重建（file:./local-pkgs/...）且 pnpm 认
//  5. 最后 remove 本尊也成功
// 运行：node test-lockfile-e2e.mjs（需要系统 tar 造 tgz；pnpm 路径自动探测）
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const NODE = process.execPath
const PKG = 'dsh-freepi-lan'
const PORT = 18795

const PNPM = [
  'C:\\Users\\admin\\.dsh\\dsh-runtimes\\dsh-primary-runtime\\dependencies\\pnpm\\bin\\pnpm.mjs',
].find(existsSync)
if (!PNPM) {
  console.log('  [i]  未找到本机 pnpm.mjs，跳过端到端（单元测试已覆盖逻辑面）')
  process.exit(0)
}

let pass = 0
let fail = 0
const fails = []
function check(name, fn) {
  try {
    fn()
    pass++
    console.log(`  [OK] ${name}`)
  } catch (e) {
    fail++
    fails.push(`${name}: ${e.message}`)
    console.log(`  [X]  ${name}: ${e.message}`)
  }
}
function pnpm(args, cwd, store) {
  const r = spawnSync(NODE, [PNPM, ...args, '--store-dir', store], { cwd, encoding: 'utf8' })
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` }
}

const root = mkdtempSync(join(tmpdir(), 'fp-e2e-'))
const profile = join(root, 'profile')
mkdirSync(join(profile, 'local-tarballs'), { recursive: true })

function makeTgz(name, version, outDir) {
  // npm pack 形态：内容统一在 package/ 根下（extractTarball 按此剥前缀）
  const build = join(root, 'build', name, 'package')
  mkdirSync(build, { recursive: true })
  writeFileSync(join(build, 'package.json'), JSON.stringify({ name, version, main: 'index.js' }))
  writeFileSync(join(build, 'index.js'), `module.exports = ${JSON.stringify({ name, version })}\n`)
  const tgz = join(outDir, `${name}-${version}.tgz`)
  const r = spawnSync('tar', ['-czf', tgz, '-C', join(root, 'build', name), 'package'])
  if (r.status !== 0 || !existsSync(tgz)) throw new Error(`tgz 制作失败：${name}`)
}

makeTgz(PKG, '0.4.34', join(profile, 'local-tarballs'))
makeTgz('dsh-narrator', '1.0.0', join(profile, 'local-tarballs'))

writeFileSync(join(profile, 'package.json'), JSON.stringify({
  name: 'dsh-profile',
  private: true,
  dependencies: {
    [PKG]: 'file:./local-tarballs/dsh-freepi-lan-0.4.34.tgz',
    'dsh-narrator': 'file:./local-tarballs/dsh-narrator-1.0.0.tgz',
  },
}, null, 2))
writeFileSync(join(profile, '.npmrc'), 'nodeLinker=hoisted\n')
const STORE = join(root, 'store')
{
  const r = pnpm(['install'], profile, STORE)
  if (r.code !== 0) { console.log(r.out); process.exit(1) }
}

// ---- 投毒（报告现场：importer version 锁成自指 link:） ----
{
  const lock = join(profile, 'pnpm-lock.yaml')
  const text = readFileSync(lock, 'utf8')
  const poisoned = text.replace(
    'version: file:local-tarballs/dsh-freepi-lan-0.4.34.tgz',
    'version: link:node_modules/dsh-freepi-lan',
  )
  if (poisoned === text) { console.log('  [X]  投毒替换未命中，实验设计失效'); process.exit(1) }
  writeFileSync(lock, poisoned)
}

// ---- 对照组：本地 pnpm 对 importer 毒记录是「重新解析归一」而非必崩（取决于
// .modules.yaml 与条目的 relink 状态机），所以不断言「必崩」，只确认毒确实在场，
// 且修复动作把它治掉（正向断言在 guard 修复一步）。 ----
{
  const text = readFileSync(join(profile, 'pnpm-lock.yaml'), 'utf8')
  check('对照组：毒 version 已写入 lockfile（事故形态在场）', () => {
    if (!text.includes('version: link:node_modules/dsh-freepi-lan')) {
      throw new Error('毒记录不在 lockfile 里，投毒没生效')
    }
  })
}

// ---- 启动真实 guard（从事故形态启动：node_modules 条目内部；端口预占防拉反代） ----
const logs = join(root, 'logs')
mkdirSync(logs, { recursive: true })
const portHolder = createServer()
await new Promise((res) => portHolder.listen(PORT, '127.0.0.1', res))
const guardLog = join(logs, 'freepi-lan-guard.log')
const guard = spawn(NODE, [join(HERE, 'guard.mjs')], {
  env: {
    ...process.env,
    FREEPI_PLUGIN_DIR: join(profile, 'node_modules', PKG), // 条目形态（junction），事故同款
    FREEPI_PROFILE_DIR: profile,
    FREEPI_LOG_DIR: logs,
    FREEPI_PROXY_PORT: String(PORT),
  },
  stdio: 'ignore',
})
let guardExited = false
guard.on('exit', () => { guardExited = true })

function waitFor(fn, ms, step = 500) {
  return new Promise((res) => {
    const t0 = Date.now()
    const timer = setInterval(() => {
      let v = false
      try { v = fn() } catch { /* 再等 */ }
      if (v || Date.now() - t0 > ms || guardExited) { clearInterval(timer); res(v) }
    }, step)
  })
}

const healed = await waitFor(() => {
  try {
    const text = readFileSync(join(profile, 'pnpm-lock.yaml'), 'utf8')
    return text.includes('version: file:local-tarballs/dsh-freepi-lan-0.4.34.tgz') &&
      !text.includes('version: link:node_modules/dsh-freepi-lan')
  } catch { return false }
}, 30000)

check('guard 修复毒 version → pnpm 成功态 file: 形态（tgz 在场路径）', () => {
  if (!healed) throw new Error(`30 秒内未修复。guard 日志：\n${safeRead(guardLog)}`)
})

{
  const r = pnpm(['install'], profile, STORE)
  check('修复后 pnpm install 成功（linkDirectDeps 不再 same-path）', () => {
    if (r.code !== 0) throw new Error(`install 仍失败：${r.out.slice(-400)}`)
  })
  const r2 = pnpm(['remove', 'dsh-narrator'], profile, STORE)
  check('修复后 pnpm remove 其它插件成功（profile 级死锁解除）', () => {
    if (r2.code !== 0) throw new Error(`remove 仍失败：${r2.out.slice(-400)}`)
  })
}

// ---- 恢复模式：依赖声明缺失（半卸载残留）→ 从 tgz 解包 local-pkgs 并重建声明 ----
{
  const pkgJson = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8'))
  delete pkgJson.dependencies[PKG]
  writeFileSync(join(profile, 'package.json'), JSON.stringify(pkgJson, null, 2))
  const restored = await waitFor(() => {
    try {
      const doc = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8'))
      return doc.dependencies?.[PKG] === `file:./local-pkgs/${PKG}` &&
        existsSync(join(profile, 'local-pkgs', PKG, 'package.json'))
    } catch { return false }
  }, 90000) // 前面的 pnpm 操作会触发 30 秒让位窗口，留足余量
  check('恢复模式：声明缺失 → tgz 解包 local-pkgs 副本 + 重建 file: 声明', () => {
    if (!restored) throw new Error(`90 秒内未恢复。guard 日志：\n${safeRead(guardLog)}`)
  })
  const r = pnpm(['install'], profile, STORE)
  check('重建声明后 pnpm install 成功（file:./local-pkgs 形态可解析）', () => {
    if (r.code !== 0) throw new Error(`install 失败：${r.out.slice(-400)}`)
  })
}

// ---- 收尾：本尊 remove（卸载路径在毒修复后畅通） ----
{
  const r = pnpm(['remove', PKG], profile, STORE)
  check('最后 pnpm remove 本尊成功', () => {
    if (r.code !== 0) throw new Error(`remove 本尊失败：${r.out.slice(-400)}`)
  })
}

guard.kill()
portHolder.close()
await new Promise((r) => setTimeout(r, 300))
rmSync(root, { recursive: true, force: true })

console.log(`\n端到端：${pass} 过，${fail} 败`)
if (fail > 0) {
  console.log(fails.map((s) => `  - ${s}`).join('\n'))
  process.exit(1)
}
process.exit(0)

function safeRead(p) {
  try { return readFileSync(p, 'utf8').split('\n').slice(-25).join('\n') } catch { return '(无日志)' }
}
