// FreePi 横幅额度角标：在横幅账号区显示「alice 剩余 30%」，
// 并用 tooltip 补上真实消耗（请求数 / tokens / credits / 重置时刻）。
// 由 freepi-proxy.mjs 注入 /dsh/frame 页面，与跨端会话注入共用同一个钩子。
//
// 布局：横幅原本一行 `alice · Buy credits · Sign out`。
// 这里把角标插在账号名后面，并让操作区整行换到第二行：
//   alice 剩余 100%
//   · Buy credits · Sign out
(function () {
  'use strict'
  if (window.__fpQuotaBadge) return
  window.__fpQuotaBadge = true

  var BASE = location.origin
  var BADGE_ID = 'fp-quota-badge'
  var STYLE_ID = 'fp-quota-badge-style'
  var current = { text: '', tone: 'ok', tip: '' }
  var last = null        // 上一次拿到的 stats，用于 tooltip 与新鲜度判断

  function token() {
    try { return localStorage.getItem('fp_session') || '' } catch (e) { return '' }
  }

  // 只注入一次：让 .account 可换行，操作区独占第二行
  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return
    var s = document.createElement('style')
    s.id = STYLE_ID
    // 原本 .account 是单行 flex（max-width:70%）。这里放开宽度允许换行，
    // 让操作区（· Buy credits · Sign out）整块落到第二行；
    // 角标 flex:none 保证不被账号名的 overflow:hidden 挤压掉。
    s.textContent =
      '.account{flex-wrap:wrap!important;max-width:100%!important;row-gap:.15em}' +
      '.account>.accountActions{flex-basis:100%!important;flex:none!important}' +
      '.account>#' + BADGE_ID + '{flex:none;margin-left:.4em;white-space:nowrap;font-variant-numeric:tabular-nums}'
    ;(document.head || document.documentElement).appendChild(s)
  }

  function mount(text, tone, tip) {
    current = { text: text, tone: tone, tip: tip || '' }
    var row = document.querySelector('.account')
    if (!row) return // 账号区还没画出来，等下一次 MutationObserver
    ensureStyle()

    var anchor = row.firstElementChild // 账号名所在的 span
    var badge = document.getElementById(BADGE_ID)
    var placedRight = badge && badge.parentNode === row &&
      (!anchor || badge.previousElementSibling === anchor)
    if (!placedRight) {
      if (badge) badge.remove()
      badge = document.createElement('span')
      badge.id = BADGE_ID
      if (anchor && anchor.nextSibling) row.insertBefore(badge, anchor.nextSibling)
      else row.appendChild(badge)
    }
    if (badge.textContent !== text) badge.textContent = text
    if (badge.title !== current.tip) badge.title = current.tip
    badge.style.color = tone === 'bad' ? '#d33' : tone === 'warn' ? '#c80' : 'inherit'
    badge.style.opacity = tone === 'mute' ? '0.6' : '1'
  }

  function kfmt(n) {
    if (typeof n !== 'number' || !isFinite(n)) return '—'
    if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M'
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K'
    return String(n)
  }

  // refill_at 是 UTC，按手机时区显示成「08:00 重置」
  function refillText(iso) {
    if (typeof iso !== 'string') return ''
    var d = new Date(iso)
    if (isNaN(d.getTime())) return ''
    var hh = String(d.getHours()).padStart(2, '0')
    var mm = String(d.getMinutes()).padStart(2, '0')
    return hh + ':' + mm + ' 重置'
  }

  function tick() {
    var t = token()
    if (!t) { mount('', 'mute', ''); return }
    fetch(BASE + '/me/stats', { headers: { authorization: 'Bearer ' + t }, cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : Promise.reject(r.status) })
      .then(function (d) {
        last = d

        // remaining_credits_today / allowance_credits 是「每日发放池」，不随请求扣减，
        // 拿它算百分比永远是 100%。真正的余额要用「总额 − 已用」：
        //   单价   = cap_usd_today / allowance_credits
        //   总额   = (allowance_credits + bonus_credits) × 单价
        //   已用   = spent_usd_today（上游结算值）
        // 但上游结算严重滞后（实测今日 760 万 tokens 才记 $0.00001），
        // 所以同时按终身均价折算今日 tokens 作为实时估算，两者取大，只高不低。
        var al = d.allowance_credits
        var bn = d.bonus_credits || 0
        var cap = d.cap_usd_today
        var unit = (typeof al === 'number' && al > 0 && typeof cap === 'number') ? cap / al : 0
        var totalUsd = unit > 0 ? (al + bn) * unit : 0

        var settled = typeof d.spent_usd_today === 'number' ? d.spent_usd_today : 0
        var life = d.lifetime || {}
        var lifeTok = (life.prompt_tokens || 0) + (life.completion_tokens || 0)
        var todayTok = (d.prompt_tokens_today || 0) + (d.completion_tokens_today || 0)
        var est = 0
        if (lifeTok > 0 && life.spent_usd > 0 && todayTok > 0) {
          est = todayTok * (life.spent_usd / lifeTok)
        }
        var used = Math.max(settled, est)
        var leftUsd = totalUsd > 0 ? Math.max(0, totalUsd - used) : 0
        var leftCredits = unit > 0 ? leftUsd / unit : 0

        // tooltip：把推算过程摊开，方便自己核对
        var bits = []
        bits.push('总额 ' + (al + bn) + ' credits / $' + totalUsd.toFixed(4))
        if (typeof d.request_count_today === 'number') bits.push('今日 ' + d.request_count_today + ' 次')
        if (todayTok > 0) {
          bits.push('↑' + kfmt(d.prompt_tokens_today) + ' ↓' + kfmt(d.completion_tokens_today))
        }
        bits.push('已用≈' + Math.round(used / (unit || 1)) + ' credits ($' + used.toFixed(5) + (est > settled ? ' 按token估' : ' 上游结算') + ')')
        bits.push('余额≈' + Math.round(leftCredits) + ' credits')
        var rf = refillText(d.refill_at)
        if (rf) bits.push(rf)
        var tip = bits.join(' · ')

        if (!(totalUsd > 0)) { mount('额度未知', 'mute', tip); return }

        var pct = Math.max(0, Math.min(100, Math.round((leftUsd / totalUsd) * 100)))
        var text
        if (leftUsd <= 0) { text = '已余额不足'; mount(text, 'bad', tip) }
        else if (pct <= 10) { text = '剩余 ' + pct + '% · 即将用尽'; mount(text, 'bad', tip) }
        else if (pct <= 30) { text = '剩余 ' + pct + '%'; mount(text, 'warn', tip) }
        else { text = '剩余 ' + pct + '%'; mount(text, 'ok', tip) }
        document.title = (leftUsd <= 0 ? '!' : '') + 'FreePi ' + pct + '%'
      })
      .catch(function () { /* 网络抖动就下一轮再试 */ })
  }

  function boot() {
    if (!token()) return void setTimeout(boot, 1500) // 还没登录，等会话注入完成
    tick()
    // 30 秒一轮；另外横幅重新变得可见时立刻补一次，避免看到过期数字
    setInterval(tick, 30000)
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') tick()
    })
    window.addEventListener('focus', tick)
    // 横幅每次心跳都会重建账号区，节点被换掉就补挂回去
    new MutationObserver(function () {
      if (current.text && document.querySelector('.account')) {
        var row = document.querySelector('.account')
        var b = document.getElementById(BADGE_ID)
        var anchor = row.firstElementChild
        var placedRight = b && b.parentNode === row &&
          (!anchor || b.previousElementSibling === anchor)
        if (!placedRight) mount(current.text, current.tone, current.tip)
      }
    }).observe(document.body, { childList: true, subtree: true })
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot)
  else boot()
})()
