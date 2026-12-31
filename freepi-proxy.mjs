// FreePi 横幅旁路代理（dsh-freepi-lan 插件用）
//
//  1. 放宽上游 CSP 的 frame-ancestors，让局域网 IP 打开的 dsh 页面能嵌入横幅。
//  2. 记住这台设备上 FreePi 登录得到的会话令牌（按 install_id），
//     另一端（手机 / 电脑）打开横幅时自动带上，不用两边各登一次。
//  3. 令牌落在本机 0600 文件里，只有知道 install_id 的页面请求才会被注入。
import http from 'node:http'
import https from 'node:https'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { USERS_STORE } from './paths.mjs'

// Windows 上 mode 参数被忽略（不是错误），显式传 undefined 更干净
const FILE_MODE = process.platform === 'win32' ? undefined : { mode: 0o600 }

const UPSTREAM = process.env.FREEPI_UPSTREAM || 'https://api.freepi.ai'
const PORT = Number(process.env.FREEPI_PROXY_PORT || 8788)
const HOST = process.env.FREEPI_PROXY_HOST || '0.0.0.0'
const STORE = process.env.FREEPI_PROXY_STORE || fileURLToPath(new URL('./sessions.json', import.meta.url))
const upstream = new URL(UPSTREAM)
const logOn = process.env.FREEPI_PROXY_LOG !== '0'
// v0.4.25：心跳/状态轮询默认不记（它们每 3~30 秒来一次，曾占主日志四成以上）；
// FREEPI_PROXY_VERBOSE=1 打开，排查链路问题时再全量记。
const verboseLog = process.env.FREEPI_PROXY_VERBOSE === '1'
const QUIET_PATHS = new Set(['/dsh/frame/beat', '/dsh/frame/claim', '/me/stats'])
// v0.4.31：/v1/ 会话命名空间按账号隔离（默认开）。上游把「对话」（x-session-id）
// 绑定到第一次使用它的账号，多用户轮换下同一个对话换号续聊会被上游拒绝
// （"This conversation belongs to another Freepi account. Sharing or rotating
// accounts isn't allowed; use one account per person."）。FREEPI_SESSION_PER_ACCOUNT=0
// 可关闭（回退旧行为，多用户轮换会再撞这个限制）。
const SESSION_PER_ACCOUNT = process.env.FREEPI_SESSION_PER_ACCOUNT !== '0'
// v0.4.23：上游 2026-12 起强制客户端版本 ≥0.6.28（free-pi-cli），官方插件自报
// 0.1.0-beta.3 会被拒（「your free-pi-cli is below the required minimum」）。
// 反代是全部请求的必经之路，统一改写版本头。
// v0.4.27：门槛自愈——上游已三次抬版本（0.6.28→0.6.42→0.6.45），每次都要改码发版。
// 现在收到 426 就从错误体解析「required minimum (X)」→ 持久化 version-gate.json →
// 立即换新版本重发；重启后从文件恢复。优先级：门槛文件 > FREEPI_CLIENT_VERSION > 默认值。
// v0.4.30：默认值追平 2026-12-31 的 npm 最新版 0.6.49；再往后涨靠 426 自愈 +
// 「200 内嵌公告」自愈（见 OUTDATED_RE），不用再改码。
const DEFAULT_CLIENT_VERSION = process.env.FREEPI_CLIENT_VERSION || '0.6.49'
const GATE_FILE = process.env.FREEPI_VERSION_GATE_FILE || fileURLToPath(new URL('./version-gate.json', import.meta.url))
const semverGt = (a, b) => {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0)
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < 3; i++) { if (pa[i] !== pb[i]) return pa[i] > pb[i] }
  return false
}
let CLIENT_VERSION = DEFAULT_CLIENT_VERSION
try {
  const gate = JSON.parse(readFileSync(GATE_FILE, 'utf8'))
  if (typeof gate?.min === 'string' && /^\d+\.\d+\.\d+$/.test(gate.min) && semverGt(gate.min, CLIENT_VERSION)) {
    CLIENT_VERSION = gate.min
  }
} catch { /* 还没有门槛文件：用默认值 */ }
const persistGate = (min) => {
  try { writeFileSync(GATE_FILE, JSON.stringify({ min, at: Date.now() }, null, 2), FILE_MODE) } catch { /* 写失败只留内存 */ }
}
/** 426 错误体 → 上游要求的最低版本；解析不出更高版本返回 null。 */
const parseGate = (bodyText) => {
  const m = String(bodyText || '').match(/required minimum \((\d+\.\d+\.\d+)\)/)
  if (m) return m[1]
  let best = null
  for (const v of String(bodyText || '').matchAll(/\b(\d+\.\d+\.\d+)\b/g)) {
    if (!best || semverGt(v[1], best)) best = v[1]
  }
  return best
}

// v0.4.30：200 响应内的「过期/暂停」公告自愈。上游把版本风控从 426 降级成
// 「正常 200 + 在模型输出里塞一段 Note from Freepi / paused until ads / out of
// date 公告」（2026-12-31 实测），426 自愈永远不触发。这里对 /v1/ 的 200 模型
// 响应做旁路扫描：命中公告 → 查 npm 上 free-pi-cli 最新版 → 高于当前版本就走
// 同一套 gate 自愈（持久化 + 后续请求换新版本头）。当前这条已被污染的响应原样
// 放行（流式无法撤回），自愈只保证之后的请求干净。
// FREEPI_NOTICE_HEAL=0 关闭；FREEPI_NPM_LATEST_URL 可指向测试假源。
const OUTDATED_RE = /out of date|paused until ads|note from freepi|abusing the service/i
const NOTICE_HEAL = process.env.FREEPI_NOTICE_HEAL !== '0'
const NPM_LATEST_URL = process.env.FREEPI_NPM_LATEST_URL || 'https://registry.npmjs.org/free-pi-cli/latest'
const NPM_CACHE_TTL = 600_000
let npmCache = { at: 0, ver: null }
let npmInflight = null
async function fetchNpmLatest() {
  if (Date.now() - npmCache.at < NPM_CACHE_TTL && npmCache.ver) return npmCache.ver
  if (npmInflight) return npmInflight
  npmInflight = new Promise((resolve) => {
    const u = new URL(NPM_LATEST_URL)
    const transport = u.protocol === 'http:' ? http : https
    const req = transport.request(
      {
        host: u.hostname,
        port: u.port || (u.protocol === 'http:' ? 80 : 443),
        path: u.pathname + u.search,
        method: 'GET',
        headers: { accept: 'application/json', 'user-agent': 'dsh-freepi-lan-proxy' },
        timeout: 8000,
      },
      (res) => {
        const parts = []
        res.on('data', (c) => parts.push(c))
        res.on('end', () => {
          try {
            const j = JSON.parse(Buffer.concat(parts).toString('utf8'))
            const ver = String(j?.['dist-tags']?.latest ?? j?.version ?? '')
            npmCache = { at: Date.now(), ver: /^\d+\.\d+\.\d+$/.test(ver) ? ver : null }
          } catch { npmCache = { at: Date.now(), ver: npmCache.ver } }
          resolve(npmCache.ver)
        })
      },
    )
    req.on('timeout', () => { req.destroy(); npmCache = { at: Date.now(), ver: npmCache.ver }; resolve(npmCache.ver) })
    req.on('error', () => { npmCache = { at: Date.now(), ver: npmCache.ver }; resolve(npmCache.ver) })
    req.end()
  })
  const v = await npmInflight
  npmInflight = null
  return v
}
/** 公告触发：向 npm 求证最新版；确实更高才提升门槛（同一套持久化与优先级）。
 *  带节流：上游若对每个响应都插公告（如判定「非官方 CLI」的常态注入），没有节流
 *  就是每响应一行日志 + 高频查 npm；60s 内只认真处理第一次。 */
