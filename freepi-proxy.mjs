// FreePi 横幅旁路代理（dsh-freepi-lan 插件用）
//
//  1. 放宽上游 CSP 的 frame-ancestors，让局域网 IP 打开的 dsh 页面能嵌入横幅。
//  2. 记住这台设备上 FreePi 登录得到的会话令牌（按 install_id），
//     另一端（手机 / 电脑）打开横幅时自动带上，不用两边各登一次。
//  3. 令牌落在本机 0600 文件里，只有知道 install_id 的页面请求才会被注入。
import http from 'node:http'
import https from 'node:https'
import { readFileSync, writeFileSync } from 'node:fs'
import { SESSION_STORE } from './paths.mjs'

// Windows 上 mode 参数被忽略（不是错误），显式传 undefined 更干净
const FILE_MODE = process.platform === 'win32' ? undefined : { mode: 0o600 }

const UPSTREAM = process.env.FREEPI_UPSTREAM || 'https://api.freepi.ai'
const PORT = Number(process.env.FREEPI_PROXY_PORT || 8788)
const HOST = process.env.FREEPI_PROXY_HOST || '127.0.0.1'
const STORE = process.env.FREEPI_PROXY_STORE || SESSION_STORE
const upstream = new URL(UPSTREAM)
const logOn = process.env.FREEPI_PROXY_LOG !== '0'
const CSP = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src https: data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors *"

let sessions = {}
try {
  sessions = JSON.parse(readFileSync(STORE, 'utf8'))
} catch { /* 首次运行 */ }

const save = () => {
  try { writeFileSync(STORE, JSON.stringify(sessions), FILE_MODE) } catch { /* 只留内存 */ }
}

function remember(installId, token, handle) {
  if (!installId || !token) return
  const prior = sessions[installId] || {}
  if (prior.token === token && (handle === undefined || prior.handle === handle)) return
  sessions[installId] = { token, handle: handle ?? prior.handle, at: Date.now() }
  save()
  if (logOn) console.log(new Date().toISOString(), 'session saved', installId.slice(0, 8))
}

function forget(installId) {
  if (installId && sessions[installId]) {
    delete sessions[installId]
    save()
    if (logOn) console.log(new Date().toISOString(), 'session cleared', installId.slice(0, 8))
  }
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
  if (logOn) console.log(new Date().toISOString(), req.method, req.url, req.headers.host || '')
  const started = Date.now()

  const body = await readBody(req)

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
  if (url.pathname === '/dsh/frame') delete headers['accept-encoding'] // 要改写 HTML，必须明文
  if (body) headers['content-length'] = String(body.length)

  const out = https.request(
    {
      host: upstream.hostname,
      port: upstream.port || 443,
      path: target.pathname + target.search,
      method: req.method,
      headers,
      servername: upstream.hostname,
    },
    (up) => {
      const copy = { ...up.headers }
      delete copy['content-security-policy']
      delete copy['content-security-policy-report-only']
      delete copy['strict-transport-security']
      delete copy['alt-svc']
      copy['content-security-policy'] = CSP

      const isFrameHtml = url.pathname === '/dsh/frame' && String(up.headers['content-type'] || '').includes('text/html')
      const shared = isFrameHtml ? sessions[queryId] : null
      if (!isFrameHtml) {
        res.writeHead(up.statusCode || 502, copy)
        up.pipe(res)
        return
      }

      const parts = []
      up.on('data', (chunk) => parts.push(chunk))
      up.on('end', () => {
        let html = Buffer.concat(parts).toString('utf8')
        let boot = ''
        if (shared) {
          boot += `<script>try{localStorage.setItem('fp_session',${JSON.stringify(shared.token)})` +
            (shared.handle ? `;localStorage.setItem('fp_handle',${JSON.stringify(shared.handle)})` : '') +
            '}catch(e){}</script>\n'
        }
        // 额度角标：原地补在账号区后面，显示「handle 剩余 30%」
        if (badgeJs) boot += `<script src="${BADGE_PATH}"></script>\n`
        html = html.includes('src="frame.js"')
          ? html.replace('<script type="module" src="frame.js">', boot + '<script type="module" src="frame.js">')
          : html.replace('</body>', boot + '</body>')
        delete copy['content-length']
        delete copy['content-encoding']
        res.writeHead(up.statusCode || 502, copy)
        res.end(html)
        if (logOn) console.log('  frame html: session=' + (shared ? 'yes' : 'no') + ' badge=' + (badgeJs ? 'yes' : 'no'))
      })
      up.on('error', () => {
        if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('freepi-proxy upstream error\n')
      })
    },
  )

  out.on('error', (err) => {
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('freepi-proxy upstream error: ' + err.message + '\n')
  })
  if (body) out.end(body)
  else out.end()
})

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') { console.log(`freepi-proxy: ${HOST}:${PORT} already in use`); process.exit(0) }
  console.error('freepi-proxy:', error.message)
  process.exit(1)
})

server.listen(PORT, HOST, () => {
  console.log(`freepi-proxy: http://${HOST}:${PORT} -> ${UPSTREAM}`)
})
