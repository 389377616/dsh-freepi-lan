// v0.4.30「200 内嵌公告」自愈的离线集成测试。
// 上游把版本风控从 426 降级成「200 + 模型输出里塞 out-of-date 公告」（2026-12-31 实测）。
// 本测试验证：① 公告命中的 200 照常放行（流式不可撤回）；② 代理后台查 npm 最新版 →
// 持久化 gate → 之后的请求换新版本头、上游不再插公告；③ npm latest ≤ 当前版本时不倒退；
// ④ FREEPI_NOTICE_HEAL=0 关闭；⑤ 非满载 409 透传分支不崩进程（scan TDZ 回归测试）。
//
// 运行：node test-notice-heal.mjs
import http from 'node:http'
import { spawn } from 'node:child_process'
import { readFileSync, rmSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const UP_PORT = 18795
const NPM_PORT = 18796
const PX_PORT = 18797
const NOTICE_MIN = '0.7.2'
const GATE1 = join(HERE, '.tmp-notice-gate1.json')
const GATE2 = join(HERE, '.tmp-notice-gate2.json')
const GATE3 = join(HERE, '.tmp-notice-gate3.json')
for (const f of [GATE1, GATE2, GATE3]) rmSync(f, { force: true })
const STORE = join(HERE, '.tmp-notice-sessions.json')
const STATE = join(HERE, '.tmp-notice-state.json')
rmSync(STORE, { force: true })
rmSync(STATE, { force: true })

const semLt = (a, b) => {
  const [x, y] = [a.split('.').map(Number), b.split('.').map(Number)]
  return x[0] < y[0] || (x[0] === y[0] && (x[1] < y[1] || (x[1] === y[1] && x[2] < y[2])))
}

// ---------- 假 npm registry ----------
let npmLatest = NOTICE_MIN
let npmHits = 0
const npmSrv = http.createServer((req, res) => {
  npmHits++
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ 'dist-tags': { latest: npmLatest } }))
})
await new Promise((r) => npmSrv.listen(NPM_PORT, '127.0.0.1', r))

// ---------- 假上游 ----------
// 版本 < NOTICE_MIN → 200 但正文里塞公告；≥ → 干净 200 回显版本。
// model=conflict-model → 409 非满载（code=conflict），测透传分支。
const seenVersions = []
const upstream = http.createServer((req, res) => {
  const ver = String(req.headers['x-client-version'] || '')
  seenVersions.push(ver)
  let body = ''
  req.on('data', (c) => { body += c })
  req.on('end', () => {
    let model = ''
    try { model = JSON.parse(body).model } catch { /* ignore */ }
    if (model === 'conflict-model') {
      res.writeHead(409, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ code: 'conflict', message: 'duplicate request' }))
      return
    }
    const polluted = semLt(ver, NOTICE_MIN)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      ok: true,
      seenVersion: ver,
      choices: [{
        message: {
          role: 'assistant',
          content: polluted
            ? 'Hi! Note from Freepi: your free-pi-cli is out of date. Requests stay paused until ads load in the official Freepi CLI. Update with npx free-pi-cli@latest.'
            : 'clean reply',
        },
      }],
    }))
  })
})
await new Promise((r) => upstream.listen(UP_PORT, '127.0.0.1', r))

// ---------- 工具 ----------
const spawnProxy = (gateFile, extra = {}) => {
  const env = {
    ...process.env,
    FREEPI_UPSTREAM: `http://127.0.0.1:${UP_PORT}`,
    FREEPI_PROXY_HOST: '127.0.0.1',
    FREEPI_PROXY_PORT: String(PX_PORT),
    FREEPI_PROXY_STORE: STORE,
    FREEPI_STATE_FILE: STATE,
    FREEPI_VERSION_GATE_FILE: gateFile,
    FREEPI_NPM_LATEST_URL: `http://127.0.0.1:${NPM_PORT}/free-pi-cli/latest`,
    FREEPI_CLIENT_VERSION: '0.6.45', // 模拟 0.4.29 及之前的默认值
    FREEPI_PROXY_RETRY_MS: '50',
    FREEPI_PROXY_LOG: '0',
    ...extra,
  }
  const p = spawn(process.execPath, [join(HERE, 'freepi-proxy.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  p.stdout.on('data', (c) => { out += c })
  p.stderr.on('data', (c) => { out += c })
  p.on('exit', (code) => { if (code) throw new Error(`proxy exited ${code}: ${out}`) })
  return p
}
const call = (model = 'particle') =>
  fetch(`http://127.0.0.1:${PX_PORT}/v1/chat/completions`, {
    method: 'POST',
    headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }] }),
    signal: AbortSignal.timeout(15000),
  }).then(async (r) => ({ status: r.status, text: await r.text() }))
    .catch((e) => ({ status: 0, text: String(e) }))