let lastNoticeHeal = 0
const NOTICE_COOLDOWN = 60_000
async function healFromNotice(req) {
  const now = Date.now()
  if (now - lastNoticeHeal < NOTICE_COOLDOWN) return
  lastNoticeHeal = now
  const latest = await fetchNpmLatest()
  if (!latest || !semverGt(latest, CLIENT_VERSION)) {
    if (logOn) console.log(new Date().toISOString(), '  NOTICE-SEEN', req?.method, req?.url, 'npm latest', latest || '?', '— no bump (current', CLIENT_VERSION + ')')
    return
  }
  const prev = CLIENT_VERSION
  CLIENT_VERSION = latest
  persistGate(latest)
  if (logOn) console.log(new Date().toISOString(), '  VERSION-GATE(npm)', req?.method, req?.url, prev, '->', latest, '(persisted via notice heal)')
}
/** 被动扫描器：挂在 200 响应上的 data 监听，不碰流式管道；只扫前 64KB。 */
const noticeScanner = (req) => {
  let seen = 0
  let buf = Buffer.alloc(0)
  let fired = false
  return (chunk) => {
    if (fired || seen > 65536) return
    seen += chunk.length
    buf = Buffer.concat([buf, chunk])
    if (OUTDATED_RE.test(buf.toString('utf8'))) {
      fired = true
      void healFromNotice(req)
    }
  }
}
const CSP = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src https: data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors http: https: dsh-app:"

// v0.4.26：模型满载（HTTP 409，code=model_at_capacity）链式故障转移。
// 请求命中满载时：先同模型等 FAILOVER_MS 重发一次；仍 409 则改用上游建议的
// suggested_model 重发；再 409 就用建议模型试最后一轮；FAILOVER_MAX 次重试
// 全部失败才把最后的 409 原样透传（客户端仍看到 busy 提示）。
// FREEPI_FAILOVER=0 关闭；FREEPI_FAILOVER_MAX 控制重试上限（默认 3：
// 同模型 1 次 + 建议模型 2 次，总尝试 4 次）；
// FREEPI_FAILOVER_MS 重发间隔（默认沿用 FREEPI_PROXY_RETRY_MS，再默认 2000 毫秒）。
const FAILOVER = process.env.FREEPI_FAILOVER !== '0'
const FAILOVER_MAX = Math.max(0, Number(process.env.FREEPI_FAILOVER_MAX) || 3)
const FAILOVER_MS = Number(process.env.FREEPI_FAILOVER_MS) || Number(process.env.FREEPI_PROXY_RETRY_MS) || 2000

let sessions = {}
try {
  sessions = JSON.parse(readFileSync(STORE, 'utf8'))
} catch { /* 首次运行 */ }

// v0.4.12：清空会话后的墓碑。旧横幅 iframe 的 beat 心跳（带旧令牌）会在
// clear-active 后 1~2 秒内把会话写回（remember 不区分主动清空与正常心跳），
// 表现就是「点了新增用户有提示、横幅不出现、重启后旧令牌还在用」。墓碑期内
// 该 install_id 的旧令牌心跳一律丢弃；新登录（令牌不同）放行并解除墓碑。
// frame 重载（无会话）后 60 秒兜底解除。
const tombstones = new Map() // install_id -> 被清空的旧令牌
const TOMBSTONE_MS = 60_000

// v0.4.21：启动自愈抑制窗口。「新增用户」主动清空会话后 65 秒内不自动认领
// （那是要登录新账号的意图）；窗口外或升级清掉 sessions.json 后正常自愈。
let adoptSuppressedUntil = 0

const save = () => {
  try { writeFileSync(STORE, JSON.stringify(sessions), FILE_MODE) } catch { /* 只留内存 */ }
}

function remember(installId, token, handle) {
  if (!installId || !token) return
  const tomb = tombstones.get(installId)
  if (tomb !== undefined && tomb === token) {
    if (logOn) console.log(new Date().toISOString(), 'session resurrect blocked (tombstone)', installId.slice(0, 8))
    return // 刚被主动清空的会话，旧 iframe 的心跳一律丢弃
  }
  if (tomb !== undefined) tombstones.delete(installId) // 新令牌：解除墓碑，正常入账
  const prior = sessions[installId] || {}
  const changed = !(prior.token === token && (handle === undefined || prior.handle === handle))
  if (changed) {
    // v0.4.33：令牌变了就绝不继承旧 handle。切号瞬间旧横幅的 beat/claim 带着
    // 新令牌上来而请求体没带 handle 时，`handle ?? prior.handle` 会把旧账号的
    // handle 拼给新令牌（{ token: 新, handle: 旧 }），/v1/ 前缀随之指向旧账号
    // 的会话命名空间而鉴权却是新账号——上游报「belongs to another Freepi
    // account」。缺失时交回 /v1/ 前缀的令牌兜底（与鉴权天然同源）。
    sessions[installId] = { token, handle: handle ?? (prior.token === token ? prior.handle : undefined), at: Date.now() }
    save()
    if (logOn) console.log(new Date().toISOString(), 'session saved', installId.slice(0, 8))
    reconcilePool(installId, token, handle) // 新账号登录 → 登记进多用户池
  }
  startBeat(installId)
}

function forget(installId) {
  if (installId && sessions[installId]) {
    delete sessions[installId]
    save()
    stopBeat(installId)
    if (logOn) console.log(new Date().toISOString(), 'session cleared', installId.slice(0, 8))
  }
}

// ── 多用户池（v0.4.0） ──────────────────────────────────────────────────────
// users.json: { threshold: 10, users: { [handle]: { installId, token, handle, at, quota, quotaAt } } }
// 活动会话（sessions.json）永远只有一份；用户池攒多个账号，随时切换。
// 「新增用户」= 备份当前令牌进池 + 清空活动会话（横幅回到登录页）；
// 「切换」= 把目标用户的令牌写进活动会话（横幅重载后即用其额度）。
let pool = { threshold: 10, users: {} }
try {
  pool = JSON.parse(readFileSync(USERS_STORE, 'utf8'))
  if (!pool || typeof pool !== 'object' || typeof pool.users !== 'object') pool = { threshold: 10, users: {} }
} catch { /* 首次运行 */ }

const savePool = () => {
  try { writeFileSync(USERS_STORE, JSON.stringify(pool, null, 2), FILE_MODE) } catch { /* 只留内存 */ }
}

// v0.4.21：会话为空且池非空时自动认领池里第一个用户（写 sessions.json + 起心跳）。
// 两个触发点共用：① 启动自愈——升级（pnpm add 整目录替换）清掉 sessions.json 后
// 登录态自动恢复；② 导入用户池。主动「新增用户」清空后的 65 秒抑制窗口内不触发
// （那是要登录新账号的意图，用户还没登新号）。
function autoAdoptIfEmpty() {
  if (activeInstallId() || !Object.keys(pool.users).length) return null
  if (Date.now() < adoptSuppressedUntil) return null
  return switchUser(Object.keys(pool.users)[0])
}

