// 409 满载链式故障转移的离线集成测试。
// 起一个假上游 + 被测反代（真实 freepi-proxy.mjs，仅上游地址/端口/存储指向假件），
// 逐场景打 /v1/chat/completions，断言尝试序列与最终响应。
//
// 运行：node test-failover.mjs（FREEPI_* 环境变量由本脚本注入子进程）
import http from 'node:http'
import { spawn } from 'node:child_process'
import { rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const UP_PORT = 18790
const PX_PORT = 18791
const PX2_PORT = 18792 // FAILOVER=0 对照组
const STORE = join(HERE, '.tmp-test-sessions.json')
const STATE = join(HERE, '.tmp-test-state.json')
rmSync(STORE, { force: true })
rmSync(STATE, { force: true })

// ---------- 假上游 ----------
const seen = [] // { model, count } 按到达顺序外的时间聚合，供断言差值
const bump = (model) => {
  const prev = seen.find((s) => s.model === model)
  if (prev) prev.count++
  else seen.push({ model, count: 1 })
  return prev ? prev.count : 1
}
const busyBody = (suggested) => ({
  code: 'model_at_capacity',
  reason: 'route_unavailable',
  suggested_model: suggested,
  message: 'This model is busy right now. Try again in a few minutes, or switch models with /model.',
  error: { code: 'model_at_capacity', type: 'free_pi_error' },
})

const upstream = http.createServer((req, res) => {
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    let model = ''
    try { model = String(JSON.parse(Buffer.concat(chunks).toString('utf8')).model || '') } catch {}
    const n = bump(model)
    // 场景矩阵：
    // particle            → 永远 409 busy（建议切 deepseek-v4.1-flash）
    // deepseek-v4.1-flash → 第 1 次 409（建议 glm-5.3-flash），之后 200
    // glm-5.3-flash       → 永远 200（验证首试成功不触发任何重试）
    // alwaysbusy          → 永远 409 busy（建议自己 → 链耗尽 → 透传）
    // other409            → 409 但 code=conflict（非满载，必须立即透传）
    // boom502             → 第 1 次 502，之后 200（旧重试逻辑回归）
    if (model === 'particle') {
      res.writeHead(409, { 'content-type': 'application/json' })
      res.end(JSON.stringify(busyBody('deepseek-v4.1-flash')))
      return
    }
    if (model === 'deepseek-v4.1-flash') {
      if (n === 1) {
        res.writeHead(409, { 'content-type': 'application/json' })
        res.end(JSON.stringify(busyBody('glm-5.3-flash')))
      } else {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true, model, answer: 'pong' }))
      }
      return
    }
    if (model === 'alwaysbusy') {
      res.writeHead(409, { 'content-type': 'application/json' })
      res.end(JSON.stringify(busyBody('alwaysbusy')))
      return
    }
    if (model === 'other409') {
      res.writeHead(409, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ code: 'conflict', message: 'unrelated conflict' }))
      return
    }
    if (model === 'boom502') {
      if (n === 1) {
        res.writeHead(502, { 'content-type': 'text/plain' })
        res.end('bad gateway')
      } else {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true, model }))
      }
      return
    }
    // glm-5.3-flash：直接 200；未知 / 缺 model 字段：409 busy（供 G 场景验证
    // 「非 JSON / 无 model 的请求不参与转移、409 立即透传」）
    if (model === 'glm-5.3-flash') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, model, answer: 'pong' }))
      return
    }
    res.writeHead(409, { 'content-type': 'application/json' })
    res.end(JSON.stringify(busyBody('glm-5.3-flash')))
  })
})
await new Promise((r) => upstream.listen(UP_PORT, '127.0.0.1', r))

// ---------- 被测反代 ----------
const baseEnv = {
  ...process.env,
  FREEPI_UPSTREAM: `http://127.0.0.1:${UP_PORT}`,
  FREEPI_PROXY_HOST: '127.0.0.1',
  FREEPI_PROXY_STORE: STORE,
  FREEPI_STATE_FILE: STATE,
  FREEPI_FAILOVER_MS: '50',
  FREEPI_PROXY_RETRY_MS: '50',
  FREEPI_PROXY_LOG: '0',
}
const proxyEnv = (extra) => ({ ...baseEnv, ...extra })
const startProxy = (port, extra) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [join(HERE, 'freepi-proxy.mjs')], {
    env: proxyEnv({ FREEPI_PROXY_PORT: String(port), ...extra }),
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let out = ''
  child.stdout.on('data', (c) => { out += c })
  child.stderr.on('data', (c) => { out += c })
  child.on('exit', (code) => reject(new Error(`proxy exited ${code}: ${out}`)))
  setTimeout(() => resolve(child), 600)
})
const proxy1 = await startProxy(PX_PORT, {})
const proxy2 = await startProxy(PX2_PORT, { FREEPI_FAILOVER: '0' })

