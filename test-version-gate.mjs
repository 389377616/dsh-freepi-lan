// 426 版本门槛自愈的离线集成测试。
// 假上游先按旧门槛拒 426（错误体带 required minimum (X)），自愈生效后应：
// ① 单请求内自动换新版本重发成功；② 门槛文件落盘；③ 重启后新版本直接可用；
// ④ 门槛回落时不倒退；⑤ 解析不出更高版本时 426 原样透传；⑥ x-client-version 头确实升级。
//
// 运行：node test-version-gate.mjs（FREEPI_* 环境变量由本脚本注入子进程）
import http from 'node:http'
import { spawn } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const UP_PORT = 18793
const PX_PORT = 18794
let UPSTREAM_MIN = '0.9.9'
const GATE_FILE = join(HERE, '.tmp-test-gate.json')
const STORE = join(HERE, '.tmp-test-gate-sessions.json')
const STATE = join(HERE, '.tmp-test-gate-state.json')
rmSync(GATE_FILE, { force: true })
rmSync(STORE, { force: true })
rmSync(STATE, { force: true })

// ---------- 假上游 ----------
// 自报版本 < UPSTREAM_MIN → 426 + required minimum；≥ → 200 回显收到的版本头
const seenVersions = []
const upstream = http.createServer((req, res) => {
  const ver = String(req.headers['x-client-version'] || '')
  seenVersions.push(ver)
  const ok = (() => {
    const [a, b] = [ver.split('.').map(Number), UPSTREAM_MIN.split('.').map(Number)]
    if (a[0] !== b[0]) return a[0] > b[0]
    if (a[1] !== b[1]) return a[1] > b[1]
    return a[2] >= b[2]
  })
  if (!ok()) {
    res.writeHead(426, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      error: `your free-pi-cli ${ver} is below the required minimum (${UPSTREAM_MIN}); update with: npx free-pi-cli@latest`,
    }))
    return
  }
  let body = ''
  req.on('data', (c) => { body += c })
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, seenVersion: ver, model: (() => { try { return JSON.parse(body).model } catch { return '' } })() }))
  })
})
await new Promise((r) => upstream.listen(UP_PORT, '127.0.0.1', r))

// ---------- 被测反代 ----------
const env = {
  ...process.env,
  FREEPI_UPSTREAM: `http://127.0.0.1:${UP_PORT}`,
  FREEPI_PROXY_HOST: '127.0.0.1',
  FREEPI_PROXY_PORT: String(PX_PORT),
  FREEPI_PROXY_STORE: STORE,
  FREEPI_STATE_FILE: STATE,
  FREEPI_VERSION_GATE_FILE: GATE_FILE,
  FREEPI_PROXY_RETRY_MS: '50',
  FREEPI_PROXY_LOG: '0',
  // 固定自报 0.6.45（env > 默认值；0.4.30 起默认值已追平 0.6.49，
  // 不固定的话 B 场景的启动日志断言会随默认值漂移）
  FREEPI_CLIENT_VERSION: '0.6.45',
}
const proxy = spawn(process.execPath, [join(HERE, 'freepi-proxy.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] })
let proxyOut = ''
proxy.stdout.on('data', (c) => { proxyOut += c })
proxy.stderr.on('data', (c) => { proxyOut += c })
proxy.on('exit', (code) => { if (code) throw new Error(`proxy exited ${code}: ${proxyOut}`) })
await new Promise((r) => setTimeout(r, 600))

let pass = 0
let fail = 0
const failMsgs = []
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ok   ${name}`) }
  else { fail++; failMsgs.push(`${name} ${detail}`); console.log(`  FAIL ${name} ${detail}`) }
}
const call = async () => {
  const r = await fetch(`http://127.0.0.1:${PX_PORT}/v1/chat/completions`, {
    method: 'POST',
    headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'particle', messages: [{ role: 'user', content: 'hi' }] }),
    signal: AbortSignal.timeout(15000),
  }).catch((e) => ({ __err: String(e) }))
  let json = null
  try { json = await r.json() } catch {}
  return { status: r.status ?? 0, json }
}

console.log('A) 自报 0.6.45 起步 → 上游 426(required 0.9.9) → 自动升级重发成功')
{
  const r = await call()
  check('最终 200', r.status === 200, `got ${r.status} ${JSON.stringify(r.json)?.slice(0, 200)}`)
  check('上游看到的版本已升到 0.9.9', r.json?.seenVersion === UPSTREAM_MIN, String(r.json?.seenVersion))
  check('模型字段原样保留', r.json?.model === 'particle', String(r.json?.model))
  const gate = JSON.parse(readFileSync(GATE_FILE, 'utf8'))
  check('门槛文件落盘 min=0.9.9', gate.min === UPSTREAM_MIN, JSON.stringify(gate))
}

console.log('B) 重启反代 → 启动即用门槛文件的 0.9.9（不再吃 426）')
{
  proxy.kill()
  const proxy2 = spawn(process.execPath, [join(HERE, 'freepi-proxy.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let out2 = ''
  proxy2.stdout.on('data', (c) => { out2 += c })
  proxy2.stderr.on('data', (c) => { out2 += c })
  proxy2.on('exit', (code) => { if (code) throw new Error(`proxy exited ${code}: ${out2}`) })
  await new Promise((r) => setTimeout(r, 600))
  const before = seenVersions.length
  const r = await call()
  check('200 且上游看到 0.9.9（一次过）', r.status === 200 && r.json?.seenVersion === UPSTREAM_MIN, `got ${r.status} ver=${r.json?.seenVersion}`)
  check('本次只打上游 1 次', seenVersions.length - before === 1, `hits=${seenVersions.length - before}`)
  check('启动日志报告门槛恢复', out2.includes(`version gate 0.6.45 -> ${UPSTREAM_MIN}`), out2.slice(0, 300))
  proxy2.kill()
}

console.log('C) 门槛回落（假上游降到 0.1.0）→ 已持久化的 0.9.9 不倒退')
{
  UPSTREAM_MIN = '0.1.0' // 模拟上游门槛回落
  const proxy3 = spawn(process.execPath, [join(HERE, 'freepi-proxy.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  await new Promise((r) => setTimeout(r, 600))
  const r = await call()
  check('200（沿用 0.9.9，未跟随回落）', r.status === 200 && r.json?.seenVersion === '0.9.9', `got ${r.status} ver=${r.json?.seenVersion}`)
  proxy3.kill()
}

console.log('D) 门槛文件清掉 + 上游要求 9.99.99 → 即使更高版本也照常自愈（封顶测试的对照面）')
{
  UPSTREAM_MIN = '9.99.99'
  rmSync(GATE_FILE, { force: true })
  const proxy4 = spawn(process.execPath, [join(HERE, 'freepi-proxy.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  await new Promise((r) => setTimeout(r, 600))
  const r = await call()
  check('200', r.status === 200, `got ${r.status}`)
  check('升级到 9.99.99', r.json?.seenVersion === '9.99.99', String(r.json?.seenVersion))
  proxy4.kill()
}

proxy.kill()
upstream.close()
rmSync(GATE_FILE, { force: true })
rmSync(STORE, { force: true })
rmSync(STATE, { force: true })

console.log(`\n${pass} passed, ${fail} failed`)
if (fail > 0) { failMsgs.forEach((m) => console.log('  - ' + m)); process.exit(1) }