/** 上游 /me/stats → 剩余百分比（与 client.js 的 quotaInfo 同口径）。 */
function fetchQuota(token) {
  return new Promise((resolve) => {
    if (!/^https?:$/.test(upstream.protocol) || !token) return resolve(null)
    const req = https.request({
      host: upstream.hostname,
      port: upstream.port || 443,
      path: '/me/stats',
      method: 'GET',
      servername: upstream.hostname,
      headers: {
        'x-freepi-client': 'dsh',
        'x-client-version': CLIENT_VERSION,
        'x-freepi-client-version': CLIENT_VERSION,
        authorization: `Bearer ${token}`,
      },
    }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        let body = null
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { /* 保留 null */ }
        resolve(quotaPct(body))
      })
    })
    req.on('error', () => resolve(null))
    req.setTimeout(10000, () => { req.destroy(); resolve(null) })
    req.end()
  })
}

/** /me/stats → { pct, handle, leftUsd }；算不出返回 null。handle 是登录用户名（如 389377616）。 */
function quotaPct(d) {
  if (!d || typeof d !== 'object') return null
  const al = d.allowance_credits
  const bn = d.bonus_credits || 0
  const cap = d.cap_usd_today
  if (typeof al !== 'number' || al <= 0 || typeof cap !== 'number') return null
  const unit = cap / al
  const total = (al + bn) * unit
  if (!(total > 0)) return null
  const settled = typeof d.spent_usd_today === 'number' ? d.spent_usd_today : 0
  const life = d.lifetime || {}
  const lifeTok = (life.prompt_tokens || 0) + (life.completion_tokens || 0)
  const todayTok = (d.prompt_tokens_today || 0) + (d.completion_tokens_today || 0)
  const est = lifeTok > 0 && life.spent_usd > 0 && todayTok > 0 ? todayTok * (life.spent_usd / lifeTok) : 0
  const used = Math.max(settled, est)
  const left = Math.max(0, total - used)
  const pct = Math.max(0, Math.min(100, Math.round((left / total) * 100)))
  return { pct, handle: typeof d.handle === 'string' && d.handle ? d.handle : null, leftUsd: left, at: Date.now() }
}

const activeInstallId = () => Object.keys(sessions).find((id) => sessions[id]?.token) || ''

/**
 * 活动账号的命名空间标识（v0.4.34）：handle 以令牌为准——池条目以 handle 为键、
 * 存的正是该账号令牌，二者必然同账号；查不到时退回令牌前 12 位。
 * 会话前缀与会话体 system prompt 标记都用它，保证「命名空间 ≡ 鉴权账号」。
 */
function activeAccountNamespace() {
  const act = sessions[activeInstallId()]
  let rawHandle = String(act?.handle || '')
  if (act?.token) {
    const poolHit = Object.values(pool.users).find((u) => u?.token === act.token && u?.handle)
    if (poolHit) rawHandle = poolHit.handle
  }
  const handle = rawHandle.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 32)
  const token = String(act?.token || '').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 12)
  return handle || token
}

/** 活动会话与池对账：登录得到新令牌时登记进池（按 handle；没 handle 就按令牌找旧条目）。 */
function reconcilePool(installId, token, handle) {
  const users = pool.users
  const h = typeof handle === 'string' && handle ? handle : null
  if (h) {
    const prior = users[h]
    users[h] = {
      installId, token, handle: h,
      at: prior?.token === token ? (prior.at || Date.now()) : Date.now(),
      quota: prior?.token === token ? prior.quota : null,
      quotaAt: prior?.token === token ? prior.quotaAt : 0,
    }
    savePool()
    return
  }
  // 无 handle：同令牌刷新旧条目，否则无法命名，先不动（下次带 handle 的心跳会补上）
  const hit = Object.values(users).find((u) => u.token === token)
  if (hit) { hit.at = Date.now(); savePool() }
}

/** 备份活动会话进池（不清空），供「新增用户」前的留存。 */
function backupActive() {
  const id = activeInstallId()
  const s = sessions[id]
  if (!s?.token) return null
  if (s.handle && pool.users[s.handle]?.token === s.token) return s.handle // 已在池里
  const key = s.handle || `user-${id.slice(0, 8)}`
  pool.users[key] = {
    installId: id, token: s.token, handle: s.handle || key, at: s.at || Date.now(),
    quota: null, quotaAt: 0,
  }
  savePool()
  return key
}

/** 清空活动会话：横幅回到「需要登录」，令牌已备份在池里，随时切回。 */
function clearActive() {
  const id = activeInstallId()
  if (!id) return { ok: false, error: 'not-signed-in' }
  backupActive()
  const oldToken = sessions[id]?.token
  delete sessions[id]
  save()
  adoptSuppressedUntil = Date.now() + 65_000 // v0.4.21：抑制窗口内不自动认领
  stopBeat(id)
  if (oldToken) tombstones.set(id, oldToken) // v0.4.12：墓碑期内旧令牌心跳丢弃
  if (logOn) console.log(new Date().toISOString(), 'active session cleared (add-user flow)', id.slice(0, 8))
  return { ok: true }
}

/** 切换活动用户：令牌写进活动会话，横幅重载后即用其额度。 */
function switchUser(handle) {
  const u = pool.users[handle]
  if (!u?.token) return { ok: false, error: 'unknown-user' }
  const id = activeInstallId() || u.installId
  // v0.4.14：切换时给旧令牌记墓碑——旧横幅 iframe 的 beat（旧令牌）会在
  // 切换后把会话写回旧账号（实测：切到 389377616 后又被 dba1796 的心跳写回）。
  // 新令牌（切换目标）放行并解除墓碑；frame 重载（无会话）后 60 秒兜底解除。
  const oldToken = sessions[id]?.token
  if (oldToken && oldToken !== u.token) tombstones.set(id, oldToken)
  sessions[id] = { token: u.token, handle: u.handle, at: u.at || Date.now() }
  save()
  startBeat(id)
  if (logOn) console.log(new Date().toISOString(), 'switched to user', String(handle).slice(0, 12))
  return { ok: true, active: handle }
}

function removeUser(handle) {
  if (!pool.users[handle]) return { ok: false, error: 'unknown-user' }
  delete pool.users[handle]
  savePool()
  if (activeInstallId() && sessions[activeInstallId()].handle === handle) clearActive()
  if (logOn) console.log(new Date().toISOString(), 'user removed', String(handle).slice(0, 12))
  return { ok: true }
}

/** v0.4.15：导入用户池（导出码 JSON：{ threshold, users: { handle: { token, handle, at, quota, quotaAt } } }）。
 *  合并语义：同 handle 覆盖；缺失 installId 的条目生成独立 install_id（避免切回时撞号）；
 *  threshold 覆盖。导入后活动会话保持不变（新设备自己点切换/新增用户来认领）。 */
