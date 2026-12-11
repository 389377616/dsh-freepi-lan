# AGENTS.md — dsh-freepi-lan 工作约定

## 仓库与推送

- GitHub 仓库：`389377616/dsh-freepi-lan`（公开。安装地址见 README）
- 推送走 Node + GitHub REST API（凭据用 classic PAT，contents 写权限，不落 git 历史），
  或走 git CLI（需要先起中继，见下）。**推送前必须：本地验证通过 + 用户明确确认**（v0.3.5 推送过早是教训）
- 提交信息风格参考 CHANGELOG 既有版本：中文为主、描述清楚改了什么

## git CLI 通路与中继（本机环境）

本机网络按 TLS ClientHello 指纹过滤：git（schannel/openssl 双后端）、.NET、Node 的
`https.request` 连 github.com 都被丢（SEC_E_NO_CREDENTIALS / connection reset / unexpected eof），
Node 的 `fetch`（undici）放行；且 github.com 侧有状态限流，连发连接会被临时拉黑几秒。
修复方案：本地中继 `relay-proxy.mjs`（git 说明文 HTTP，fetch 做上游），配合
`git config --global url.http://127.0.0.1:8787/.insteadOf https://github.com/` 透明改道。
**中继必须先跑起来**（`node relay-proxy.mjs`，8787 端口），否则 git 连不上；
中继挂了重试即可（限流窗口几秒）。api.github.com 不受指纹过滤，gh-push.mjs 一直稳定。

## 本机安装结构

- 安装副本通过 junction 指向本地工作副本（改工作副本即改安装副本，**刷新页面即生效**，无需同步）
- 沙箱限制：安装目录写入需提权（approval），工作区可直接写

## 守护进程与反代

- guard.mjs（detached）+ freepi-proxy.mjs（8788）是 detached 进程，**引擎重启不会重启它们**
- guard 看门狗只在端口关闭时重拉反代：改了 freepi-proxy.mjs 后若旧进程还活着，必须手动杀掉旧进程，
  guard 15 秒内重拉新代码
- 验证反代是否新代码：POST 一次 `/v1/chat/completions`（body 带 model 字段），看插件目录 state.json
  是否落盘——新代码在转发前就写盘

## 验证习惯

- 改完先 `node --check`（本机 node 不在 PATH，用 dsh 运行时自带的）
- 客户端改动让用户刷新页面验证；host 半边改动需要重启引擎
- dsh 前端源码可从 dsh 安装目录的 app.asar 提取（asar 头 16 字节起 JSON，
  文件偏移 = jsonStart+jsonSize+offset），插件如 `dsh-client-ui-model-selection` 是未混淆 TSX
