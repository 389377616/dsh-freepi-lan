# PROJECT_STATE.md — dsh-freepi-lan 当前状态

## 版本

- **v0.3.6 已推送 GitHub**（main 提交 + tag `v0.3.6` + Release）
  - 主提交：`feat: 额度胶囊改为模型选择器旁边的纯 DOM 注入（v0.3.6），新增 AGENTS/DECISIONS/PROJECT_STATE/TASKS 文档`
  - 后续文档提交：`docs: README.en.md 同步 v0.3.6 额度胶囊描述与组件清单`
  - 后续文档提交：`docs: PROJECT_STATE/TASKS 更新为 v0.3.6 已推送状态`
  - 后续文档提交：`docs: 移除横幅内角标描述（横幅折叠后无显示场景），悬停明细保留为胶囊 tooltip`
  - 后续文档提交：`docs: 文档脱敏（移除本机绝对路径等私有信息）`
  - Release: https://github.com/389377616/dsh-freepi-lan/releases/tag/v0.3.6

## v0.3.6 最终形态

- host 半边（index.js）：同源路由 `/freepi-lan/state`、`/freepi-lan/models`、`/freepi-lan/quota`（会话令牌不出服务器）
- 反代（freepi-proxy.mjs）：转发 `/v1/` 前把 model 字段写入 state.json（支持 `FREEPI_STATE_FILE` 覆盖）
- 浏览器半边（client.js）：**纯 DOM 注入**额度胶囊——观察选择器 trigger 的 `span[data-model-id]`，FreePi 模型被选中时把「FreePi 剩余 N%」胶囊插到 ModelSelect 父行、选择器左边；切走即移除；MutationObserver 只监听属性变化 + 2s 轮询兜底；多窗口各一枚
- 横幅折叠：不变（localStorage 记忆，登录后自动折叠）

## 安装状态

- 本机安装副本通过 junction 指向工作副本（改代码刷新页面即生效）
- 曾因 client.js 自激循环 bug 卡死界面，用户手动删除插件目录；已用 install.mjs 重装（junction 直连工作副本）
- 8788 反代当前跑的是含 state 记录的新代码（已验证 state.json 落盘）

## 待办

- [x] 推送 v0.3.6（main + tag + Release）
- [x] 文档四件套（AGENTS/DECISIONS/PROJECT_STATE/TASKS）建立并推送
- [x] README / README.en.md 按 v0.3.6 现状重写
- [x] 文档脱敏（移除本机绝对路径等私有信息）
- 无其他需求
