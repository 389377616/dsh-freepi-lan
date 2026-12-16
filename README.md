# dsh-freepi-lan

让 FreePi 横幅在「用局域网 IP 打开 dsh」时也能正常显示，并让手机和电脑共用一次登录。

一份包，Windows / macOS / Linux / Android 通用。只要求装了 **dsh** 和 **dsh-free-pi-official**。

[English](README.en.md) · [安装](#安装) · [局域网访问](#局域网访问) · [原理](#为什么需要它)

## 为什么需要它

FreePi 的横幅是个 iframe，地址是 `https://api.freepi.ai/dsh/frame`。上游返回的 CSP 写着：

```
frame-ancestors http://127.0.0.1:* http://localhost:* dsh-app:
```

也就是说，只有 `127.0.0.1` / `localhost` / 手机 App 内部能嵌。
你用 `http://192.168.1.100:3081` 从电脑打开，浏览器直接拒绝渲染，横幅变成「拒绝了我们的连接请求」。

这个插件在本地起一个反代（默认 `0.0.0.0:8788`），把 CSP 改写成 `frame-ancestors *`，
顺便把登录态和会话跨设备打通。

## 安装

先确认已经装好 dsh 和 `dsh-free-pi-official`，并且**至少运行过一次** `dsh web`
（要它生成 `~/.dsh/profiles/web`）。

### 插件页一键装（最简单）

打开 `dsh web` 的插件页 →「添加插件」，输入：

```
https://github.com/389377616/dsh-freepi-lan/releases/latest/download/dsh-freepi-lan.tgz
```

> 注：release 压缩包直链走普通 HTTPS 下载，不依赖 git——在被 TLS 指纹
> 过滤的网络里也能装（`github:` 源要求宿主用 git 连 GitHub，会超时）。

装完**重启引擎**。命令行等效：

```bash
dsh plugin add https://github.com/389377616/dsh-freepi-lan/releases/latest/download/dsh-freepi-lan.tgz
```

### 一条命令装（克隆安装，推荐）

```bash
git clone https://github.com/389377616/dsh-freepi-lan.git
cd dsh-freepi-lan && node install.mjs
```

Windows 双击 `install.cmd`，Linux / macOS / Android 用 `./install.sh`，效果一样。

不用 git 也行，直接下压缩包：

```bash
curl -L https://github.com/389377616/dsh-freepi-lan/archive/refs/heads/main.tar.gz | tar xz
cd dsh-freepi-lan-main && node install.mjs
```

### 手动装

把整个目录放到任意位置，然后：

```bash
node install.mjs --dir ~/.dsh/profiles/web
```

装完**重启引擎**。

常用参数：

| 命令 | 作用 |
|---|---|
| `node install.mjs --check` | 只体检，不改任何文件 |
| `node install.mjs --profile web` | 指定 profile 名（默认 web） |
| `node install.mjs --dir /path` | 直接指定 profile 目录 |
| `node install.mjs --uninstall` | 从 profile 摘掉 |

装完**重启引擎**。

## 局域网访问

**这一步最容易漏，而且做错的方式不止一种。**

`dsh web` 固定只监听 `127.0.0.1`。想绑所有网卡会直接被拒绝：

```
$ dsh web --host 0.0.0.0
error: --host 0.0.0.0 is an unspecified (wildcard) address, which is not supported:
binding every interface would expose remote code execution to the network;
bind one concrete IPv4 or IPv6 address instead
```

所以**不要**指望 `--host 0.0.0.0`。正确做法是装 [`@xiazhi88/dshgo`](https://github.com/xiazhi88/dshgo)：

```bash
dsh plugin add @xiazhi88/dshgo
```

它做三件事：把 `127.0.0.1:3080` 转发到 `0.0.0.0:3081`、处理 `/api` 的 Host/Origin 栅栏、
给出二维码和移动端布局。装完在 **设置 → 局域网访问** 里就能看到地址。

> 本插件和它是配合关系，不是替代关系：
> `dshgo` 负责「让别的设备能连进来」，本插件负责「连进来之后横幅不报拒绝连接」。
> 只装 `dshgo`，局域网能打开界面但横幅空白；只装本插件，横幅修好了但没人连得进来。

### 不用 dshgo 的手工方案

如果只想临时试一下，绑一个具体网卡地址也成立，但要同时放行 Host：

```bash
dsh web --host 192.168.1.100 --port 3081 --trusted-host 192.168.1.100:3081
```

缺点是 IP 一变就得改命令 —— 这正是 `dshgo` 存在的理由。

### 查本机 IP

```bash
ip addr      # Linux
ifconfig     # macOS
ipconfig     # Windows
```

其它设备访问 `http://<那个IP>:3081`。

## 装完是什么样

登录后横幅自动折叠（跟页面记忆，第二次起不闪）。FreePi 额度改在**模型选择器旁边**
显示：选中 FreePi 模型时，选择器左边出现一枚胶囊，鼠标悬停能看到推算明细：

```
FreePi 剩余 83%
```

悬停明细：

```
总额 6000 credits / $0.4500
今日 158 次
↑7.6M ↓12K
已用≈1021 credits ($0.0766 按token估)
余额≈4979 credits
08:00 重置
```

剩余高于 30% 绿色描边，低于 30% 橙色，低于 10% 红色；切到其他模型即消失。

## 多用户（v0.4.0+）

一台设备可以轮换多个 FreePi 账号用额度：**设置 → FreePi 多用户** 里管理。

- 列表显示每个已登录账号的用户名和剩余额度，当前使用的账号带「使用中」标记；
- **切换**：一键把活动会话换成该账号，横幅自动换令牌，胶囊额度跟着变；
- **＋ 新增用户**：当前令牌备份进池后清空活动会话，横幅回到登录页——
  登录第二个账号就攒下两个令牌，随时切回（清空不是删除，留着备用）；
- **低额度自动切换**：活动账号额度低于阈值（默认 10%，设置页可调）时，
  反代每 60 秒自动切到池里额度最高的账号。

## 额度是怎么算的

上游有个坑：`remaining_credits_today` 每天刷新成 4000，之后**从不递减**。
直接拿它算，永远显示 100%。

真正能用的量要自己推：

```
单价 = cap_usd_today ÷ allowance_credits = $0.3 ÷ 4000 = $0.000075
总额 = (allowance_credits + bonus_credits) × 单价 = 6000 × $0.000075 = $0.45
已用 = max( spent_usd_today , 今日 tokens × 终身均价 )
余额 = 总额 − 已用
```

最后那个 `max` 是必须的。实测上游结算严重滞后：今天跑了 760 万 tokens，
`spent_usd_today` 只记了 `$0.0000099`，按 token 折算应该是 `$0.0766`，**差 7700 倍**。
只看结算值会一直卡在 99.998%。角标带 `≈` 就是提醒这是推算值，不是账单。

## 组成部分

| 文件 | 干什么 |
|---|---|
| `freepi-proxy.mjs` | 反代本体。改写 CSP、注入会话、注入角标脚本；转发 `/v1/` 前把 model 字段记到 state.json |
| `guard.mjs` | 后台守护。反代掉了 15 秒内重拉；profile 配置被改 5 秒内修回 |
| `badge.js` | 注入到横幅页面的角标脚本，在浏览器里跑 |
| `index.js` | 插件 host 半边。注册同源路由 `/freepi-lan/state`、`/freepi-lan/models`、`/freepi-lan/quota`（会话令牌不出服务器） |
| `client.js` | 浏览器半身。折叠横幅 + 纯 DOM 注入额度胶囊（模型选择器旁边） |

支撑模块：

| 文件 | 干什么 |
|---|---|
| `paths.mjs` | 跨平台路径。所有路径都跟随 `DSH_HOME`，可被环境变量覆盖 |
| `proc.mjs` | 跨平台进程判断。三个系统各读一份命令行来确认身份 |
| `install.mjs` | 安装器 |
| `usage.mjs` | 命令行查额度 |

## 全平台适配做了什么

原版有 5 处 Linux 专属写法，现在全部改掉：

| 原写法 | 在别的平台会怎样 | 改成 |
|---|---|---|
| `/tmp/xxx.log` | Windows 没这个目录，启动即失败 | `os.tmpdir()`，优先 `%DSH_HOME%\logs` |
| `<DSH_HOME>/profiles/web` | 路径不存在，配置守卫静默失效 | 跟随 `DSH_HOME`，默认 `%USERPROFILE%\.dsh` |
| `<插件目录>/sessions.json` | 令牌存不下，跨端登录失效 | 相对插件目录解析 |
| `/proc/<pid>/cmdline` | Windows / macOS 没有 `/proc` | 三平台各一套：`/proc` / `ps` / PowerShell |
| `symlinkSync` 建软链 | **Windows 普通用户 EPERM** | 软链 → junction → 复制目录，三级降级 |

另外补了 `windowsHide: true`，不然 Windows 上每次拉子进程都弹个黑色控制台窗口。

### 关于符号链接

这三条降级路径不是凑数：

- **Linux / macOS / Android**：普通符号链接，一次就成
- **Windows**：符号链接要管理员权限或开发者模式，普通用户直接 `EPERM`。
  用 **junction**（目录联接）绕过 —— 它是重解析点，不需要特权
- **兜底**：连 junction 都失败（FAT32、网络盘、某些容器）就**复制整个目录**。
  占点空间，但任何文件系统都能用

实测在不支持软链的 FUSE 挂载上就是自动走到第三级，功能完全正常。

### 关于进程判活

不能只看 `process.kill(pid, 0)`。pid 会被系统复用，旧守护退出后这个号可能被别的程序占走，
单看「活着」会误判守护还在，于是不再拉起新的 —— 反代就彻底没了。

所以三个平台各读一份命令行做身份确认：

| 平台 | 方式 |
|---|---|
| Linux / Android | `/proc/<pid>/cmdline` |
| macOS | `ps -o command= -p <pid>` |
| Windows | PowerShell `Get-CimInstance Win32_Process`，失败退 `wmic` |

命令行读不到时（受限环境），退化成「端口能连上就算在岗」，宁可多起一个也不让反代缺失。

## 出问题

| 症状 | 原因 | 处理 |
|---|---|---|
| 横幅报「拒绝了我们的连接请求」 | 反代没起来 | 看 `$DSH_HOME/logs/freepi-lan-guard.log` |
| 角标不显示 | 没登录 | 在横幅里登录一次 |
| 角标显示「额度未知」 | `/me/stats` 没返回全 | 看 `freepi-lan.log` 里 `frame html` 那行 |
| 局域网打不开 | dsh web 只监听 127.0.0.1 | 装 `@xiazhi88/dshgo`（`--host 0.0.0.0` 会被直接拒绝） |
| 局域网能开但横幅空白 | 3081 被防火墙拦 | 放行私有网络 |
| 改了 `badge.js` 没生效 | 反代把脚本缓存在内存里了 | 杀掉 `freepi-proxy.mjs`，守护 15 秒内重拉 |
| 装了插件不加载 | 没重启引擎 | 重启 dsh |
| 隐藏横幅后模型调用报「Keep the Freepi bar in view」 | 0.3.4 之前的版本没有 gateway 覆盖 | 升级到 0.3.4+ |

从 0.3.4 起，本插件会把官方插件的模型调用改走反代（`gateway: http://127.0.0.1:8788`，
`FREEPI_GATEWAY` / `FREEPI_PROXY_PORT` 可覆盖）。反代转发前先补一拍 JIT 心跳，
上游的「横幅在线」状态在每次调用时必然新鲜——隐藏横幅和 freepi auto 模型可用不再互斥。
profile 自己的 patch 层应用更晚、优先级更高，需要直连上游时在那里覆盖即可。

从 0.3.6 起，隐藏横幅后 FreePi 额度改在**模型选择器旁边**显示，且只在选中 FreePi
模型时出现：浏览器半身观察到选择器 trigger 里的 `span[data-model-id]` 变成 FreePi
模型（provider id 为 `freepi`，或模型 id 命中 FreePi 目录——实测目录 id 为
`particle`、`deepseek-v4.1-flash`、`glm-5.3-flash`，均不含 freepi 字样）时，
把「FreePi 剩余 N%」胶囊直接插到该对话窗口的选择器按钮旁边，切走即移除。
MutationObserver 监听属性变化即时刷新、2 秒兜底轮询，多对话窗口各一枚。样式是
透明底彩色描边胶囊（剩余 >30% 绿、≤30% 橙、≤10% 红），跟随页面文字主题。
额度数据走同源路由 `/freepi-lan/quota`（60 秒轮询，令牌不出服务器），悬停看推算明细。

日志位置会自动选，顺序是 `FREEPI_LOG_DIR` → `$DSH_HOME/logs` → 系统临时目录 → 插件目录，
第一个能写的就用。启动时日志第一行会打印实际用的路径。

## 和插件市场的关系

插件市场卸载/重装 FreePi 会重写 `profile/package.json` 的 `bundles` 和 `dependencies`，
顺带把本插件挤掉，还可能被 `pnpm install` 清掉 `node_modules` 连接。

守护进程每 5 秒查一次，发现少了就按原样补回去，并在日志里记一行：

```
profile 配置被改动了，已修回：dependencies、bundles（引擎下次启动即恢复；当前进程不受影响）
```

注意是「下次启动恢复」。已经跑着的引擎不会热加载，所以重装 FreePi 之后要重启一次 dsh，
否则横幅会暂时消失。

## 环境变量

全部可选，异常环境（proot、容器、便携版）可以用它们手工指定：

| 变量 | 默认 | 说明 |
|---|---|---|
| `DSH_HOME` | `~/.dsh` | dsh 主目录 |
| `FREEPI_PROXY_PORT` | `8788` | 反代端口 |
| `FREEPI_PROXY_HOST` | `0.0.0.0` | 反代监听地址 |
| `FREEPI_UPSTREAM` | `https://api.freepi.ai` | 上游地址 |
| `FREEPI_PROXY_STORE` | 插件目录 | 会话令牌文件 |
| `FREEPI_LOG_DIR` | `$DSH_HOME/logs` | 日志目录 |
| `FREEPI_PROFILE_DIR` | `$DSH_HOME/profiles/web` | profile 目录 |
| `FREEPI_PROXY_LOG` | `1` | 设 `0` 关掉逐请求日志 |

## 注意

- `sessions.json` 是登录令牌，不打进包里，每台机器自己登录生成
- 角标数字带 `≈`，是本地推算值，别拿它当账单对
- 卸载不会自动杀掉守护和反代进程，重启引擎后就不再加载