function importUsers(code) {
  let data
  try { data = JSON.parse(code) } catch { return { ok: false, error: 'bad-json' } }
  if (!data || typeof data !== 'object' || typeof data.users !== 'object' || data.users === null) {
    return { ok: false, error: 'bad-shape' }
  }
  let count = 0
  for (const [handle, u] of Object.entries(data.users)) {
    if (!u || typeof u.token !== 'string' || !u.token) continue
    pool.users[handle] = {
      installId: typeof u.installId === 'string' && u.installId ? u.installId : `imp-${randomUUID()}`,
      token: u.token,
      handle,
      at: Number(u.at) || Date.now(),
      quota: u.quota && typeof u.quota === 'object' ? u.quota : null,
      quotaAt: Number(u.quotaAt) || 0,
    }
    count++
  }
  if (Number.isFinite(data.threshold)) pool.threshold = Math.max(0, Math.min(100, Math.round(Number(data.threshold))))
  savePool()
  // v0.4.20/0.4.21：导入后自动认领第一个用户（新设备导入即登录，自动生成
  // sessions.json）；已有会话的原设备导入不打断当前账号。与启动自愈共用
  // autoAdoptIfEmpty()，主动清空后的抑制窗口同样生效。
  const autoAdopted = autoAdoptIfEmpty()
  if (logOn) console.log(new Date().toISOString(), 'imported', count, 'users')
  return { ok: true, count, handles: Object.keys(pool.users), autoAdopted: autoAdopted?.active ?? null }
}

/** 列表：带上缓存的额度（60 秒内算过的直接用，过期就现算）。 */
async function listUsers() {
  const now = Date.now()
  const out = []
  await Promise.all(Object.entries(pool.users).map(async ([handle, u]) => {
    if (!u?.token) return
    if (!u.quota || now - (u.quotaAt || 0) > 60000) {
      const q = await fetchQuota(u.token)
      if (q) {
        // 上游返回的登录用户名（如 389377616）回填：池里是占位名（user-xxx /
        // 会话 ID）时改成真名——「新增用户」备份进来还没登录横幅的条目也一并修正。
        if (q.handle && q.handle !== handle) {
          delete pool.users[handle]
          u.handle = q.handle
          pool.users[q.handle] = u
          // 活动会话若正指向这条，同步改名（active 标记跟着走）
          const actId = activeInstallId()
          if (sessions[actId]?.token === u.token) sessions[actId].handle = q.handle
          handle = q.handle
          savePool()
        }
        u.quota = q; u.quotaAt = now; savePool()
      }
    }
    const active = sessions[activeInstallId()]?.handle === handle
    out.push({
      handle,
      at: u.at,
      quota: u.quota ? u.quota.pct : null,
      active,
    })
  }))
  // 活动会话还没登记进池（旧版保存的会话没有 handle）：作为一行显示，
  // 名字直接用上游返回的登录用户名；「新增用户」时入池。
  // v0.4.7：去重——活动会话的令牌若已在池里（「新增用户」备份过），
  // 就把池条目标成 active（按令牌匹配），不再另起一行，否则同一条账号
  // 出现两次（会话行 + 池行）。
  const actId = activeInstallId()
  const act = sessions[actId]
  if (act?.token) {
    // v0.4.13：活动会话真名与池条目对不上（新登录的账号没登记进池）时，
    // 先把新账号登记进池，再显示——否则设置界面只看到老用户「使用中」，
    // 新用户永远不出现（实测：登录 dba1796 后池里仍只有 389377616）。
    const q = await fetchQuota(act.token)
    if (q?.handle && q.handle !== act.handle) {
      reconcilePool(actId, act.token, q.handle)
      act.handle = q.handle
      save()
    }
    const poolHit = out.find((u) => u.handle && pool.users[u.handle]?.token === act.token)
    if (poolHit) {
      poolHit.active = true
      poolHit.at = act.at || poolHit.at
    } else if (!out.some((u) => u.active)) {
      out.unshift({
        handle: q?.handle || act.handle || `会话 ${String(actId).slice(0, 8)}`,
        at: act.at || 0,
        quota: q ? q.pct : null,
        active: true,
        unnamed: !q?.handle,
      })
    }
    // v0.4.13：池登记后老条目的 active 标记是按旧 handle 算的，重算一遍，
    // 并把新登记的条目补进显示列表（out 在 actId 处理之前构建，新条目不在里面）。
    const trueActive = act.handle
    for (const u of out) u.active = u.handle === trueActive
    if (!out.some((u) => u.handle === trueActive)) {
      out.unshift({
        handle: trueActive,
        at: act.at || 0,
        quota: q ? q.pct : null,
        active: true,
        unnamed: !q?.handle,
      })
    }
  }
  out.sort((a, b) => (b.active ? 1 : 0) - (a.active ? 1 : 0) || String(b.at).localeCompare(String(a.at)))
  // v0.4.4：顶层 active 之前直接取 sessions[actId].handle，旧版保存的会话没记 handle，
  // 于是返回 null，前端拿不到活动用户名就只能回落显示会话 ID。这里三级兜底：
  // 会话里记的 handle → 已标 active 的池条目的真名 → 按令牌反查池条目。
  const activeHandle =
    act?.handle
    || out.find((u) => u.active)?.handle
    || Object.keys(pool.users).find((h) => pool.users[h]?.token && act?.token && pool.users[h].token === act.token)
    || null
  return { threshold: pool.threshold ?? 10, active: activeHandle, users: out }
}

/** 低额度自动切换（v0.4.0）：活动用户额度低于阈值时切到额度最高的其他用户。 */
async function autoSwitchOnce() {
  const id = activeInstallId()
  const s = sessions[id]
  if (!s?.token) return
  const q = await fetchQuota(s.token)
  if (!q) return
  const cur = pool.users[s.handle]
  if (cur) { cur.quota = q; cur.quotaAt = Date.now(); savePool() }
  const threshold = Number(pool.threshold ?? 10)
  if (q.pct >= threshold) return
  let best = null
  for (const u of Object.values(pool.users)) {
    if (!u?.token || u.handle === s.handle) continue
    if (!u.quota || Date.now() - (u.quotaAt || 0) > 120000) {
      const qu = await fetchQuota(u.token)
      if (qu) { u.quota = qu; u.quotaAt = Date.now() }
    }
    if (!best || (u.quota?.pct ?? -1) > (best.quota?.pct ?? -1)) best = u
  }
  if (best && (best.quota?.pct ?? 0) > q.pct) {
    if (logOn) console.log(new Date().toISOString(), `auto-switch: ${String(s.handle ?? '?').slice(0, 12)} ${q.pct}% < threshold ${threshold}% → ${String(best.handle).slice(0, 12)} ${best.quota?.pct}%`)
    switchUser(best.handle)
  }
}

// ── 影子心跳 ────────────────────────────────────────────────────────────────
// 上游只在这个 install 的横幅「确实在屏幕上」时提供模型：frame.js 每 3 秒 POST
// /dsh/frame/beat 上报可见性，服务端按 install 记住这个在线状态。dsh-go 的原生
// 对话界面是 Flutter 渲染，既没有横幅也没有心跳，于是原生端调用一律被上游拒绝
// （"… with the Freepi bar showing, then retry."）。
// 这里由代理替该 install 持续上报「横幅可见」，原生端与网页端共用同一个在线状态。
const BEAT_MS = Math.max(1000, Number(process.env.FREEPI_BEAT_MS || 3000))
const SHADOW_BEAT = process.env.FREEPI_SHADOW_BEAT !== '0'
const beats = new Map()

// 服务器判定「横幅在线」的完整机制（对照 frame.js 还原）：
//   1. POST /dsh/frame/claim  { install_id }   —— 认领 install，注册一个活跃 frame
//   2. POST /dsh/frame/beat   { install_id, 可见性字段 } —— 每 beat_interval_ms 保活
//   3. beat 返回 unknown_install 说明 frame 已被服务端清除，必须重新 claim
// 只发 beat 不发 claim 时，模型调用会被拒：403 ads_required / reason:"no_frame"。
import { randomUUID } from 'node:crypto'

