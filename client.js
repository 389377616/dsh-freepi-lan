// dsh-freepi-lan 浏览器半身：
//   1. 登录后自动折叠 FreePi 横幅（折叠方式与 0.3.x 一致）。
//   2. 仅当用户选中 FreePi 模型时，在页面角落显示额度角标；切到其他模型即隐藏。
//      —— 横幅藏了之后额度信息不能跟着消失，但也不该常驻抢眼的位置。
// 与服务器半身的约定：
//   frame 页在 /dsh/frame HTML 加载时向宿主 postMessage
//     { type: "freepi:lan-signed-in", signedIn: <boolean> }
//   同源路由 /freepi-lan/models、/freepi-lan/quota 由插件 host 半边注册，
//   用反代存的会话令牌替浏览器问上游，浏览器不接触令牌。
window.__ModuleLoader__.load({
  id: "dsh-freepi-lan",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;

    const KEY = "fp_hide_banner";
    const MSG = "freepi:lan-signed-in";
    const ATTR = "data-fp-lan-hidden";
    const BADGE_ID = "fp-lan-quota-badge";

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

    // ── 额度角标（浮动，仅选中 FreePi 模型时出现） ─────────────────────

    let badge = null;
    let pollTimer = 0;
    let models = [];

    function badgeVisible() {
      return badge !== null && document.contains(badge) && badge.style.display !== "none";
    }

    function ensureBadge() {
      if (badge !== null) return badge;
      badge = document.createElement("div");
      badge.id = BADGE_ID;
      badge.textContent = "FreePi";
      badge.setAttribute("title", "FreePi 额度");
      Object.assign(badge.style, {
        position: "fixed", right: "14px", bottom: "14px", zIndex: "2147483000",
        padding: "4px 10px", borderRadius: "999px", cursor: "default",
        background: "rgba(30,30,34,.82)", color: "#e8e8ec", fontSize: "12px",
        lineHeight: "20px", fontFamily: "system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",
        boxShadow: "0 2px 8px rgba(0,0,0,.28)", userSelect: "none", display: "none",
        transition: "opacity .15s",
      });
      document.body.appendChild(badge);
      return badge;
    }

    function showBadge() {
      const b = ensureBadge();
      b.style.display = "block";
      if (!pollTimer) pollTimer = setInterval(refresh, 60000);
      refresh();
    }

    function hideBadge() {
      if (badge) badge.style.display = "none";
      if (pollTimer) { clearInterval(pollTimer); pollTimer = 0; }
    }

    function fmtCredits(n) {
      if (typeof n !== "number" || !isFinite(n)) return "—";
      if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
      if (n >= 1e3) return (n / 1e3).toFixed(1) + "K";
      return String(Math.round(n));
    }

    /** 与 frame 内 badge.js 同一套推算：单价 = cap÷allowance，总额 = (allowance+bonus)×单价，
     *  已用 = max(结算, 今日 token × 终身均价)，余额 = 总额 − 已用。字段名与上游 /me/stats 对齐。 */
    function renderQuota(d) {
      if (!d || typeof d !== "object") return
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
      if (pct === null) { badge.textContent = "FreePi 额度未知"; return }
      badge.textContent = "FreePi 剩余 " + pct + "%"
      badge.style.color = pct <= 10 ? "#ff8a80" : pct <= 30 ? "#ffd166" : ""
      var bits = [
        "总额 " + (al + bn) + " credits / $" + totalUsd.toFixed(4),
      ]
      if (typeof d.request_count_today === "number") bits.push("今日 " + d.request_count_today + " 次")
      if (todayTok > 0) bits.push("↑" + fmtCredits(d.prompt_tokens_today) + " ↓" + fmtCredits(d.completion_tokens_today))
      bits.push("已用≈" + Math.round(used / (unit || 1)) + " credits ($" + used.toFixed(5) + (est > settled ? " 按token估" : " 上游结算") + ")")
      bits.push("余额≈" + Math.round(leftCredits) + " credits")
      if (d.refill_at) {
        var rf = new Date(d.refill_at)
        if (!isNaN(rf)) bits.push("北京 " + rf.toLocaleDateString("zh-CN") + " " + rf.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }) + " 重置")
      }
      badge.setAttribute("title", bits.join("\n"))
    }

    async function refresh() {
      try {
        const res = await fetch("/freepi-lan/quota", { cache: "no-store" })
        if (res.status === 401) { hideBadge(); return }
        if (!res.ok) return
        renderQuota(await res.json())
      } catch { /* 网络抖动：保留旧值 */ }
    }

    async function loadModels() {
      try {
        const res = await fetch("/freepi-lan/models", { cache: "no-store" })
        if (!res.ok) return
        const data = await res.json()
        const ids = Array.isArray(data.models) ? data.models.map((m) => String(m?.id ?? "")).filter(Boolean) : []
        models = [...new Set([...ids, "auto", "freepi"])]
      } catch { /* 拿不到目录就退化为只认 'freepi' 字样 */ }
    }

    /** 文本是否像「模型选项」：带斜杠的 id（provider/model）或常见 provider 名。 */
    function isModelish(text) {
      return text.length > 0 && text.length < 60 &&
        (/[\w.-]+\/[\w.-]+/.test(text) || /deepseek|免费|电信|combo/i.test(text))
    }

    // capture 阶段监听点击，抢在选择器自身处理之前：
    //   点中 FreePi 模型 → 显示角标并刷新额度
    //   已显示时点中别的模型选项 → 隐藏角标
    document.addEventListener("click", (event) => {
      const target = event.target
      if (!(target instanceof Element)) return
      const text = (target.textContent || "").trim()
      if (!text) return
      const isFreepi = models.length
        ? models.some((m) => text.includes(m))
        : /freepi/i.test(text)
      if (isFreepi) { showBadge(); return }
      if (badgeVisible() && isModelish(text) && !/freepi/i.test(text)) hideBadge()
    }, true)

    window.addEventListener("message", onMessage);
    applyRemembered();
    loadModels();

    exports.inject = [];
    exports.apply = function apply(ctx) {
      // 若宿主调用，返回清理函数；不被调用也无妨（页面刷新即重建）。
      return () => {
        window.removeEventListener("message", onMessage);
        document.documentElement.removeAttribute(ATTR);
        hideBadge();
      };
    };

    return module.exports;
  }
});
