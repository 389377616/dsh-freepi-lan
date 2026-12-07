#!/usr/bin/env node
// 查看 FreePi 今日额度与累计用量。
// 用法：node usage.mjs  [--json]
import { readFileSync } from 'node:fs'

import { SESSION_STORE } from './paths.mjs'

const STORE = process.env.FREEPI_PROXY_STORE || SESSION_STORE
const BASE = process.env.FREEPI_BASE || 'http://127.0.0.1:8788'

let store
try {
  store = JSON.parse(readFileSync(STORE, 'utf8'))
} catch {
  console.error('还没有登录记录，先在网页版横幅里登录一次。')
  process.exit(1)
}

const entries = Object.entries(store).filter(([, v]) => v?.token)
if (entries.length === 0) {
  console.error('还没有登录令牌，先在网页版横幅里登录一次。')
  process.exit(1)
}

const [, record] = entries.sort((a, b) => (b[1].at || 0) - (a[1].at || 0))[0]
const token = record.token

const res = await fetch(`${BASE}/me/stats`, { headers: { authorization: `Bearer ${token}` } })
if (!res.ok) {
  console.error(`查询失败 HTTP ${res.status}`)
  process.exit(1)
}
const d = await res.json()

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(d, null, 2))
  process.exit(0)
}

const n = (v) => (typeof v === 'number' ? v.toLocaleString('en-US') : String(v ?? '-'))
const refill = d.refill_at ? new Date(d.refill_at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) : '-'
const left = d.remaining_credits_today ?? 0
const total = d.allowance_credits ?? 0
const pct = total > 0 ? Math.round((left / total) * 100) : 0
const barLen = 20
const filled = Math.round((pct / 100) * barLen)

console.log(`FreePi 账号 ${d.handle ?? '-'}  (${d.tier ?? '-'})`)
console.log()
console.log(`今日额度  ${n(left)} / ${n(total)} credits  剩余 ${pct}%`)
console.log(`          [${'#'.repeat(filled)}${'.'.repeat(barLen - filled)}]`)
console.log(`今日花费  $${d.spent_usd_today ?? 0}   剩余 $${d.remaining_usd_today ?? 0}`)
console.log(`今日请求  ${n(d.request_count_today)} 次   prompt ${n(d.prompt_tokens_today)} tok / completion ${n(d.completion_tokens_today)} tok`)
console.log(`重置时间  ${refill}`)
console.log()
const life = d.lifetime || {}
console.log(`累计花费  $${Number(life.spent_usd || 0).toFixed(4)}   请求 ${n(life.request_count)} 次`)
console.log(`累计 token prompt ${n(life.prompt_tokens)} / completion ${n(life.completion_tokens)}`)
if (d.bonus_credits) console.log(`\n赠送额度  ${n(d.bonus_credits)} credits（钱包 ${n(d.bonus_wallet_credits)}）`)
if (d.premium_credits) console.log(`高级额度  ${n(d.premium_credits)} credits`)
