// dsh-freepi-lan：让 FreePi 横幅在「用局域网 IP 打开 dsh」时也能用。
//
// 三件事：
//  1. 自带反向代理（默认 0.0.0.0:8788），把上游 CSP 的 frame-ancestors 放宽，
//     否则 api.freepi.ai 拒绝被局域网地址的页面嵌入，横幅直接报「拒绝连接」。
//  2. 改写 /freepi/pairing 返回的 gateway，指到「当前访问用的主机 + 反代端口」，
//     这样手机走 127.0.0.1、电脑走局域网 IP，各自都能拿到能用的地址。
//  3. 拉起后台守护进程（guard.mjs），它负责反代看门狗和 profile 配置守卫。
//
// 全平台通用：不依赖 bash、setsid、/proc、符号链接权限。
import { appendFileSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { IS_WIN, HERE, PAIRING_LOG, PIDFILE, PROXY_LOG, SESSION_STORE } from './paths.mjs'
import { pidMatches, portOpen } from './proc.mjs'

const GUARD = join(HERE, 'guard.mjs')
const PATCHED = Symbol.for('dsh-freepi-lan.patched')
const MODE_FILE = IS_WIN ? undefined : { mode: 0o600 }

/**
 * 守护进程是否已经在跑。
 *
 * 不能只看 pid 存活：pid 会被系统复用，旧守护退出后这个号可能被别的程序占走。
 * 所以要比对命令行里有没有 guard.mjs。命令行读不到时（受限环境）退化成只看存活，
 * 宁可多起一个（新起的会因端口占用自行退出），也不让反代缺失。
 *
 * Android/proot 多 UID 环境里引擎进程读不到别的应用进程的 /proc/<pid>/cmdline，
 * pidMatches 会退化成「pid 活着就算在岗」——旧守护退出后 pid 被复用就会永久
 * 误报「在岗」，startGuard 直接跳过，反代静默消失。这里加端口探测兜底：
 * 8788 能连上才认在岗；连不上（守护真死了/没起过）就重拉，宁可重复拉起。
 */
async function guardAlive(port) {
  try {
    const pid = Number(readFileSync(PIDFILE, 'utf8').trim())
    if (pidMatches(pid, 'guard.mjs') && await portOpen(port)) return true
    return false
  } catch {
    return false
  }
}

/** 拉守护进程：detached 脱离引擎进程组，引擎重启不影响它继续守着端口。 */
async function startGuard(port, logPath) {
  if (await guardAlive(port)) return

  let fd = 'ignore'
  try { fd = openSync(logPath, 'a') } catch { /* 无日志也能跑 */ }

  const env = {
    ...process.env,
    FREEPI_PLUGIN_DIR: HERE,
    FREEPI_PROXY_HOST: process.env.FREEPI_PROXY_HOST || '0.0.0.0',
    FREEPI_PROXY_PORT: String(port),
  }

  const child = spawn(process.execPath, [GUARD], {
    detached: true,
    windowsHide: true, // Windows：不要弹控制台黑窗
    stdio: ['ignore', fd, fd],
    env,
  })
  child.on('error', (e) => {
    // 以前 spawn 失败是静默的：守护没起来反代就永远缺位，横幅报「拒绝连接」。
    // 这里把失败写进 guard 日志和控制台，至少下次排查看得见。
    const line = `${new Date().toISOString()} guard spawn failed: ${e.message}\n`
    try { appendFileSync(GUARD_LOG, line); appendFileSync(logPath, line) } catch { /* 写不进就算了 */ }
    console.warn('dsh-freepi-lan: guard 启动失败：', e.message)
  })
  child.unref()
  try { writeFileSync(PIDFILE, String(child.pid), MODE_FILE) } catch { /* 记不下就下次重拉 */ }
}

/** 从 origin / referer / host 三个头里收集候选主机名，真实访问地址优先。 */
function candidateHosts(request) {
  const list = []
  const push = (raw) => {
    if (typeof raw !== 'string' || raw === '' || raw === 'null') return
    try {
      const host = new URL(raw).hostname
      if (host !== '' && !list.includes(host)) list.push(host)
    } catch { /* 不是合法 URL，换下一个 */ }
  }
  push(request?.headers?.get?.('origin'))
  push(request?.headers?.get?.('referer'))
  push(`http://${request?.headers?.get?.('host') ?? ''}`)
  return list
}

function isLoopback(host) {
  if (typeof host !== 'string') return false
  return host === 'localhost' || host === '::1' || /^127\./.test(host)
}

/** 记一行配对请求的头部摘要，方便下次直接看出地址是从哪来的。 */
function logPairing(line) {
  try { appendFileSync(PAIRING_LOG, `${new Date().toISOString()} ${line}\n`) } catch { /* 日志失败不影响功能 */ }
}

/** 包装 /freepi/pairing：gateway 用「当前访问主机 + 反代端口」，其余字段原样保留。 */
export function patchPairing(webServer, port) {
  const table = webServer?.exact
  const route = table?.get?.('/freepi/pairing')
  if (route === undefined || typeof route.resource !== 'function') return false
  if (route.resource[PATCHED] === true) return true

  const original = route.resource
  const wrapped = async (request, peer) => {
    let response
    try {
      response = await original(request, peer)
    } catch {
      return new Response(null, { status: 502, headers: { 'cache-control': 'no-store' } })
    }
    if (!(response instanceof Response) || !response.ok) return response
    const hosts = candidateHosts(request)
    // 优先用真实局域网地址（电脑侧）；只剩回环就用回环（本机用回环地址打开时），
    // 这样两端各自拿到「自己访问页面时用的那个主机名」，不用二选一。
    const host = hosts.find((item) => !isLoopback(item)) ?? hosts[0]
    logPairing(`hosts=[${hosts.join(',')}] -> ${host ?? '(keep configured gateway)'}`)
    if (host === undefined) return response
    let body
    try {
      body = await response.json()
    } catch {
      return response
    }
    const patchedBody = JSON.stringify({ ...body, gateway: `http://${host}:${port}` })
    const headers = new Headers(response.headers)
    headers.delete('content-length')
    return new Response(patchedBody, { status: response.status, headers })
  }
  wrapped[PATCHED] = true
  route.resource = wrapped
  return true
}

export const name = 'freepi-lan'
export const inject = ['webServer']

export async function apply(ctx, config = {}) {
  const port = Number(config.port ?? 8788)
  const logPath = String(config.log ?? PROXY_LOG)

  // 进入痕迹：apply 到底执行没有，引擎日志里一查便知（排障用）
  try { appendFileSync(GUARD_LOG, `${new Date().toISOString()} apply entered (pid=${process.pid})\n`) } catch { /* 写不进就算了 */ }

  try {
    await startGuard(port, logPath)
  } catch { /* 反代起不来也不该拖垮引擎 */ }

  // 自愈心跳：apply 一次性 spawn 在个别环境（proot 多 UID、市场重装后引擎状态
  // 怪异）里不可靠 —— 每 60 秒确认 guard 在岗（guardAlive 已含端口探测），
  // 不在就拉起。保证「装上、重启引擎，8788 必然起来」，不依赖一次性 spawn 的运气。
  const hb = setInterval(() => { startGuard(port, logPath).catch(() => {}) }, 60000)
  hb.unref?.()
  try { ctx.effect?.(() => () => clearInterval(hb), 'freepi-lan: guard heartbeat') } catch { /* 无 effect 就算了 */ }

  ctx.inject(['webServer', 'connection'], (web) => {
    try {
      // 同源额度路由：宿主页面直接 fetch /freepi-lan/quota 与 /freepi-lan/models，
      // 反代用 sessions.json 里的会话令牌替它问上游，浏览器不接触令牌，也无跨域问题。
      const UPSTREAM = String(process.env.FREEPI_UPSTREAM || 'https://api.freepi.ai').replace(/\/+$/, '')
      const relay = async (upstreamPath) => {
        let sessions = {}
        try { sessions = JSON.parse(readFileSync(SESSION_STORE, 'utf8')) } catch { /* 还没登录 */ }
        const entry = Object.entries(sessions).find(([, s]) => s?.token)
        if (!entry) {
          return new Response(JSON.stringify({ ok: false, error: 'not-signed-in' }), {
            status: 401, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
          })
        }
        const [, session] = entry
        try {
          const res = await fetch(UPSTREAM + upstreamPath, {
            headers: {
              authorization: `Bearer ${session.token}`,
              'x-freepi-client': 'dsh',
              'x-freepi-client-version': '0.1.0-beta.3',
            },
          })
          const body = await res.json().catch(() => ({}))
          return new Response(JSON.stringify(body), {
            status: res.status,
            headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
          })
        } catch {
          return new Response(JSON.stringify({ ok: false, error: 'upstream-unreachable' }), {
            status: 502, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
          })
        }
      }
      web.effect(() => web.webServer.register({
        kind: 'exact', path: '/freepi-lan/state',
        resource: async (request, peer) => {
          const refused = peer === undefined ? web.connection.requestRejection(request) : undefined
          if (refused !== undefined) return new Response(null, { status: refused, headers: { 'cache-control': 'no-store' } })
          // 反代记录的「最后一次模型调用」：浮动角标据此判断显示时机
          try {
            const state = JSON.parse(readFileSync(join(HERE, 'state.json'), 'utf8'))
            return new Response(JSON.stringify({ model: state.model ?? null, at: state.at ?? 0 }), {
              headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
            })
          } catch {
            return new Response(JSON.stringify({ model: null, at: 0 }), {
              headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
            })
          }
        },
      }), 'freepi-lan: state route')
      web.effect(() => web.webServer.register({
        kind: 'exact', path: '/freepi-lan/models',
        resource: async (request, peer) => {
          const refused = peer === undefined ? web.connection.requestRejection(request) : undefined
          if (refused !== undefined) return new Response(null, { status: refused, headers: { 'cache-control': 'no-store' } })
          return relay('/client-version')
        },
      }), 'freepi-lan: models route')
      web.effect(() => web.webServer.register({
        kind: 'exact', path: '/freepi-lan/quota',
        resource: async (request, peer) => {
          const refused = peer === undefined ? web.connection.requestRejection(request) : undefined
          if (refused !== undefined) return new Response(null, { status: refused, headers: { 'cache-control': 'no-store' } })
          return relay('/me/stats')
        },
      }), 'freepi-lan: quota route')

      // 多用户管理（v0.4.0）：配置页经这些同源路由操作反代的 /__fp-users 端点，
      // 浏览器只跟 dsh 同源通信，令牌不出反代进程。
      // v0.4.4：修 —— 之前直接把宿主同源路径（/freepi-lan/users*）拼到反代基址上，
      // 反代只认 /__fp-users*，于是每次都被转发上游吃 404，配置页表现为
      // 「Failed to fetch」。这里做一次路径映射再发。
      const PROXY_API = `http://127.0.0.1:${port}`
      const toProxyPath = (p) => p.replace(/^\/freepi-lan\/users/, '/__fp-users')
      const usersApi = async (path, init) => {
        try {
          const res = await fetch(PROXY_API + toProxyPath(path), {
            ...init,
            headers: { 'content-type': 'application/json', ...(init?.headers || {}) },
          })
          return new Response(await res.text(), {
            status: res.status,
            headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
          })
        } catch {
          return new Response(JSON.stringify({ ok: false, error: 'proxy-unreachable' }), {
            status: 502, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
          })
        }
      }
      const usersRoute = (path, method) => web.effect(() => web.webServer.register({
        kind: 'exact', path,
        // v0.4.11：改 handler 注册（不再是 resource）。根因（2026-12-17 宿主源码坐实）：
        // dsh-host-webserver 的 serveResource 只放行 GET/HEAD，POST 在到达插件前
        // 就被 WebServer 以 405 拦掉——resource 路由的 POST 永远到不了这里。
        // 另：requestRejection 在桌面引擎 0.3.0-rc.2 已被官方移除（升级指南
        // v0.2.2-rc.2 明确列出），旧调用是死代码。改用 handler + auth:'required'：
        // 认证统一由 WebServer 的 webserver/authorize bail 完成（桌面 cookie 与
        // 网页 cookie 走同一套 connection.authentication），POST 直达 usersApi。
        // 写操作响应只有状态 JSON、不含任何 FreePi 令牌，放行无泄露面。
        auth: 'required',
        handler: async (req, res, peer) => {
          if (peer === undefined) { res.writeHead(401, { 'cache-control': 'no-store' }); res.end(); return }
          let body
          if (method === 'POST') {
            const chunks = []
            for await (const chunk of req) chunks.push(chunk)
            body = Buffer.concat(chunks)
          }
          const result = await usersApi(path, { method, body: body && body.length ? body : undefined })
          res.writeHead(result.status, Object.fromEntries(result.headers))
          if (result.body) { for await (const chunk of result.body) res.write(chunk) }
          res.end()
        },
      }), `freepi-lan: ${path} route`)
      usersRoute('/freepi-lan/users', 'GET')
      usersRoute('/freepi-lan/users/switch', 'POST')
      usersRoute('/freepi-lan/users/clear-active', 'POST')
      usersRoute('/freepi-lan/users/remove', 'POST')
      usersRoute('/freepi-lan/users/threshold', 'POST')
      usersRoute('/freepi-lan/users/export', 'GET')
      usersRoute('/freepi-lan/users/import', 'POST')

      // FreePi 插件在它自己的 apply 里注册路由，先后顺序不保证，所以轮询到它出现为止。
      const timer = setInterval(() => {
        try {
          if (patchPairing(web.webServer, port)) clearInterval(timer)
        } catch { /* 结构不符就继续等 */ }
      }, 200)
      const giveUp = setTimeout(() => clearInterval(timer), 60_000)
      web.effect(() => () => {
        clearInterval(timer)
        clearTimeout(giveUp)
      })
    } catch { /* 拿不到 webServer 就只保留反代，横幅仍走配置里的固定地址 */ }
  })
}