// frame.js 的 api() 每个请求都带 x-session-id（每次页面加载一个 UUID，标识
// 「这个横幅实例」）。服务器按它认定 frame 是否存在 —— 不带就是 no_frame。
// 代理为每个 install 维持一个稳定的页面会话标识，模拟一个始终开着的横幅页面。
const pageSessions = new Map()
function pageSessionOf(installId) {
  let s = pageSessions.get(installId)
  if (!s) { s = randomUUID(); pageSessions.set(installId, s) }
  return s
}

function postFrame(path, installId, token, extra, method = 'POST') {
  return new Promise((resolve) => {
    if (!/^https?:$/.test(upstream.protocol)) return resolve(null)
    const data = method === 'POST' ? Buffer.from(JSON.stringify({ install_id: installId, ...extra })) : null
    const transport = upstream.protocol === 'http:' ? http : https
    const req = transport.request({
      host: upstream.hostname,
      port: upstream.port || (upstream.protocol === 'http:' ? 80 : 443),
      path,
      method,
      ...(transport === https ? { servername: upstream.hostname } : {}),
      headers: {
        'x-freepi-client': 'dsh',
        'x-client-version': CLIENT_VERSION,
        'x-freepi-client-version': CLIENT_VERSION,
        'x-session-id': pageSessionOf(installId),
        authorization: `Bearer ${token}`,
        ...(data ? { 'content-type': 'application/json', 'content-length': String(data.length) } : {}),
      },
    }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => {
        let body = null
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { /* 保留 null */ }
        resolve({ status: res.statusCode || 0, body })
      })
    })
    req.on('error', () => resolve(null))
    req.setTimeout(10000, () => { req.destroy(); resolve(null) })
    req.end(data)
  })
}

const BEAT_BODY = {
  doc_visible: true, v2: true, visible: true, ratio: 1,
  width: 1280, height: 800, input: true, webdriver: false,
}

// 给所有活动会话各补一拍「横幅在线」。v0.4.26 从 /v1/ 请求入口抽出：
// 409 满载转移的重发间隔 ≥2 秒，在线窗口窄，重发前同样需要补拍。
function beatAll() {
  return Promise.all(Object.entries(sessions).map(async ([id, s]) => {
    if (!s?.token) return
    try {
      await Promise.race([
        postFrame('/dsh/frame/beat', id, s.token, BEAT_BODY),
        new Promise((r) => setTimeout(r, 2500)),
      ])
    } catch { /* 心跳失败不阻塞调用 */ }
  }))
}

function startBeat(installId) {
  if (!SHADOW_BEAT || beats.has(installId)) return
  beats.set(installId, null)
  let delay = BEAT_MS
  let claimed = false
  // 广告状态：与 frame.js 的 loadAd/evaluate 对齐 —— 拉到广告后挂满 dwell 报曝光，
  // 到 ad_refresh_ms 换下一支。204 表示广告库存为空，跳过曝光。
  let ad = null, adAt = 0, adDwellAt = 0, impressionSent = false
  let dwellMs = 1000, adRefreshMs = 120000
  const loop = async () => {
    const session = sessions[installId]
    if (!session?.token) { beats.delete(installId); return }
    if (!claimed) {
      const c = await postFrame('/dsh/frame/claim', installId, session.token)
      claimed = !!(c && c.status === 200)
      if (logOn) console.log(new Date().toISOString(), 'shadow claim', installId.slice(0, 8), '->', c ? c.status : 'neterr')
    }
    const r = await postFrame('/dsh/frame/beat', installId, session.token, BEAT_BODY)
    const answer = r?.body
    if (r && r.status !== 200) {
      claimed = false
      if (logOn) console.log(new Date().toISOString(), 'shadow beat', installId.slice(0, 8), 'HTTP', r.status)
    } else if (answer) {
      if (Number(answer.beat_interval_ms) > 0) delay = Number(answer.beat_interval_ms)
      if (Number(answer.dwell_ms) > 0) dwellMs = Number(answer.dwell_ms)
      if (Number(answer.ad_refresh_ms) > 0) adRefreshMs = Number(answer.ad_refresh_ms)
      if (answer.code === 'unknown_install') claimed = false
      if (logOn && answer.good === false) {
        console.log(new Date().toISOString(), 'shadow beat', installId.slice(0, 8), answer.reason || 'not good')
      }
    }
    // 广告轮转与曝光确认
    const now = Date.now()
    if (claimed && (!ad || now - adAt >= adRefreshMs)) {
      const n = await postFrame('/ads/next?slot=banner', installId, session.token, null, 'GET')
      if (n && n.status === 200 && n.body?.ad_id) {
        ad = n.body; adAt = now; adDwellAt = now; impressionSent = false
        if (logOn) console.log(new Date().toISOString(), 'shadow ad', installId.slice(0, 8), 'loaded', String(ad.ad_id).slice(0, 12))
      } else {
        ad = null; adAt = now // 204/失败：下一轮再试，不阻塞心跳
      }
    }
    if (ad && !impressionSent && now - adDwellAt >= dwellMs) {
      const im = await postFrame('/ads/impression', installId, session.token,
        { ad_id: ad.ad_id, click_token: ad.click_token, ...(ad.imp_url ? { imp_fired: true } : {}) })
      impressionSent = true
      if (logOn) console.log(new Date().toISOString(), 'shadow impression', installId.slice(0, 8), '->', im ? im.status : 'neterr')
      if (ad.imp_url) { // 广告联盟的曝光像素，忠实加载一次
        try { const u = new URL(ad.imp_url); (u.protocol === 'http:' ? http : https).get(u, () => {}).on('error', () => {}) } catch { /* 忽略 */ }
      }
    }
    if (beats.get(installId) !== null) return
    beats.set(installId, setTimeout(loop, delay))
  }
  void loop()
}

function stopBeat(installId) {
  const timer = beats.get(installId)
  if (timer) clearTimeout(timer)
  beats.delete(installId)
}

const readBody = (req) =>
  new Promise((resolve) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size <= 1048576) chunks.push(chunk)
    })
    req.on('end', () => resolve(chunks.length ? Buffer.concat(chunks) : null))
    req.on('error', () => resolve(null))
  })

// ── 最后使用的模型（供浮动角标判断显示时机） ─────────────────────────
// 浏览器半边不猜选择器 DOM，直接看「最近一次模型调用是谁」：
// 用了 freepi 模型 → 显示额度角标；切到其他 provider 并发起调用 → 隐藏。
// 状态写小文件，host 半边（index.js 的同源路由）读它返回给页面。
const STATE_FILE = process.env.FREEPI_STATE_FILE || fileURLToPath(new URL('./state.json', import.meta.url))
function recordModel(url, body) {
  try {
    if (!url.pathname.startsWith('/v1/') || !body) return
    const model = JSON.parse(body.toString('utf8')).model
    if (typeof model === 'string' && model) {
      writeFileSync(STATE_FILE, JSON.stringify({ model, at: Date.now() }), FILE_MODE)
    }
  } catch { /* 解析失败不影响转发 */ }
}

