# TASKS.md — dsh-freepi-lan 当前任务

## 已完成

- [x] v0.3.6 额度胶囊机制定稿（纯 DOM 注入，模型选择器旁边）并经用户实测确认
- [x] 推送 v0.3.6 到 GitHub（main + tag `v0.3.6` + Release）
- [x] 建立并推送文档四件套（AGENTS/DECISIONS/PROJECT_STATE/TASKS）
- [x] README / README.en.md 按 v0.3.6 现状重写
- [x] v0.3.7 ~ v0.4.24 的发布与桌面/手机部署见 CHANGELOG 与交接记录（历史台账，本文件不再逐条重复）
- [x] （2026-12-21 维护核对）只读核验：远端 main/tag/Release 均为 0.4.24 且资产 `dsh-freepi-lan.tgz` 80532 字节；上游 `free-pi-cli` 最新 0.6.42；工作副本与桌面安装副本 12 个核心文件 SHA256 一致；本机 8788 监听、模型调用返回 200、`state.json` 随调用更新
- [x] （2026-12-21 维护核对）文档校准：更新 `PROJECT_STATE.md`（旧沿革保留为历史台账）、修正 `AGENTS.md` 对安装副本的错误描述、补记本文件

## 进行中

无。v0.4.32 已推送（main + tag `v0.4.32` + Release 双 tgz 资产 + npm publish）：guard 升级竞争三层修复 + 卸载生命周期配套，端到端竞争验证 17/17、回归 55 项全过。等待用户新需求。

## 后续可做（均未开始，需用户明确指示）

- Android 端（web profile）下次连 adb 时升级到 0.4.32 并复核：升级全程无 ELOOP、guard 让位日志、卸载 guard ≤25s 退出
- sessions.json 是否迁出 node_modules（丢令牌代价，需单独评审）
- `DECISIONS.md` 仍是 2026-12-12 内容，若要补充 0.4.x 期间的决策需用户确认
