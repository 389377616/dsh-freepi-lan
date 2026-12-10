# DECISIONS.md — dsh-freepi-lan 关键决策记录

## 额度胶囊显示机制（v0.3.6，历经四次迭代定稿）

| 尝试 | 结果 | 教训 |
|---|---|---|
| 0.3.5 点击检测 | 完全不显示 | 猜 dsh 模型选择器 DOM 结构，点击从未触发 |
| 反代记录 last-call + 页面轮询 | 显示时机不可靠 | 非 FreePi 调用不经过反代，state 永不更新，拦不住「切走」 |
| `conversation.input.right` 槽 + React 组件 | 槽位组件在本机渲染不出来 | 槽位注册成功 ≠ 组件渲染成功 |
| 槽位 + `useProjection('modelSelection')` | 启动闪 1-2 秒；投影「已定义但空」时整个跳过 | 投影语义不可依赖 |
| **纯 DOM 注入（定稿）** | 用户确认正常 | 选择器 trigger 的 `span[data-model-id]` 是唯一可靠事实源 |

**定稿方案**：client.js 观察到 `span[data-model-id]` 变 FreePi 模型（provider id `freepi` 或模型 id 命中目录——目录 id 为 `particle`/`deepseek-v4.1-flash`/`glm-5.3-flash`，均不含 freepi 字样，故目录匹配必需）时，把胶囊插到 ModelSelect 根容器的父行（composer 横向 flex 行）里、ModelSelect 之前——即整个选择器的左边，与 dsh-model 的提示同处一行。

## 布局教训

- 插进 ModelSelect 自身容器 → 胶囊跑到按钮上边（容器是 block 布局）
- 插进父行 → 正确的左边位置
- dsh-model 的提示并排显示是因为它注册在 `conversation.input.right` 槽，与选择器同处 composer 横向 flex 行

## 稳定性红线（血泪教训）

- **observer 不得监听 childList+subtree**：dsh 页面心跳重建、流式输出高频改结构，会造成全树 querySelectorAll 风暴（曾导致界面卡死）
- **DOM 赋值前必须比对内容**：textContent/style 赋值即使值相同也产生 DOM 变更，在 observer 回调里造成自激循环（曾导致界面完全卡死，用户被迫手动删插件目录）
- observer 只监听属性（attributeFilter: data-model-id/data-provider-id + subtree），结构变化交给 2s 轮询兜底

## 横幅折叠

- 折叠记忆 localStorage `fp_hide_banner`；首次启动横幅闪现一次属正常（记忆尚未写入），第二次起不闪

## 推送纪律

- 推送前必须本地验证 + 用户明确确认；修完攒成一个版本一次推（代码+tag+Release 三件套）
- v0.3.6 经历多次本地迭代（角标机制四改），全部攒在 0.3.6 内，CHANGELOG 只记最终方案