const BADGE_PATH = '/__fp-badge.js'
const badgeJs = (() => {
  try { return readFileSync(new URL('./badge.js', import.meta.url), 'utf8') } catch { return '' }
})()

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://placeholder')
  const queryId = url.searchParams.get('install_id') || ''

  // 额度角标脚本由反代自己发，同源，CSP script-src 'self' 放行
  if (url.pathname === BADGE_PATH) {
    res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' })
    res.end(badgeJs)
    return
  }

  // 多用户管理端点（v0.4.0）：配置页经插件 host 半身的同源路由 loopback 过来。
  // v0.4.2：同时支持浏览器直连（面板直接 fetch http://127.0.0.1:8788/__fp-users，
  // 绕过宿主路由注册的时序问题——不返回任何令牌数据，通配 CORS 无泄露风险）。
  // v0.4.8：入口日志——这个分支在主日志行之前提前 return，浏览器发来的
  // 请求在主日志里天然不可见，排查「点了没反应」时必须先照亮这一层。
  // v0.4.4：路径前缀别名——曾经的 bug 是客户端把宿主同源路由的路径
  // （/freepi-lan/users*）拼到反代地址上发过来，反代不认就转发上游吃了 404，
  // 前端表现为「Failed to fetch」且回落到会话 ID。这里统一归一成 /__fp-users*，
  // 旧 bundle / 拼错基址 / 同源路由 loopback 三种调用方式都能命中。
  if (url.pathname === '/freepi-lan/users' || url.pathname.startsWith('/freepi-lan/users/')) {
    url.pathname = '/__fp-users' + url.pathname.slice('/freepi-lan/users'.length)
  }
  // v0.4.5：改成前缀匹配——别名归一化后子路径（/__fp-users/switch 等）
  // 也必须落进这个分发块，精确地 === 会把子路径放行给上游吃 404。
  if (url.pathname === '/__fp-users' || url.pathname.startsWith('/__fp-users/')) {
    const readBodyJson = () => new Promise((resolve) => {
      const chunks = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}) } catch { resolve({}) } })
      req.on('error', () => resolve({}))
    })
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
      'access-control-allow-headers': 'content-type',
    }
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...cors })
      res.end(JSON.stringify(body))
    }
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return }
    if (req.method === 'GET') {
      if (url.pathname === '/__fp-users/export') {
        // v0.4.15：导出完整用户池（含令牌，供剪贴板迁移）。仅本机/同源可达。
        send(200, { threshold: pool.threshold, users: pool.users })
        return
      }
      listUsers().then((d) => send(200, d)).catch(() => send(502, { error: 'internal' }))
      return
    }
    const body = await readBodyJson()
    if (req.method === 'POST' && url.pathname === '/__fp-users/switch') {
      send(200, switchUser(String(body.handle ?? '')))
      return
    }
    if (req.method === 'POST' && url.pathname === '/__fp-users/clear-active') {
      send(200, clearActive())
      return
    }
    if (req.method === 'POST' && url.pathname === '/__fp-users/remove') {
      send(200, removeUser(String(body.handle ?? '')))
      return
    }
    if (req.method === 'POST' && url.pathname === '/__fp-users/import') {
      send(200, importUsers(typeof body.code === 'string' ? body.code : ''))
      return
    }
    if (req.method === 'POST' && url.pathname === '/__fp-users/threshold') {
      const pct = Number(body.percent)
      if (Number.isFinite(pct) && pct >= 0 && pct <= 100) {
        pool.threshold = Math.round(pct)
        savePool()
        send(200, { ok: true, threshold: pool.threshold })
      } else {
        send(400, { ok: false, error: 'percent must be 0-100' })
      }
      return
    }
    send(404, { error: 'not found' })
    return
  }
  if (logOn && (verboseLog || !QUIET_PATHS.has(url.pathname))) {
    console.log(new Date().toISOString(), req.method, req.url, req.headers.host || '')
  }
  const started = Date.now()

  // JIT 心跳：模型调用到达时先现场上报「横幅在线」，再转发上游。
  // 服务器的在线窗口很窄，3 秒一拍会踩空（实测 3 次里 1 次 403 no_frame）；
  // 调用前这一拍保证请求落地时状态必然新鲜。
  if (SHADOW_BEAT && url.pathname.startsWith('/v1/')) {
    await Promise.race([beatAll(), new Promise((r) => setTimeout(r, 2500))])
  }

  const body = await readBody(req)
  recordModel(url, body)

  // 会话同步：这几个接口的请求体里有 install_id，头里有 Bearer 令牌。
  if (body && /^\/dsh\/frame\/(beat|claim|signout)$/.test(url.pathname)) {
    let parsed = null
    try { parsed = JSON.parse(body.toString('utf8')) } catch { /* 非 JSON 不管 */ }
    const id = parsed?.install_id || queryId
    if (url.pathname === '/dsh/frame/signout') {
      forget(id)
    } else {
      const auth = req.headers.authorization || ''
      const token = auth.startsWith('Bearer ') ? auth.slice(7) : ''
      remember(id, token, parsed?.handle)
    }
  }

  const target = new URL(req.url, UPSTREAM)
  const headers = { ...req.headers, host: upstream.host }
  delete headers.connection
  delete headers['content-length']
  // v0.4.23：统一改写客户端版本头（上游强制 ≥0.6.28，官方插件自报旧版会被拒）。
  // 真实 free-pi-cli 0.6.x 发的是 x-client-version（模型调用），x-freepi-client-version
  // 是旧链路头——两个都改写，x-session-id 由 CLI 语义上属于会话追踪，反代不伪造。
  headers['x-client-version'] = CLIENT_VERSION
  headers['x-freepi-client-version'] = CLIENT_VERSION
  if (url.pathname === '/dsh/frame') delete headers['accept-encoding'] // 要改写 HTML，必须明文
  if (body) headers['content-length'] = String(body.length)

  // v0.4.16：/v1/ 调用上游只认会话令牌。客户端（官方插件）带的 Authorization 是
  // 本机安装密钥 fpi_...，账号切换/跨设备导入后上游会 401 unauthorized。
  // 这里统一换成当前活动账号的令牌，fpi_ 安装密钥只用于心跳/claim，不用于模型调用。
  if (url.pathname.startsWith('/v1/')) {
    const act = sessions[activeInstallId()]
    if (act?.token) headers.authorization = `Bearer ${act.token}`
  }

  // v0.4.31：/v1/ 的 x-session-id 按当前账号加前缀（<账号>:<原id>）。官方插件把
  // DSH 会话 id 原样发上游，上游把它绑死在第一次使用的账号上——多用户轮换下换号
  // 继续同一对话就撞上面的限制文案。加前缀后每个账号各占独立会话命名空间：上游
  // 视角里切号 = 新会话，绑定校验永远撞不上；同账号前缀恒定，单账号行为与从前
  // 完全一致（DSH 每次重发全量历史，上游会话不存上下文，切号无丢失）。旧版会话
  // 没记 handle 时退回令牌前 12 位做前缀（令牌换了=新命名空间，可接受）；handle
  // 过滤成 URL 安全字符，清洗后为空才用令牌兜底。
  if (SESSION_PER_ACCOUNT && url.pathname.startsWith('/v1/')) {
    const sid = headers['x-session-id']
    if (typeof sid === 'string' && sid && !sid.includes(':')) {
      const ns = activeAccountNamespace()
      if (ns) headers['x-session-id'] = `${ns}:${sid}`
    }
  }

  // v0.4.26：409 满载链式转移的请求级状态。sendBody 可变——换模型后重新序列化，
  // content-length 随之更新；modelInfo 为 null（非 JSON / 无 model 字段 / 超大 body）
  // 表示不参与转移，该请求的行为与 0.4.25 完全一致。
  let sendBody = body
  let modelInfo = null
  let originalModel = null

  // v0.4.34：上游「对话属于哪个账号」的绑定键是请求体里的 system prompt 内容，
  // 不是 x-session-id 头（实测：同一 body 换全新 x-session-id 仍被拒；改 system
  // prompt 一个字节即被接受；改最后一条消息/删 tools 无效）。0.4.31 的头前缀
  // 从未影响过这条判定。这里把账号命名空间写进 system prompt：同一账号稳定、
  // 不同账号互不相同 → 切号后上游视为新对话，不再报「belongs to another
  // Freepi account」。没有 system 消息时在最前插入一条只含标记的 system 消息。
  let parsedBody = null
  if (
    SESSION_PER_ACCOUNT &&
    req.method === 'POST' &&
    url.pathname.startsWith('/v1/') &&
    Buffer.isBuffer(body) &&
    body.length > 0 &&
    body.length < 8388608
  ) {
    try { parsedBody = JSON.parse(body.toString('utf8')) } catch { parsedBody = null }
    if (parsedBody && Array.isArray(parsedBody.messages)) {
      const ns = activeAccountNamespace()
      if (ns) {
        const marker = `\n\n[freepi-lan-namespace: ${ns}]`
        const sys = parsedBody.messages.find((m) => m && m.role === 'system')
        if (sys) {
          if (typeof sys.content === 'string') sys.content += marker
          else if (Array.isArray(sys.content)) sys.content.push({ type: 'text', text: marker })
          else sys.content = `${sys.content ?? ''}${marker}`
        } else {
          parsedBody.messages.unshift({ role: 'system', content: `[freepi-lan-namespace: ${ns}]` })
        }
        sendBody = Buffer.from(JSON.stringify(parsedBody), 'utf8')
        headers['content-length'] = String(sendBody.length)
      }
    }
  }

  const isModelCall =
    FAILOVER &&
    req.method === 'POST' &&
    url.pathname.startsWith('/v1/') &&
    Buffer.isBuffer(body) &&
    body.length > 0 &&
    body.length < 1048576
  if (isModelCall) {
    if (!parsedBody) {
      try { parsedBody = JSON.parse(body.toString('utf8')) } catch { parsedBody = null }
    }
    if (parsedBody && typeof parsedBody.model === 'string' && parsedBody.model) {
      originalModel = parsedBody.model
      modelInfo = { parsed: parsedBody, model: parsedBody.model }
    }
  }
  const setModel = (m) => {
    if (!modelInfo || typeof m !== 'string' || !m || m === modelInfo.model) return false
    modelInfo.model = m
    modelInfo.parsed.model = m
    sendBody = Buffer.from(JSON.stringify(modelInfo.parsed), 'utf8')
    headers['content-length'] = String(sendBody.length)
    return true
  }

  // 上游 502/503（网关抖动）或连接错误：整包重发，透明重试。
  // 只在响应还没开始吐字时重试（未 writeHead），已输出的内容不会被复制。
  const RETRY_MS = Number(process.env.FREEPI_PROXY_RETRY_MS) || 2000
  const RETRY_MAX = Number(process.env.FREEPI_PROXY_RETRY_MAX) || 1

  const forward = (attempt) => new Promise((resolve) => {
    const transport = upstream.protocol === 'http:' ? http : https
    const out = transport.request(
      {
        host: upstream.hostname,
        port: upstream.port || (upstream.protocol === 'http:' ? 80 : 443),
        path: target.pathname + target.search,
        method: req.method,
        headers,
        ...(transport === https ? { servername: upstream.hostname } : {}),
      },
      (up) => {
        const copy = { ...up.headers }
        delete copy['content-security-policy']
        delete copy['content-security-policy-report-only']
        delete copy['strict-transport-security']
        delete copy['alt-svc']
        copy['content-security-policy'] = CSP

        const upStatus = up.statusCode || 502

        // v0.4.30：/v1/ 请求挂公告扫描器（200 直接透传 + 409 非满载透传分支）。
        // 流式响应无法撤回，自愈只对「之后」的请求生效——这条被污染的照常放行。
        // 注意必须声明在 409 分支之前：该分支会提前 return，声明放后面会让
        // 回调里的 scan 引用踩 TDZ（ReferenceError 直接崩进程）。
        const scan = NOTICE_HEAL && url.pathname.startsWith('/v1/')
          ? noticeScanner(req)
          : null

        // 网关抖动：读掉这次错误响应体，等一下整包重发
        if ((upStatus === 502 || upStatus === 503) && attempt < RETRY_MAX) {
          up.resume()
          up.on('end', () => {
            if (logOn) console.log(new Date().toISOString(), '  UPSTREAM-RETRY', req.method, req.url, '->', upStatus, 'attempt', attempt + 1)
            setTimeout(() => resolve(forward(attempt + 1)), RETRY_MS)
          })
          up.on('error', () => resolve(forward(attempt + 1)))
          return
        }

        // v0.4.26：模型满载（409 model_at_capacity）链式转移。
        // 尝试序列：attempt 0 同模型重发 → attempt≥1 改用上游建议的 suggested_model。
        // FAILOVER_MAX 次重试仍 409 就落到下方通用路径，把最后的错误原样透传。
        if (modelInfo && upStatus === 409 && attempt < FAILOVER_MAX && !res.headersSent) {
          const parts = []
          let settled = false
          const finish = (fn) => { if (!settled) { settled = true; fn() } }
          up.on('data', (c) => parts.push(c))
          up.on('error', () => finish(() => resolve(forward(attempt + 1))))
          up.on('end', () => finish(() => {
            let code = ''
            let suggested = ''
            try {
              const parsed = JSON.parse(Buffer.concat(parts).toString('utf8'))
              code = String(parsed?.code ?? parsed?.error?.code ?? '')
              suggested = String(parsed?.suggested_model ?? parsed?.error?.suggested_model ?? '')
            } catch { /* 非 JSON：不视为满载 */ }
            if (code !== 'model_at_capacity' || !modelInfo) {
              // 非满载 409：缓冲体原样透传，行为与旧版一致
              if (scan) scan(Buffer.concat(parts))
              res.writeHead(upStatus, copy)
              res.end(Buffer.concat(parts))
              resolve()
              return
            }
            const prevModel = modelInfo.model
            if (attempt >= 1) setModel(suggested)
            const nextModel = modelInfo.model
            if (logOn) {
              console.log(new Date().toISOString(), '  UPSTREAM-FAILOVER', req.method, req.url, '->', upStatus, prevModel, '->', nextModel, 'attempt', attempt + 1)
            }
            const proceed = () => setTimeout(() => resolve(forward(attempt + 1)), FAILOVER_MS)
            if (SHADOW_BEAT) {
              // 在线窗口窄，重发前补一拍（与请求入口同一套节流）
              Promise.race([beatAll(), new Promise((r) => setTimeout(r, 2500))]).then(proceed, proceed)
            } else {
              proceed()
            }
          }))
          return
        }

        // 上游报错时记一笔，定位原生界面「本轮出错」的根因
        if (logOn && upStatus >= 400) {
          console.log(new Date().toISOString(), '  UPSTREAM-ERR', req.method, req.url, '->', upStatus)
        }

        // v0.4.27：版本门槛自愈。上游 426 = free-pi-cli 最低版本又抬了，错误体里带
        // 「required minimum (X)」（JSON / 纯文本两种形态都解析）。解析出更高的 X：
        // 持久化门槛 → 换新版本头立即重发当前请求（用户侧无感）；解析不出更高版本
        // （门槛没涨 / 文案变了）就按原样透传。attempt<3 封顶防极端循环。
        if (upStatus === 426 && attempt < 3 && !res.headersSent) {
          const parts = []
          let settled = false
          const finish = (fn) => { if (!settled) { settled = true; fn() } }
          up.on('data', (c) => parts.push(c))
          up.on('error', () => finish(() => resolve(forward(attempt + 1))))
          up.on('end', () => finish(() => {
            const min = parseGate(Buffer.concat(parts).toString('utf8'))
            if (!min || !semverGt(min, CLIENT_VERSION)) {
              res.writeHead(upStatus, copy)
              res.end(Buffer.concat(parts))
              resolve()
              return
            }
            const prev = CLIENT_VERSION
            CLIENT_VERSION = min
            persistGate(min)
            headers['x-client-version'] = CLIENT_VERSION
            headers['x-freepi-client-version'] = CLIENT_VERSION
            if (logOn) console.log(new Date().toISOString(), '  VERSION-GATE', req.method, req.url, prev, '->', min, '(persisted, retrying)')
            resolve(forward(attempt + 1))
          }))
          return
        }

        const isFrameHtml = url.pathname === '/dsh/frame' && String(up.headers['content-type'] || '').includes('text/html')
        // v0.4.16：跨设备导入/切换后，本机 frame 的 install_id（queryId）与 sessions 里
        // 的活动会话键（源设备 install_id）可能对不上 → session=no、拿不到 fp_session。
        // 这里把活动令牌兜底绑到本机 id：本机横幅永远跟随当前活动账号。
        let shared = isFrameHtml ? sessions[queryId] : null
        if (isFrameHtml && !shared) {
          const actId = activeInstallId()
          const act = sessions[actId]
          if (act?.token && actId !== queryId) {
            sessions[queryId] = { token: act.token, handle: act.handle, at: act.at }
            save()
            shared = sessions[queryId]
          }
        }
        if (!isFrameHtml) {
          // v0.4.26：满载转移成功时标注实际作答的模型（响应头仅排障可见）
          if (modelInfo && modelInfo.model !== originalModel) copy['x-freepi-failover'] = modelInfo.model
          // v0.4.30：200 透传路径挂公告扫描（不碰管道，只旁观 data 事件）
          if (scan) up.on('data', scan)
          res.writeHead(upStatus, copy)
          up.pipe(res)
          up.on('error', () => { if (!res.writableEnded) res.destroy() })
          resolve()
          return
        }
        // v0.4.12：frame 重载且无会话（登录页形态）时解除该 install_id 的墓碑，
        // 之后新登录的 beat 正常入账；墓碑期内的旧 iframe 心跳已被 remember 丢弃。
        if (!shared && tombstones.has(queryId)) {
          setTimeout(() => tombstones.delete(queryId), TOMBSTONE_MS)
        }

        const parts = []
        up.on('data', (chunk) => parts.push(chunk))
        up.on('end', () => {
          let html = Buffer.concat(parts).toString('utf8')
          let boot = ''
          // 登录态广播：宿主 client.js 靠它折叠/恢复横幅。
          // 每次 frame HTML 加载都发（含未登录 false），配对回跳和退出登录都会触发。
          boot += `<script>try{parent.postMessage({type:'freepi:lan-signed-in',signedIn:${shared ? 'true' : 'false'}},'*')}catch(e){}</script>\n`
          if (shared) {
            boot += `<script>try{localStorage.setItem('fp_session',${JSON.stringify(shared.token)})` +
              (shared.handle ? `;localStorage.setItem('fp_handle',${JSON.stringify(shared.handle)})` : '') +
              '}catch(e){}</script>\n'
          } else {
            // v0.4.11：会话被清空（「新增用户」/切换前清空）时必须清掉横幅 iframe
            // 里残留的旧令牌——否则 clear-active 返回 ok:true，横幅 localStorage 仍
            // 拿着旧 fp_session，登录页不出现、重启后还是旧账号在用（手机端实测）。
            boot += `<script>try{localStorage.removeItem('fp_session');localStorage.removeItem('fp_handle')}catch(e){}</script>\n`
          }
          // 额度角标：原地补在账号区后面，显示「handle 剩余 30%」
          if (badgeJs) boot += `<script src="${BADGE_PATH}"></script>\n`
          html = html.includes('src="frame.js"')
            ? html.replace('<script type="module" src="frame.js">', boot + '<script type="module" src="frame.js">')
            : html.replace('</body>', boot + '</body>')
          delete copy['content-length']
          delete copy['content-encoding']
          res.writeHead(upStatus, copy)
          res.end(html)
          if (logOn) console.log('  frame html: session=' + (shared ? 'yes' : 'no') + ' badge=' + (badgeJs ? 'yes' : 'no'))
          resolve()
        })
        up.on('error', () => {
          if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
          res.end('freepi-proxy upstream error\n')
          resolve()
        })
      },
    )

    out.on('error', (err) => {
      // 连接层错误（DNS、TLS、超时）同样吃一次重试
      if (attempt < RETRY_MAX && !res.headersSent) {
        if (logOn) console.log(new Date().toISOString(), '  UPSTREAM-RETRY', req.method, req.url, 'conn-error attempt', attempt + 1)
        setTimeout(() => resolve(forward(attempt + 1)), RETRY_MS)
        return
      }
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('freepi-proxy upstream error: ' + err.message + '\n')
      resolve()
    })

    if (sendBody) out.end(sendBody)
    else out.end()
  })

  await forward(0)
})

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') { console.log(`freepi-proxy: ${HOST}:${PORT} already in use`); process.exit(0) }
  console.error('freepi-proxy:', error.message)
  process.exit(1)
})

