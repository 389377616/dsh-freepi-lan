// dsh-freepi-lan 浏览器半身：登录后自动折叠 FreePi 横幅。
//
// 与服务器半身（freepi-proxy.mjs）约定一个跨域 postMessage 协议：
//   frame 页在 /dsh/frame HTML 加载时向宿主导入
//     { type: "freepi:lan-signed-in", signedIn: <boolean> }
//   signedIn = true  会话有效（代理 sessions[queryId] 存在）→ 折叠横幅
//   signedIn = false 未登录 → 保留横幅当登录入口
//
// 折叠方式：给 <html> 挂 data-fp-lan-hidden，用一条全局样式把官方插件的
// 输入框上方 spacer（[data-freepi-dock]）和 bar iframe（#freepi-bar）都藏掉。
// spacer 一藏就没有布局矩形，官方插件自己的 tick 也会把 frame display:none，
// 双保险；代理服务器的 shadow beat 完全不受影响，服务器视角横幅照常在线。
//
// 手写 harness module-loader 格式，无需构建。immediately: true 让本模块在
// bootstrap 批次立即激活，先于官方插件创建 iframe，监听不丢消息。
window.__ModuleLoader__.load({
  id: "dsh-freepi-lan",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;

    const KEY = "fp_hide_banner";
    const MSG = "freepi:lan-signed-in";
    const ATTR = "data-fp-lan-hidden";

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

    window.addEventListener("message", onMessage);
    applyRemembered();

    exports.inject = [];
    exports.apply = function apply(ctx) {
      // 若宿主调用，返回清理函数；不被调用也无妨（页面刷新即重建）。
      return () => {
        window.removeEventListener("message", onMessage);
        document.documentElement.removeAttribute(ATTR);
      };
    };

    return module.exports;
  }
});