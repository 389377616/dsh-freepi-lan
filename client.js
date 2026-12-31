// dsh-freepi-lan 浏览器半身（v0.4.0）：
//   1. 登录后自动折叠 FreePi 横幅（折叠方式与 0.3.x 一致）。
//   2. 额度读数显示在「模型选择器旁边」：观察到选择器 trigger 里的
//      span[data-model-id] 变成 FreePi 模型（provider id 为 freepi，或模型 id
//      命中 FreePi 目录）时，把「FreePi 剩余 N%」胶囊直接插到选择器按钮
//      旁边（纯 DOM 注入，与 frame 内 badge.js 同款模式，不走 React 槽位）；
//      切到其他模型即移除。
//   3. 多用户配置页（v0.4.0）：设置里注册「FreePi 多用户」分区——列出已登录
//      的 FreePi 账号（handle + 剩余额度），支持切换活动用户、新增用户
//      （清空当前令牌 → 横幅回登录页 → 登录第二个账号）、删除用户、
//      低额度自动切换阈值。
// 与服务器半身的约定：
//   同源路由 /freepi-lan/quota 与 /freepi-lan/users* 由插件 host 半边注册，
//   用反代存的会话令牌替浏览器问上游，浏览器不接触令牌。
window.__ModuleLoader__.load({
  id: "dsh-freepi-lan",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;

    const KEY = "fp_hide_banner";
    const MSG = "freepi:lan-signed-in";
    const ATTR = "data-fp-lan-hidden";
    const PILL_ID = "fp-lan-quota-pill";

    // ── 导出必须最先赋值：factory 里任何后续代码抛异常都不能影响
    //    宿主对插件模块的加载（设置页注册是硬需求，横幅/胶囊是增强）。
    module.exports = {
      name: "dsh-freepi-lan",
      inject: ["slots"],
      apply: function (ctx) {
        try {
          const react = require("react")
          ctx.slots.inject("settings.section", () =>
            ctx.slots.register(
              {
                name: "settings.section",
                id: "freepi-lan",
                order: 60,
                label: () => "FreePi 多用户",
              },
              () => react.createElement(UsersPanel),
            ),
          )
        } catch (e) { /* 宿主无 slots 就只保留横幅/胶囊功能 */ }
      },
    };

    // ── 额度胶囊（模型选择器旁边，仅选中 FreePi 模型时出现） ─────────────

    let models = [];

    function loadModels() {
      try {
        fetch("/freepi-lan/models", { cache: "no-store" })
          .then((r) => (r.ok ? r.json() : Promise.reject()))
          .then((data) => {
            const ids = Array.isArray(data.models) ? data.models.map((m) => String(m?.id ?? "")).filter(Boolean) : []
            models = [...new Set([...ids, "freepi"])]
          })
          .catch(() => { /* 拿不到目录就退化为只认 provider 'freepi' */ })
      } catch { /* 忽略 */ }
    }

    function isFreepiModel(model) {
      if (typeof model !== "string" || !model) return false
      if (models.length) return models.some((m) => model === m || model.startsWith(m + "/") || model.includes(m))
      return /freepi/i.test(model)
    }

    function isFreepiSelection(provider, model) {
      return /freepi/i.test(provider || "") || isFreepiModel(model)
    }

    function fmtCredits(n) {
      if (typeof n !== "number" || !isFinite(n)) return "—";
      if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
      if (n >= 1e3) return (n / 1e3).toFixed(1) + "K";
      return String(Math.round(n));
    }

    /** 与 frame 内 badge.js 同一套推算：单价 = cap÷allowance，总额 = (allowance+bonus)×单价，
     *  已用 = max(结算, 今日 token × 终身均价)，余额 = 总额 − 已用。字段名与上游 /me/stats 对齐。 */
    function quotaInfo(d) {
      if (!d || typeof d !== "object") return null
      var al = d.allowance_credits
      var bn = d.bonus_credits || 0
      var cap = d.cap_usd_today
      var unit = (typeof al === "number" && al > 0 && typeof cap === "number") ? cap / al : 0
      var totalUsd = unit > 0 ? (al + bn) * unit : 0
      var settled = typeof d.spent_usd_today === "number" ? d.spent_usd_today : 0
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
      var pct = totalUsd > 0 ? Math.max(0, Math.min(100, Math.round((leftUsd / totalUsd) * 100))) : null
      var bits = ["总额 " + (al + bn) + " credits / $" + totalUsd.toFixed(4)]
      if (typeof d.request_count_today === "number") bits.push("今日 " + d.request_count_today + " 次")
      if (todayTok > 0) bits.push("↑" + fmtCredits(d.prompt_tokens_today) + " ↓" + fmtCredits(d.completion_tokens_today))
      bits.push("已用≈" + Math.round(used / (unit || 1)) + " credits ($" + used.toFixed(5) + (est > settled ? " 按token估" : " 上游结算") + ")")
      bits.push("余额≈" + Math.round(leftCredits) + " credits")
      if (d.refill_at) {
        var rf = new Date(d.refill_at)
        if (!isNaN(rf)) bits.push("北京 " + rf.toLocaleDateString("zh-CN") + " " + rf.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }) + " 重置")
      }
      return { pct, color: pct === null ? "" : pct <= 10 ? "#c62828" : pct <= 30 ? "#b26a00" : "#2e7d32", tip: bits.join("\n") }
    }

    let pills = new Map() // root 容器 -> 胶囊元素（每个对话窗口各一枚）
    let quota = null
    let quotaTimer = 0

    function ensurePill(row, modelSelectRoot) {
      let p = pills.get(row)
      if (!p || !p.isConnected) {
        // v0.4.22：按行去重——同一行已有一枚胶囊（哪怕是另一个模块实例或
        // 另一个选择器根创建的）就复用，不新建。修复「对话框上额度胶囊出现两枚」：
        // 升级/重启后模块可能双实例化，或一行里匹配到两个选择器根。
        const existing = row.querySelector("#" + PILL_ID)
        if (existing) { pills.set(row, existing); return existing }
        p = document.createElement("span")
        p.id = PILL_ID
        p.style.cssText =
          "display:inline-flex;align-items:center;font-size:12px;line-height:20px;" +
          "padding:1px 8px;border-radius:999px;white-space:nowrap;margin:0 6px 0 0;" +
          "border:1px solid #2e7d32;color:#2e7d32;background:transparent;" +
          "cursor:default;user-select:none"
        // 插到 ModelSelect 根容器的父行（composer 横向 flex 行）里、
        // ModelSelect 之前 —— 胶囊位于整个模型选择器的左边（与 dsh-model
        // 的提示同处一行）。插进 ModelSelect 自身容器会跑到按钮上边。
        row.insertBefore(p, modelSelectRoot)
        pills.set(row, p)
      }
      return p
    }

    function renderPill(p) {
      const q = quota
      if (!q) return
      let text, color, border
      if (q.pct === null) {
        text = "FreePi 额度未知"; color = "#999"; border = "#999"
      } else {
        text = `FreePi 剩余 ${q.pct}%`; color = q.color; border = q.color
      }
      // 赋值前必须比对：textContent/style 赋值即使值相同也会产生 DOM 变更，
      // 在 observer 回调里会造成自激循环（曾导致整个界面卡死）。
      if (p.textContent !== text) p.textContent = text
      if (p.style.color !== color) p.style.color = color
      if (p.style.borderColor !== border) p.style.borderColor = border
      if (p.title !== q.tip) p.title = q.tip
    }

    function refreshQuota() {
      fetch("/freepi-lan/quota", { cache: "no-store" })
        .then((r) => (r.status === 401 || !r.ok ? Promise.reject() : r.json()))
        .then((d) => { quota = quotaInfo(d); for (const p of pills.values()) renderPill(p) })
        .catch(() => { /* 未登录/网络抖动：保留旧值 */ })
    }

    /** 主循环：读 DOM 选中的模型 → freepi 的窗口各插一枚胶囊，否则移除。
     *  每个对话窗口的选择器独立判断，切走即消失。 */
    function sync() {
      try {
        const spans = document.querySelectorAll('button[aria-haspopup="menu"] span[data-model-id]')
        const seen = new Set()
        for (const span of spans) {
          const modelSelectRoot = span.closest("button")?.parentElement
          const row = modelSelectRoot?.parentElement
          if (!row || seen.has(modelSelectRoot)) continue
          seen.add(modelSelectRoot)
          const provider = String(span.getAttribute("data-provider-id") || "")
          const model = String(span.getAttribute("data-model-id") || "")
          if (isFreepiSelection(provider, model)) {
            ensurePill(row, modelSelectRoot)
          } else {
            const p = pills.get(row)
            if (p) { p.remove(); pills.delete(row) }
          }
        }
        // 卡片被卸载的 root：清掉残留
        for (const [r, p] of pills) {
          if (!r.isConnected) { p.remove(); pills.delete(r) }
        }
        if (pills.size && !quotaTimer) {
          void refreshQuota()
          quotaTimer = setInterval(refreshQuota, 60000)
        } else if (!pills.size && quotaTimer) {
          clearInterval(quotaTimer); quotaTimer = 0
        }
        for (const p of pills.values()) renderPill(p)
      } catch { /* 忽略单次抖动 */ }
    }

    /** 按 signedIn 折叠/恢复横幅，并持久化记忆。 */
    function applyHide(signedIn) {
      if (signedIn) {
        try { localStorage.setItem(KEY, "1") } catch (e) { /* 隐私模式等，忽略 */ }
        document.documentElement.setAttribute(ATTR, "");
      } else {
        try { localStorage.removeItem(KEY) } catch (e) { /* 忽略 */ }
        document.documentElement.removeAttribute(ATTR);
      }
    }

    /** 开机记忆：上次登录过就直接折叠，避免每次打开都闪一下横幅。 */
    function applyRemembered() {
      let remembered = false;
      try { remembered = localStorage.getItem(KEY) === "1" } catch (e) { /* 忽略 */ }
      if (remembered) document.documentElement.setAttribute(ATTR, "");
    }

    function onMessage(event) {
      if (!event || !event.data || event.data.type !== MSG) return;
      applyHide(event.data.signedIn === true);
    }

    // ── 多用户（v0.4.0）：活动用户变化时重载横幅，让它换用新令牌 ──────────

    /** 横幅 iframe：官方容器是 #freepi-bar 或 [data-freepi-dock]。
     *  v0.4.29：新版桌面壳会把横幅渲染进 open shadow root，顶层 querySelectorAll
     *  看不见里面的 iframe——表现是「新增用户」清了会话但横幅永远不重载，旧 iframe
     *  拿着已清空的令牌继续心跳（被墓碑拦下）。顶层选择器落空时深入 shadowRoot 递归搜：
     *  src 带 8788/freepi 的 iframe 只有横幅一个，不会误伤。 */
    function bannerIframes() {
      const pat = /8788|freepi/i
      const holders = document.querySelectorAll("#freepi-bar iframe, [data-freepi-dock] iframe")
      const top = [...holders].filter((f) => f.src && pat.test(f.src))
      if (top.length) return top
      const out = []
      const walk = (root) => {
        for (const f of root.querySelectorAll("iframe")) if (f.src && pat.test(f.src)) out.push(f)
        for (const el of root.querySelectorAll("*")) if (el.shadowRoot) walk(el.shadowRoot)
      }
      walk(document)
      return out
    }

    let lastActive = null
    /** 重载横幅 iframe：让横幅换用新令牌 / 回到登录页。 */
    function reloadBanners() {
      for (const f of bannerIframes()) {
        try { f.contentWindow?.location?.reload() } catch { /* 跨源就算了 */ }
        try { f.src = f.src } catch { /* 触发重载的兜底 */ }
      }
    }
    async function pollUsers() {
      try {
        // v0.4.6：原来直连跨源反代，被页面 CSP connect-src 'self' 拦掉——
        // 活动用户变化检测从来没生效过，「新增用户」清空会话后横幅不重载，
        // 旧横幅拿着旧令牌继续心跳，几秒内把会话重新认领回来（表现就是
        // 「点了没反应」）。改同源优先，失败才降级反代直连。
        // v0.4.29：同源路由没注册时返回 401/403/404——那不是 reject，
        // .catch 兜底永远不触发，active 变化检测一直是瞎的。改成任何 !r.ok
        // 都降级反代直连；且 active 轮询提到 3 秒（原 30 秒），「新增用户」
        // 清空会话后横幅几秒内就重载回登录页，不用等半分钟。
        let r = await fetch(USERS_API, { cache: "no-store" })
        if (!r.ok) r = await fetch(PROXY_BASE + '/__fp-users', { cache: "no-store" })
        if (!r.ok) return
        const d = await r.json()
        const active = d.active ?? null
        if (active !== lastActive) {
          const first = lastActive !== null // 首次只记录不动作，避免开机就刷一次横幅
          lastActive = active
          if (!first) {
            reloadBanners()
          }
        }
      } catch { /* 反代没起就跳过 */ }
    }

    // ── 多用户配置页（设置 → FreePi 多用户） ─────────────────────────────

    // 同源路由（CSP connect-src 'self' 只放行同源；直连反代会被页面 CSP 拦掉）。
    // v0.4.3：同源失败（如个别实例没注册上路由）时再试反代直连兜底。
    const PROXY_BASE = `http://${location.hostname || '127.0.0.1'}:8788`
    const USERS_API = "/freepi-lan/users"
    const USERS_API_FALLBACK = PROXY_BASE + "/__fp-users"
    const pctColor = (pct) => (pct === null ? "#999" : pct <= 10 ? "#c62828" : pct <= 30 ? "#b26a00" : "#2e7d32")

    function UsersPanel() {
      const react = require("react")
      const [data, setData] = react.useState(null)
      const [busy, setBusy] = react.useState(false)
      const [err, setErr] = react.useState("")
      // v0.4.8：成功/失败分开——原来成功提示也走 err 槽（琥珀色），
      // 用户分不清「执行了」还是「失败了」。成功绿色、失败琥珀色。
      const [ok, setOk] = react.useState("")
      // v0.4.28：导入改面板内联输入框。原来用 window.prompt() 取码，而 Electron
      // 渲染进程从设计上不支持 prompt（永远返回 null 并打一条告警），桌面端点
      // 「导入用户池」就直接命中 `if (!code) return`，静默返回——表现就是点了没反应。
      const [importOpen, setImportOpen] = react.useState(false)
      const [importText, setImportText] = react.useState("")
      const load = react.useCallback(() => {
        setErr("")
        setOk("")
        fetch(USERS_API, { cache: "no-store" })
          .then((r) => (r.ok ? r.json() : Promise.reject(new Error("HTTP " + r.status))))
          .then(setData)
          .catch(() => fetch(USERS_API_FALLBACK, { cache: "no-store" })
            .then((r) => (r.ok ? r.json() : Promise.reject(new Error("HTTP " + r.status))))
            .then(setData)
            .catch((e) => setErr(String(e.message || e))))
      }, [])
      react.useEffect(() => {
        load()
        const t = setInterval(load, 30000)
        return () => clearInterval(t)
      }, [load])

      // v0.4.9：post 不再无脑 r.json()——401/502 的响应体不是 JSON，解析抛异常会把
      // act() 直接打进 catch，导致「同源路由失败 → 反代直连兜底」永远到不了，
      // 提示又被 load() 清空，表现为「点了没反应」。非 2xx 一律转 {ok:false}。
      const post = (url, body) =>
        fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body || {}),
          cache: "no-store",
        }).then(async (r) => {
          if (!r.ok) return { ok: false, status: r.status, error: "HTTP " + r.status }
          try { const j = await r.json(); return j && typeof j === "object" ? j : { ok: true } }
          catch { return { ok: true } } // 2xx 但非 JSON，按成功处理
        }).catch((e) => ({ ok: false, status: 0, error: String((e && e.message) || e) }))

      const act = async (path, body, note) => {
        setBusy(true); setErr("")
        setOk("")
        let res = null
        let failed = false
        // v0.4.9：同源失败（401/404/网络错误）都落到反代直连兜底；
        // 两条都不通才报错。reloadBanners 隔离异常，不吞结果提示。
        const attempt = async (url) => {
          const r = await post(url, body)
          if (r?.ok !== false && /clear-active|switch/.test(path)) {
            try { reloadBanners() } catch { /* 横幅异常不影响结果提示 */ }
          }
          return r
        }
        try {
          res = await attempt(path)
          if (res?.ok === false) {
            // 同源路由没注册（个别实例）时走反代直连兜底。
            // v0.4.4：原来映射成 /__fp（真名 /__fp-users），且调用方传进来的可能是
            // 已含 PROXY_BASE 的绝对 URL，再拼一次就成了无效地址。
            const fb = /^https?:\/\//i.test(path)
              ? path
              : PROXY_BASE + path.replace(/^\/freepi-lan\/users/, "/__fp-users")
            res = await attempt(fb)
          }
        } catch (e) { failed = true; res = { ok: false, error: String((e && e.message) || e) } }
        setBusy(false)
        await load()
        // v0.4.8：load() 会清空提示，操作结果必须在 load 之后重新放回，
        // 否则成功提示一闪即逝（用户看到的就是「点了没反应」）。
        // v0.4.9：失败也在这里显示——v0.4.8 只修了成功分支，失败依然静默。
        if (failed || res?.ok === false) setErr((res && res.error) || "操作失败")
        else if (note) setOk(note)
        // v0.4.15：切换/新增用户后额度胶囊要跟新账号走——act() 成功即刷额度。
        if (res?.ok !== false && /switch|clear-active|threshold/.test(path)) {
          try { refreshQuota() } catch { /* 额度接口失败不影响操作提示 */ }
        }
      }

      const rows = (data?.users || []).map((u) =>
        react.createElement("div", {
          key: u.handle,
          style: {
            display: "flex", alignItems: "center", gap: 8,
            padding: "8px 10px", borderRadius: 8,
            border: `1px solid ${u.active ? "#2e7d32" : "var(--dsw-alias-border-tertiary,#e5e8ee)"}`,
            background: u.active ? "rgba(46,125,50,.08)" : "transparent",
            marginBottom: 6,
          },
        },
        react.createElement("div", { style: { flex: 1, minWidth: 0 } },
          react.createElement("div", {
            style: { fontWeight: u.active ? 600 : 400, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
          }, u.handle + (u.active ? "（使用中）" : "")),
          react.createElement("div", { style: { fontSize: 12, color: "#666", marginTop: 2 } },
            u.quota === null ? "额度未知（令牌可能已失效）"
              : `剩余 ${u.quota}% · 更新于 ${new Date(u.at).toLocaleString("zh-CN", { hour12: false })}`)),
        react.createElement("span", {
          style: {
            fontSize: 13, fontWeight: 600, color: pctColor(u.quota),
            border: `1px solid ${pctColor(u.quota)}`, borderRadius: 999, padding: "1px 8px",
          },
        }, u.quota === null ? "—" : u.quota + "%"),
        !u.active && !u.unnamed && react.createElement("button", {
          // v0.4.5：操作按钮改同源优先——原来直接打跨源 PROXY_BASE，被页面 CSP
          // connect-src 'self' 静默拦掉（表现就是「点了没反应」）。同源路由失败时
          // act() 内部自动降级反代直连。
          onClick: () => act('/freepi-lan/users/switch', { handle: u.handle }, "已切换，横幅几秒内换用该账号"),
          disabled: busy,
          style: { border: "1px solid #2e7d32", background: "#2e7d32", color: "#fff", borderRadius: 6, padding: "3px 10px", cursor: busy ? "default" : "pointer" },
        }, "切换"),
        react.createElement("button", {
          onClick: () => act('/freepi-lan/users/remove', { handle: u.handle }, "已删除"),
          disabled: busy,
          style: { border: "1px solid #c62828", background: "transparent", color: "#c62828", borderRadius: 6, padding: "3px 8px", cursor: busy ? "default" : "pointer" },
        }, "删除")))

      return react.createElement("div", { style: { maxWidth: 560 } },
        react.createElement("div", {
          style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 12, flexWrap: "wrap" },
        },
        react.createElement("div", null,
          react.createElement("div", { style: { fontSize: 15, fontWeight: 600 } }, "FreePi 多用户"),
          react.createElement("div", { style: { fontSize: 12, color: "#666", marginTop: 4 } },
            "多个账号轮换用额度：切换即用该账号；额度低于阈值时自动切到最高的")),
        react.createElement("div", { style: { display: "flex", alignItems: "center", gap: 6 } },
          react.createElement("label", { style: { fontSize: 12, color: "#666" } }, "低额度自动切换阈值 %"),
          react.createElement("input", {
            type: "number", min: 0, max: 100,
            defaultValue: data?.threshold ?? 10,
            // v0.4.19：保存后 data.threshold 变了，靠 key 强制重挂载输入框，
            // 否则 defaultValue（非受控）不会重新取值——表现为「设了 5、重开还是 10」。
            key: "threshold-" + (data?.threshold ?? 10),
            disabled: busy,
            style: { width: 64, padding: "3px 6px", borderRadius: 6, border: "1px solid var(--dsw-alias-border-tertiary,#e5e8ee)" },
            onBlur: (e) => {
              const v = Number(e.target.value)
              if (Number.isFinite(v) && v >= 0 && v <= 100) act('/freepi-lan/users/threshold', { percent: v }, "阈值已设为 " + Math.round(v) + "%")
            },
          }))),
        err ? react.createElement("div", { style: { fontSize: 12, color: "#b26a00", marginBottom: 8 } }, err) : null,
        ok ? react.createElement("div", { style: { fontSize: 12, color: "#2e7d32", marginBottom: 8 } }, ok) : null,
        data == null && !err
          ? react.createElement("div", { style: { fontSize: 13, color: "#666", padding: 16 } }, "读取中…")
          : rows.length === 0
            ? react.createElement("div", { style: { fontSize: 13, color: "#666", padding: 16 } },
                "还没有已保存的账号。点下面「新增用户」并在横幅里登录第一个 FreePi 账号。")
            : react.createElement("div", null, rows),
        react.createElement("button", {
        onClick: () => act('/freepi-lan/users/clear-active', {}, "当前令牌已备份进用户池：横幅回到登录页，登录第二个账号即可；原账号留在池里可随时切回"),
          disabled: busy,
          style: {
            marginTop: 12, width: "100%",
            border: "1px solid #b26a00", background: "#b26a00", color: "#fff",
            borderRadius: 8, padding: "7px 0", cursor: busy ? "default" : "pointer", fontWeight: 600,
          },
        }, "＋ 新增用户（清空当前令牌，重新登录）"),
        react.createElement("button", {
          onClick: load,
          disabled: busy,
          style: {
            marginTop: 8, width: "100%",
            border: "1px solid var(--dsw-alias-border-tertiary,#e5e8ee)", background: "transparent",
            color: "#666", borderRadius: 8, padding: "6px 0", cursor: busy ? "default" : "pointer",
          },
        }, "刷新"),
        // v0.4.15：导入导出——把用户池（含令牌）编码成码放剪贴板，新设备粘贴导入。
        react.createElement("button", {
          onClick: async () => {
            setBusy(true)
            try {
              // v0.4.28：同源导出路由个别实例没注册上（实测返回 401），退到反代直连。
              let r = await fetch("/freepi-lan/users/export", { cache: "no-store" })
              if (!r.ok) {
                r = await fetch(PROXY_BASE + "/__fp-users/export", { cache: "no-store" })
              }
              if (!r.ok) throw new Error("HTTP " + r.status)
              const code = await r.text()
              await navigator.clipboard.writeText(code)
              setOk("已导出用户池到剪贴板（" + code.length + " 字符）")
            } catch (e) { setErr(String((e && e.message) || e)) }
            setBusy(false)
          },
          disabled: busy,
          style: {
            marginTop: 8, width: "100%",
            border: "1px solid #2e7d32", background: "transparent", color: "#2e7d32",
            borderRadius: 8, padding: "6px 0", cursor: busy ? "default" : "pointer",
          },
        }, "导出用户池到剪贴板"),
        // v0.4.28：导入改成面板内联输入框，默认收起、点一下展开。
        // window.prompt() 在 Electron 渲染进程里被设计性移除（永远返回 null 且只打一条
        // 告警），原来桌面端点「导入用户池」直接命中 `if (!code) return` 静默返回，
        // 看起来完全没反应。
        importOpen
          ? react.createElement("div", { style: { marginTop: 8 } },
              react.createElement("textarea", {
                value: importText,
                onChange: (e) => setImportText(e.target.value),
                placeholder: "粘贴导出的用户池码（以 { 开头的一整段 JSON）",
                rows: 3,
                spellCheck: false,
                autoFocus: true,
                disabled: busy,
                style: {
                  width: "100%", boxSizing: "border-box", resize: "vertical",
                  fontFamily: "ui-monospace,Consolas,monospace", fontSize: 11,
                  padding: "6px 8px", borderRadius: 8,
                  border: "1px solid var(--dsw-alias-border-tertiary,#e5e8ee)",
                },
                onKeyDown: (e) => {
                  if (e.key === "Escape") { setImportOpen(false); setImportText("") }
                },
              }),
              react.createElement("div", { style: { display: "flex", gap: 6, marginTop: 6 } },
                react.createElement("button", {
                  onClick: () => { setImportOpen(false); setImportText("") },
                  disabled: busy,
                  style: {
                    flex: 1, border: "1px solid var(--dsw-alias-border-tertiary,#e5e8ee)",
                    background: "transparent", color: "#666", borderRadius: 8,
                    padding: "6px 0", cursor: busy ? "default" : "pointer",
                  },
                }, "取消"),
                react.createElement("button", {
                  onClick: async () => {
                    const code = (importText || "").trim()
                    if (!code) { setErr("请先粘贴用户池码"); return }
                    setBusy(true); setErr(""); setOk("")
                    try {
                      let r = await post("/freepi-lan/users/import", { code })
                      if (r?.ok === false) {
                        r = await post(PROXY_BASE + "/__fp-users/import", { code })
                      }
                      if (r?.ok === false) throw new Error((r && r.error) || "导入失败")
                      setImportOpen(false); setImportText("")
                      setOk("已导入 " + (r.count ?? 0) + " 个账号：" + (r.handles || []).join("、"))
                      await load()
                    } catch (e) { setErr(String((e && e.message) || e)) }
                    setBusy(false)
                  },
                  disabled: busy,
                  style: {
                    flex: 1, border: "1px solid #b26a00", background: "#b26a00", color: "#fff",
                    borderRadius: 8, padding: "6px 0", cursor: busy ? "default" : "pointer", fontWeight: 600,
                  },
                }, busy ? "导入中…" : "确认导入")))
          : react.createElement("button", {
              onClick: () => { setErr(""); setOk(""); setImportOpen(true) },
              disabled: busy,
              style: {
                marginTop: 8, width: "100%",
                border: "1px solid #b26a00", background: "transparent", color: "#b26a00",
                borderRadius: 8, padding: "6px 0", cursor: busy ? "default" : "pointer",
              },
            }, "导入用户池（粘贴码）"))
    }

    // ── 副作用全部隔离：任何一处失败都不影响插件加载与设置注册 ──────────

    try {
      // 样式：藏掉官方横幅（spacer 藏了，官方 tick 自己也会藏 frame，双保险）。
      const style = document.createElement("style");
      style.setAttribute("data-plugin", "dsh-freepi-lan");
      style.textContent =
        "html[data-fp-lan-hidden] [data-freepi-dock]," +
        "html[data-fp-lan-hidden] #freepi-bar{display:none !important}";
      (document.head || document.documentElement).appendChild(style);

      loadModels();
      sync()
      // 只监听属性：模型切换只改 data-model-id/data-provider-id。不监听 childList——
      // dsh 页面心跳重建、流式输出高频改结构，childList+subtree 会让 sync 全树
      // querySelectorAll 风暴（曾导致界面卡死）。结构变化由 2s 轮询兜底。
      const obs = new MutationObserver(sync)
      obs.observe(document.body, {
        subtree: true,
        attributes: true, attributeFilter: ["data-model-id", "data-provider-id"],
      })
      setInterval(sync, 2000)
      window.addEventListener("focus", sync)
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") sync()
      })

      window.addEventListener("message", onMessage);
      applyRemembered();
      pollUsers()
      // v0.4.29：30s → 3s。新增用户/切换后 active 变化要几秒内反映到横幅；
      // 这只是本地 GET 轮询，频率无压力。
      setInterval(pollUsers, 3000)
    } catch (e) { /* 副作用失败不影响插件加载 */ }

    return module.exports;
  }
});