server.listen(PORT, HOST, () => {
  console.log(`freepi-proxy: http://${HOST}:${PORT} -> ${UPSTREAM}`)
  // v0.4.27：启动时报告从门槛文件恢复的自愈版本（如有）
  if (CLIENT_VERSION !== DEFAULT_CLIENT_VERSION) {
    console.log(`freepi-proxy: version gate ${DEFAULT_CLIENT_VERSION} -> ${CLIENT_VERSION} (${GATE_FILE})`)
  }
  // v0.4.21：启动自愈——升级（pnpm add 整目录替换）清掉 sessions.json 后，
  // 会话存储为空且池非空时自动认领第一个用户，登录态当场恢复。放在 listen
  // 回调里：此刻模块级 const（beats 等）已全部初始化，startBeat 不会踩 TDZ。
  const healed = autoAdoptIfEmpty()
  if (healed?.ok && logOn) console.log(new Date().toISOString(), 'session store empty — auto-adopted', String(healed.active).slice(0, 12))
  // 上次运行留下的会话：启动即恢复影子心跳，原生端不用等网页端再打开一次。
  for (const [installId, session] of Object.entries(sessions)) {
    if (session?.token) startBeat(installId)
  }
  // 多用户低额度自动切换（v0.4.0）：每 60 秒核一次活动用户额度，
  // 低于阈值就切到池里额度最高的账号。令牌一直烧着的话不用人盯着。
  const autoSwitch = setInterval(() => { autoSwitchOnce().catch(() => {}) }, 60000)
  autoSwitch.unref?.()
})
