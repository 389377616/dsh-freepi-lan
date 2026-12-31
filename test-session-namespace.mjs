// 会话命名空间按账号隔离的离线集成测试（v0.4.31；v0.4.33 增加错位条目纠偏与
// remember 换令牌不继承旧 handle 两个回归场景）。
// 起一个假上游记录收到的 x-session-id / authorization，再起多个被测反代
// （真实 freepi-proxy.mjs，各自独立的 sessions 存储指向不同账号），
// 断言：同一 x-session-id 在不同账号下到达上游时已被加上不同前缀。
//
// 运行：node test-session-namespace.mjs
import http from 'node:http'
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const UP_PORT = 18793
const PORTS = { alice: 18794, bob: 18795, plain: 18796, nohandle: 18797, weird: 18798, mixed: 18799, remguard: 18800 }

// ---------- 假上游：记录 /v1/ 请求的会话头与令牌 ----------
const seen = []
const upstream = http.createServer((req, res) => {
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    if (req.url.startsWith('/v1/')) {
      seen.push({ path: req.url, sid: req.headers['x-session-id'], auth: req.headers.authorization || '', reqBody: Buffer.concat(chunks).toString('utf8') })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, answer: 'pong' }))
      return
    }
    // 心跳 / claim / 状态轮询：一律 200 空对象，别让后台定时器刷错
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{}')
  })
})
await new Promise((r) => upstream.listen(UP_PORT, '127.0.0.1', r))

// ---------- 各账号的会话存储 ----------
const store = (name, token, handle) => {
  const file = join(HERE, `.tmp-test-sessions-${name}.json`)
  writeFileSync(file, JSON.stringify({ [`inst-${name}`]: { token, handle, at: 1 } }))
  return file
}
const storeAlice = store('alice', 'tokAaaaa', 'alice')
const storeBob = store('bob', 'tokBbbbb', 'bob')
const storePlain = store('plain', 'tokPlain', 'plain')
const storeNoHandle = store('nohandle', 'tok-XYZ_123.456', '')
const storeWeird = store('weird', 'tokWeird', 'Weird 名字<>:!')
// v0.4.33 错位条目：令牌是 bob 的，handle 却是旧的 alice（切号瞬间中间态）
const storeMixed = store('mixed', 'tokBbbbb', 'alice')
// v0.4.33 remember 守卫：初始令牌 tokOld11111 + handle oldie，随后换新令牌
const storeRemguard = store('remguard', 'tokOld11111', 'oldie')
// 错位条目反代专用的用户池：tokBbbbb → bob（池条目 handle 与令牌必然同账号）
const usersMixed = join(HERE, '.tmp-test-users-mixed.json')
writeFileSync(usersMixed, JSON.stringify({ threshold: 10, users: { bob: { installId: 'inst-mixed', token: 'tokBbbbb', handle: 'bob', at: 1 } } }))
// remember 守卫反代专用空池（保证 tokNew22222 查不到池条目，走令牌兜底）
const usersRemguard = join(HERE, '.tmp-test-users-remguard.json')
writeFileSync(usersRemguard, JSON.stringify({ threshold: 10, users: {} }))

// ---------- 被测反代 ----------
const baseEnv = {
  ...process.env,
  FREEPI_UPSTREAM: `http://127.0.0.1:${UP_PORT}`,
  FREEPI_PROXY_HOST: '127.0.0.1',
  FREEPI_STATE_FILE: join(HERE, '.tmp-test-state-ns.json'),
  FREEPI_VERSION_GATE_FILE: join(HERE, '.tmp-test-gate-ns.json'),
  FREEPI_USERS_STORE: join(HERE, '.tmp-test-users-ns.json'),
  FREEPI_LOG_DIR: HERE,
  FREEPI_FAILOVER_MS: '50',
  FREEPI_PROXY_RETRY_MS: '50',
  FREEPI_PROXY_LOG: '0',
  FREEPI_NOTICE_HEAL: '0',
  FREEPI_SHADOW_BEAT: '0',
}
const startProxy = (name, port, storeFile, extra = {}) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [join(HERE, 'freepi-proxy.mjs')], {
    env: { ...baseEnv, FREEPI_PROXY_PORT: String(port), FREEPI_PROXY_STORE: storeFile, ...extra },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let out = ''
  child.stdout.on('data', (c) => { out += c })
  child.stderr.on('data', (c) => { out += c })
  child.on('exit', (code) => reject(new Error(`proxy ${name} exited ${code}: ${out}`)))
  setTimeout(() => resolve(child), 600)
})
const proxies = []
proxies.push(await startProxy('alice', PORTS.alice, storeAlice))
proxies.push(await startProxy('bob', PORTS.bob, storeBob))
proxies.push(await startProxy('plain', PORTS.plain, storePlain))
proxies.push(await startProxy('nohandle', PORTS.nohandle, storeNoHandle))
proxies.push(await startProxy('weird', PORTS.weird, storeWeird, { FREEPI_SESSION_PER_ACCOUNT: '0' }))
proxies.push(await startProxy('mixed', PORTS.mixed, storeMixed, { FREEPI_USERS_STORE: usersMixed }))
proxies.push(await startProxy('remguard', PORTS.remguard, storeRemguard, { FREEPI_USERS_STORE: usersRemguard }))

