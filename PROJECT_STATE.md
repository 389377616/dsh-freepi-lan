# PROJECT_STATE.md — dsh-freepi-lan 当前状态

## 版本

- **v0.3.6 已本地验证通过，待推送 GitHub**（用户 2026-12-11 确认「好了，没有问题了，可以推送了」）
- 推送内容：main 分支提交 + tag `v0.3.6` + Release（gh-push.mjs 三件套）

## v0.3.6 最终形态

- host 半边（index.js）：同源路由 `/freepi-lan/state`、`/freepi-lan/models`、`/freepi-lan/quota`（会话令牌不出服务器）
- 反代（freepi-proxy.mjs）：转发 `/v1/` 前把 model 字段写入 state.json（支持 `FREEPI_STATE_FILE` 覆盖）
- 浏览器半边（client.js）：**纯 DOM 注入**额度胶囊——观察选择器 trigger 的 `span[data-model-id]`，FreePi 模型被选中时把「FreePi 剩余 N%」胶囊插到 ModelSelect 父行、选择器左边；切走即移除；MutationObserver 只监听属性变化 + 2s 轮询兜底；多窗口各一枚
- 横幅折叠：不变（localStorage 记忆，登录后自动折叠）

## 本机安装状态（2026-12-11）

- desktop profile 的 node_modules/dsh-freepi-lan 是 **junction → E:\an\dsh-freepi-lan-main**（改代码刷新即生效）
- 曾因 client.js 自激循环 bug 卡死界面，用户手动删除插件目录；已用 install.mjs 重装（junction 直连工作副本）
- 8788 反代当前跑的是含 state 记录的新代码（已验证 state.json 落盘）

## 待办

- [ ] 推送 v0.3.6（main + tag + Release）
- [ ] 无其他需求（用户 2026-12-11 表示「现在应该没啥需求了」）
