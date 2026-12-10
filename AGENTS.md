# AGENTS.md — dsh-freepi-lan 工作约定

## 仓库与推送

- 本地工作副本：`E:\an\dsh-freepi-lan-main`（GitHub: `389377616/dsh-freepi-lan`）
- 推送工具：`E:\an\gh-push.mjs` + `E:\an\github-token`（classic PAT，contents 写权限）
  用法：`node gh-push.mjs owner/repo 本地目录 "提交信息" [文件...] [tag]`，带 tag 自动建 Release
- **推送前必须：本地验证通过 + 用户明确确认**（v0.3.5 推送过早是教训）
- 提交信息风格参考 CHANGELOG 既有版本：中文为主、描述清楚改了什么

## 本机安装结构

- 安装副本是 **junction**：`D:\DSH-Data\.dsh\profiles\desktop\node_modules\dsh-freepi-lan` → `E:\an\dsh-freepi-lan-main`
- 因此改工作副本即改安装副本，**刷新页面即生效**，无需同步
- 沙箱限制：D 盘写入需 `danger-full-access` 提权（approval），E 盘工作区可直接写

## 守护进程与反代

- guard.mjs（detached）+ freepi-proxy.mjs（8788）是 detached 进程，**引擎重启不会重启它们**
- guard 看门狗只在端口关闭时重拉反代：改了 freepi-proxy.mjs 后若旧进程还活着，必须手动 taskkill 旧进程，guard 15 秒内重拉新代码
- 验证反代是否新代码：POST 一次 `/v1/chat/completions`（body 带 model 字段），看插件目录 state.json 是否落盘——新代码在转发前就写盘

## 验证习惯

- 改完先 `node --check`（node 在 `D:\DSH-Data\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe`，不在 PATH）
- 客户端改动让用户刷新页面验证；host 半边改动需要重启引擎
- dsh 前端源码可从 `D:\DeepSeek Harness\resources\app.asar` 提取（asar 头 16 字节起 JSON，文件偏移 = jsonStart+jsonSize+offset），插件如 `dsh-client-ui-model-selection` 是未混淆 TSX