// ---------- 测试工具 ----------
let pass = 0
let fail = 0
const failMsgs = []
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ok   ${name}`) }
  else { fail++; failMsgs.push(`${name}${detail ? ` — ${detail}` : ''}`); console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`) }
}
const call = (port, { sid, path = '/v1/chat/completions', body } = {}) => new Promise((resolve, reject) => {
  const req = http.request(
    { host: '127.0.0.1', port, path, method: 'POST',
      headers: { 'content-type': 'application/json', ...(sid ? { 'x-session-id': sid } : {}) } },
    (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }))
    },
  )
  req.on('error', reject)
  req.end(body ?? JSON.stringify({ model: 'particle', messages: [{ role: 'user', content: 'hi' }] }))
})
const shift = () => seen.shift()

// ---------- 场景 ----------
// A：alice 一次请求 → 上游收到 alice:sess-1 与她的令牌
await call(PORTS.alice, { sid: 'sess-1' })
let r = shift()
check('A1 alice 前缀', r?.sid === 'alice:sess-1', `sid=${r?.sid}`)
check('A2 alice 令牌换发', r?.auth === 'Bearer tokAaaaa', `auth=${r?.auth}`)

// B：alice 第二次请求同一 id → 前缀稳定
await call(PORTS.alice, { sid: 'sess-1' })
r = shift()
check('B 同账号前缀稳定', r?.sid === 'alice:sess-1', `sid=${r?.sid}`)

// C：bob 用同一个客户端 id → 各自命名空间，互不串线
await call(PORTS.bob, { sid: 'sess-1' })
r = shift()
check('C1 bob 前缀不同', r?.sid === 'bob:sess-1', `sid=${r?.sid}`)
check('C2 bob 令牌换发', r?.auth === 'Bearer tokBbbbb', `auth=${r?.auth}`)

// D：FREEPI_SESSION_PER_ACCOUNT=0 → 原样透传（旧行为对照）
await call(PORTS.weird, { sid: 'sess-1' })
r = shift()
check('D 开关关闭透传原文', r?.sid === 'sess-1', `sid=${r?.sid}`)

// E：客户端没带 x-session-id → 不伪造
await call(PORTS.alice, {})
r = shift()
check('E 无头不伪造', r?.sid === undefined, `sid=${r?.sid}`)

// F：旧会话没记 handle → 令牌前缀兜底
await call(PORTS.nohandle, { sid: 'sess-1' })
r = shift()
check('F 无 handle 令牌兜底', r?.sid === 'tok-XYZ_123.:sess-1', `sid=${r?.sid}`)

// G：handle 带特殊字符 → 清洗成安全前缀（关闭开关的反代不参与本条）
await call(PORTS.plain, { sid: 'sess-1' })
r = shift()
check('G1 正常 handle', r?.sid === 'plain:sess-1', `sid=${r?.sid}`)
await call(PORTS.plain, { sid: 'sess-2', path: '/v1/models' })
r = shift()
check('G2 非 chat 的 /v1/ 路径同样隔离', r?.sid === 'plain:sess-2' && r?.path === '/v1/models', `sid=${r?.sid} path=${r?.path}`)

// H：非 /v1/ 路径不受影响（心跳携带自己的 x-session-id 原样透传）
const h = await new Promise((resolve, reject) => {
  const req = http.request(
    { host: '127.0.0.1', port: PORTS.alice, path: '/dsh/frame/beat', method: 'POST',
      headers: { 'content-type': 'application/json', 'x-session-id': 'page-uuid', authorization: 'Bearer tokAaaaa' } },
    (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)) },
  )
  req.on('error', reject)
  req.end(JSON.stringify({ install_id: 'inst-alice' }))
})
check('H 非 /v1/ 不改写', h === 200, `status=${h}`)

