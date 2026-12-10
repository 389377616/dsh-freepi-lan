// dsh-freepi-lan 浏览器半身：
//   1. 登录后自动折叠 FreePi 横幅（折叠方式与 0.3.x 一致）。
//   2. 额度读数显示在「模型选择器旁边」：观察到选择器 trigger 里的
//      span[data-model-id] 变成 FreePi 模型（provider id 为 freepi，或模型 id
//      命中 FreePi 目录）时，把「FreePi 剩余 N%」胶囊直接插到选择器按钮
//      旁边（纯 DOM 注入，与 frame 内 badge.js 同款模式，不走 React 槽位）；
//      切到其他模型即移除。dsh 源码级确认的结构：ModelSelect.tsx 的
//      renderModelLabel 在 trigger 按钮里渲染 span[data-provider-id][data-model-id]。
// 与服务器半身的约定：
//   同源路由 /freepi-lan/quota 由插件 host 半边注册，用反代存的会话令牌替
//   浏览器问上游，浏览器不接触令牌。
window.__ModuleLoader__.load({
  id: "dsh-freepi-lan",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;

    const KEY = "fp_hide_banner";
    const MSG = "freepi:lan-signed-in";
    const ATTR = "data-fp-lan-hidden";
    const PILL_ID = "fp-lan-quota-pill";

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

    // 样式：藏掉官方横幅（spacer 藏了，官方 tick 自己也会藏 frame，双保险）。
    const style = document.createElement("style");
    style.setAttribute("data-plugin", "dsh-freepi-lan");
    style.textContent =
      "html[data-fp-lan-hidden] [data-freepi-dock]," +
      "html[data-fp-lan-hidden] #freepi-bar{display:none !important}";
    (document.head || document.documentElement).appendChild(style);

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
    loadModels();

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
      let p = pills.get(modelSelectRoot)
      if (!p || !p.isConnected) {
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
        pills.set(modelSelectRoot, p)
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
            const p = pills.get(modelSelectRoot)
            if (p) { p.remove(); pills.delete(modelSelectRoot) }
          }
        }
        // 卡片被卸载的 root：清掉残留
        for (const [root, p] of pills) {
          if (!root.isConnected) { p.remove(); pills.delete(root) }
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

    module.exports = { name: "dsh-freepi-lan", inject: [], apply: function () {} };
    return module.exports;
  }
});