const waitGate = async (file, min, ms = 6000) => {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    try { if (JSON.parse(readFileSync(file, 'utf8')).min === min) return true } catch { /* 未落盘 */ }
    await new Promise((r) => setTimeout(r, 150))
  }
  return false
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let pass = 0
let fail = 0
const failMsgs = []
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ok   ${name}`) }
  else { fail++; failMsgs.push(`${name} ${detail}`); console.log(`  FAIL ${name} ${detail}`) }
}

console.log('A) 公告 200 照常放行 → 后台查 npm → gate 落盘 → 下一请求干净且换新版本头')
{
  const p = spawnProxy(GATE1)
  await sleep(600)
  const r1 = await call()
  check('被污染的 200 原样放行（流式不可撤回）', r1.status === 200 && r1.text.includes('out of date'), `status=${r1.status} head=${r1.text.slice(0, 120)}`)
  check('gate 落盘 min=0.7.2', await waitGate(GATE1, NOTICE_MIN), 'gate 文件未在 6s 内落盘')
  const r2 = await call()
  let j2 = {}
  try { j2 = JSON.parse(r2.text) } catch { /* ignore */ }
  check('第二请求干净 200', r2.status === 200 && !r2.text.includes('out of date'), `status=${r2.status} head=${r2.text.slice(0, 120)}`)
  check('上游看到的版本已升到 0.7.2', j2.seenVersion === NOTICE_MIN, String(j2.seenVersion))
  p.kill()
}

console.log('B) 重启恢复 + npm latest 回落不倒退')
{
  npmLatest = '0.1.0' // npm 上的「最新版」比已持久化门槛还旧
  const p = spawnProxy(GATE1)
  await sleep(600)
  const before = seenVersions.length
  const r = await call()
  let j = {}
  try { j = JSON.parse(r.text) } catch { /* ignore */ }
  check('200 且沿用 0.7.2（一次过）', r.status === 200 && j.seenVersion === NOTICE_MIN, `status=${r.status} ver=${j.seenVersion}`)
  check('本次只打上游 1 次（无公告无重试）', seenVersions.length - before === 1, `hits=${seenVersions.length - before}`)
  p.kill()
}

console.log('C) npm latest ≤ 当前版本 → 查证后不瞎升（gate 不落盘）')
{
  rmSync(GATE2, { force: true })
  // npmLatest 仍为 0.1.0（低于自报 0.6.45）
  const p = spawnProxy(GATE2)
  await sleep(600)
  const r = await call()
  check('被污染 200 照常放行', r.status === 200 && r.text.includes('out of date'), `status=${r.status}`)
  await sleep(2500)
  check('gate 文件未落盘（0.1.0 不高于 0.6.45）', !existsSync(GATE2), '不应写 gate')
  p.kill()
}

console.log('D) FREEPI_NOTICE_HEAL=0 → 扫描器关闭')
{
  npmLatest = NOTICE_MIN
  rmSync(GATE3, { force: true })
  const p = spawnProxy(GATE3, { FREEPI_NOTICE_HEAL: '0' })
  await sleep(600)
  const r = await call()
  check('被污染 200 照常放行', r.status === 200 && r.text.includes('out of date'), `status=${r.status}`)
  await sleep(2000)
  check('gate 文件未落盘（自愈已关）', !existsSync(GATE3), '不应写 gate')
  p.kill()
}

console.log('E) 非满载 409 透传（scan TDZ 回归：此分支曾会崩进程）')
{
  const p = spawnProxy(GATE2) // gate2 可能不存在，无所谓；该场景不发公告
  await sleep(600)
  const r = await call('conflict-model')
  check('409 原样透传', r.status === 409 && r.text.includes('conflict'), `status=${r.status} head=${r.text.slice(0, 120)}`)
  await sleep(500)
  p.kill()
}

npmSrv.close()
upstream.close()
for (const f of [GATE1, GATE2, GATE3]) rmSync(f, { force: true })
rmSync(STORE, { force: true })
rmSync(STATE, { force: true })

console.log(`\n${pass} passed, ${fail} failed`)
if (fail > 0) { failMsgs.forEach((m) => console.log('  - ' + m)); process.exit(1) }