// I：v0.4.33 错位条目纠偏——会话条目 { token: bob的, handle: alice }，池里
// tokBbbbb → bob。前缀必须按令牌反查池条目用 bob，而不是错位的 alice。
await call(PORTS.mixed, { sid: 'sess-1' })
r = shift()
check('I1 错位条目前缀按池纠偏', r?.sid === 'bob:sess-1', `sid=${r?.sid}`)
check('I2 错位条目令牌换发', r?.auth === 'Bearer tokBbbbb', `auth=${r?.auth}`)

// J：v0.4.33 remember 守卫——换令牌的 beat 不带 handle 时不得继承旧 handle。
// 先用新令牌打一拍（体里无 handle），再发 /v1/：前缀必须是新令牌兜底，
// 而不是旧条目的 oldie。
const j = await new Promise((resolve, reject) => {
  const req = http.request(
    { host: '127.0.0.1', port: PORTS.remguard, path: '/dsh/frame/beat', method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer tokNew22222' } },
    (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)) },
  )
  req.on('error', reject)
  req.end(JSON.stringify({ install_id: 'inst-remguard' }))
})
check('J1 换令牌 beat 受理', j === 200, `status=${j}`)
await call(PORTS.remguard, { sid: 'sess-9' })
r = shift()
check('J2 换令牌不继承旧 handle', r?.sid === 'tokNew22222:sess-9', `sid=${r?.sid}`)
check('J3 换令牌后鉴权为新令牌', r?.auth === 'Bearer tokNew22222', `auth=${r?.auth}`)

// K：v0.4.34 system prompt 账号命名空间——上游的「对话归属」绑定键是 system prompt
// 内容而不是 x-session-id：反代必须给 system prompt 追加账号标记，且不同账号
// 的标记互不相同（切号后上游才会视为新对话）。
const withSystem = (sys) => JSON.stringify({ model: 'particle', messages: [{ role: 'system', content: sys }, { role: 'user', content: 'hi' }] })
const sysText = (reqBody) => {
  try {
    const j = JSON.parse(reqBody)
    const s = j.messages.find((m) => m.role === 'system')
    const c = s?.content
    return Array.isArray(c) ? c.map((x) => x?.text ?? '').join('') : String(c ?? '')
  } catch { return '' }
}
await call(PORTS.alice, { sid: 'sess-k', body: withSystem('SYS-ORIGINAL') })
r = shift()
check('K1 alice system prompt 带账号标记', sysText(r?.reqBody).includes('[freepi-lan-namespace: alice]') && sysText(r?.reqBody).includes('SYS-ORIGINAL'), `sys=${sysText(r?.reqBody).slice(-60)}`)
await call(PORTS.bob, { sid: 'sess-k', body: withSystem('SYS-ORIGINAL') })
r = shift()
check('K2 bob 的标记与 alice 不同', sysText(r?.reqBody).includes('[freepi-lan-namespace: bob]') && !sysText(r?.reqBody).includes('alice'), `sys=${sysText(r?.reqBody).slice(-60)}`)
await call(PORTS.alice, { sid: 'sess-k', body: withSystem('SYS-ORIGINAL') })
r = shift()
check('K3 同账号标记稳定', sysText(r?.reqBody).match(/\[freepi-lan-namespace: [^\]]+\]/g)?.join(',') === '[freepi-lan-namespace: alice]', `sys=${sysText(r?.reqBody).slice(-60)}`)
await call(PORTS.alice, { sid: 'sess-k' })
r = shift()
{
  let j = null
  try { j = JSON.parse(r?.reqBody) } catch {}
  const first = j?.messages?.[0]
  check('K4 无 system 消息时补一条带标记的 system', first?.role === 'system' && String(first?.content).includes('[freepi-lan-namespace: alice]'), `first=${JSON.stringify(first)?.slice(0, 80)}`)
}
await call(PORTS.weird, { sid: 'sess-k', body: withSystem('SYS-ORIGINAL') })
r = shift()
check('K5 开关关闭时不加标记', !sysText(r?.reqBody).includes('freepi-lan-namespace'), `sys=${sysText(r?.reqBody).slice(-60)}`)

// ---------- 收尾 ----------
for (const p of proxies) p.kill()
upstream.close()
console.log(`\n${pass} passed, ${fail} failed`)
if (fail > 0) { console.error(failMsgs.join('\n')); process.exit(1) }
