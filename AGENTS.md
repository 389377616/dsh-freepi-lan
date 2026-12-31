# AGENTS.md — dsh-freepi-lan 工作约定

## 仓库与推送

- GitHub 仓库：`389377616/dsh-freepi-lan`（公开。安装地址见 README）
- 推送走 Node + GitHub REST API（本机 git CLI 被 TLS 拦截），凭据用 classic PAT（contents 写权限），
  不落 git 历史。**推送前必须：本地验证通过 + 用户明确确认**（v0.3.5 推送过早是教训）
- 提交信息风格参考 CHANGELOG 既有版本：中文为主、描述清楚改了什么

## 本机安装结构

- 工作副本：`E:\Github\dsh-freepi-lan`（2026-12-30 实测与安装副本哈希一致；旧记录 `E:\an\dsh-freepi-lan-main` 已不存在）；桌面安装副本：`D:\DSH-Data\.dsh\profiles\desktop\node_modules\dsh-freepi-lan`
- 安装副本是**独立的真实目录**（不是 junction，也不是软链；2026-12-21 实测无 LinkType/Target，12 个核心文件与工作副本 SHA256 一致）。改工作副本**不会**同步到安装副本，升级需按流程显式复制代码文件；复制后核对哈希
- 安装目录另有运行态文件 `sessions.json`、`state.json`、`users.json`，只存在于安装副本，不在工作副本里；覆盖/升级时保留它们
- 沙箱限制：安装目录写入可能需提权（approval），工作区可直接写

## 守护进程与反代

- guard.mjs（detached）+ freepi-proxy.mjs（8788）是 detached 进程，**引擎重启不会重启它们**
- guard 看门狗只在端口关闭时重拉反代：改了 freepi-proxy.mjs 后若旧进程还活着，必须手动杀掉旧进程，
  guard 15 秒内重拉新代码
- 验证反代是否新代码：POST 一次 `/v1/chat/completions`（body 带 model 字段），看插件目录 state.json
  是否落盘——新代码在转发前就写盘
- （v0.4.32 起）升级/卸载不用手杀 guard：pnpm 动 profile 时 guard 自动让位 30 秒；`node install.mjs
  --stop-guard` 可显式停掉 guard+反代（自动清 pid 文件）；条目+deps 声明同时消失 10 秒 guard 也会
  自行退出让位。npm 生命周期 `preuninstall` 已挂 --stop-guard
- guard pid 文件两个：`freepi-lan-guard.pid` + `freepi-lan-proxy.pid`（logs 目录），卸载路径会代清

## 验证习惯

- 改完先 `node --check`（本机 node 不在 PATH，用 dsh 运行时自带的）
- 客户端改动让用户刷新页面验证；host 半边改动需要重启引擎
- dsh 前端源码可从 dsh 安装目录的 app.asar 提取（asar 头 16 字节起 JSON，
  文件偏移 = jsonStart+jsonSize+offset），插件如 `dsh-client-ui-model-selection` 是未混淆 TSX