// ---------- 测试工具 ----------
let pass = 0
let fail = 0
const failMsgs = []
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ok   ${name}`) }
  else { fail++; failMsgs.push(`${name} ${detail}`); console.log(`  FAIL ${name} ${detail}`) }
}
const call = async (port, body) => {
  const started = Date.now()
  const r = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: 'POST',
    headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  }).catch((e) => ({ __err: String(e) }))
  const elapsed = Date.now() - started
  let json = null
  try { json = await r.json() } catch {}
  return { status: r.status ?? 0, headers: r.headers, json, elapsed }
}
const countOf = (model) => seen.find((s) => s.model === model)?.count ?? 0
const delta = (model) => {
  const before = countOf(model)
  return (fn) => fn().then((out) => ({ out, hits: countOf(model) - before }))
}

console.log('B) particle 永忙 → 同模型重试 + 连续两跳转移（deepseek→glm，逐跳听从 suggested_model）')
{
  const beforeP = countOf('particle')
  const beforeD = countOf('deepseek-v4.1-flash')
  const beforeG = countOf('glm-5.3-flash')
  const r = await call(PX_PORT, { model: 'particle', messages: [{ role: 'user', content: 'hi' }] })
  const hp = countOf('particle') - beforeP
  const hd = countOf('deepseek-v4.1-flash') - beforeD
  const hg = countOf('glm-5.3-flash') - beforeG
  check('最终 200', r.status === 200, `got ${r.status}`)
  check('实际作答模型=glm-5.3-flash（第二跳建议模型）', r.json?.model === 'glm-5.3-flash', JSON.stringify(r.json))
  check('转移响应头=glm-5.3-flash', r.headers?.get('x-freepi-failover') === 'glm-5.3-flash', String(r.headers?.get('x-freepi-failover')))
  check('particle 恰好 2 次（原模型重试 1 次）', hp === 2, `hits=${hp}`)
  check('deepseek 恰好 1 次（409 后按建议再跳）', hd === 1, `hits=${hd}`)
  check('glm 恰好 1 次（成功收尾）', hg === 1, `hits=${hg}`)
}

console.log('C) glm 首试即成功 → 不触发任何重试')
{
  const run = delta('glm-5.3-flash')
  const { out: r, hits } = await run(() => call(PX_PORT, { model: 'glm-5.3-flash', messages: [{ role: 'user', content: 'hi' }] }))
  check('200', r.status === 200, `got ${r.status}`)
  check('上游恰好 1 次', hits === 1, `hits=${hits}`)
  check('无转移头', !r.headers?.get('x-freepi-failover'))
}

console.log('D) 非满载 409（code=conflict）→ 立即透传，不重试')
{
  const run = delta('other409')
  const { out: r, hits } = await run(() => call(PX_PORT, { model: 'other409', messages: [{ role: 'user', content: 'hi' }] }))
  check('409 透传', r.status === 409, `got ${r.status}`)
  check('body 原样', r.json?.code === 'conflict', JSON.stringify(r.json))
  check('上游恰好 1 次', hits === 1, `hits=${hits}`)
}

console.log('E) 全链满载 → 重试 FAILOVER_MAX 次后把 409 透传')
{
  const run = delta('alwaysbusy')
  const { out: r, hits } = await run(() => call(PX_PORT, { model: 'alwaysbusy', messages: [{ role: 'user', content: 'hi' }] }))
  check('最终 409', r.status === 409, `got ${r.status}`)
  check('busy 文案透传', r.json?.code === 'model_at_capacity', JSON.stringify(r.json)?.slice(0, 120))
  check('上游 4 次（1+FAILOVER_MAX=3）', hits === 4, `hits=${hits}`)
  check('重试间隔生效（≥150ms）', r.elapsed >= 150, `${r.elapsed}ms`)
}

console.log('F) 502 网关抖动重试回归（旧逻辑不受影响）')
{
  const run = delta('boom502')
  const { out: r, hits } = await run(() => call(PX_PORT, { model: 'boom502', messages: [{ role: 'user', content: 'hi' }] }))
  check('200（502 后重试成功）', r.status === 200, `got ${r.status}`)
  check('上游恰好 2 次', hits === 2, `hits=${hits}`)
}

console.log('G) 非 JSON body 的 /v1/ 请求 → 不参与转移，409 立即透传')
{
  const before = countOf('')
  const r = await call(PX_PORT, 'plain text not json')
  const hits = countOf('') - before
  check('409 透传', r.status === 409, `got ${r.status}`)
  check('busy body 原样透传', r.json?.code === 'model_at_capacity', JSON.stringify(r.json)?.slice(0, 120))
  check('上游恰好 1 次', hits === 1, `hits=${hits}`)
}

console.log('H) FREEPI_FAILOVER=0 → 行为与 0.4.25 一致（409 一次即透传）')
{
  const before = countOf('particle')
  const r = await call(PX2_PORT, { model: 'particle', messages: [{ role: 'user', content: 'hi' }] })
  const hits = countOf('particle') - before
  check('409 直接透传', r.status === 409, `got ${r.status}`)
  check('上游恰好 1 次', hits === 1, `hits=${hits}`)
}

proxy1.kill()
proxy2.kill()
upstream.close()
rmSync(STORE, { force: true })
rmSync(STATE, { force: true })

console.log(`\n${pass} passed, ${fail} failed`)
if (fail > 0) { failMsgs.forEach((m) => console.log('  - ' + m)); process.exit(1) }
