# dsh-freepi-lan

Make the FreePi banner work when you open dsh over a LAN address, and share one login between phone and desktop.

One package. Works on Windows, macOS, Linux and Android. Requires **dsh** and **dsh-free-pi-official**.

[中文说明](README.md)

## Why this exists

The FreePi banner is an iframe pointing at `https://api.freepi.ai/dsh/frame`.
The upstream response carries this CSP header:

```
frame-ancestors http://127.0.0.1:* http://localhost:* dsh-app:
```

Only `127.0.0.1`, `localhost`, and the phone app may embed it.
Open `http://192.168.1.100:3081` from your desktop and the browser refuses to render the frame —
you get "refused to connect" instead of the banner.

This plugin runs a small local reverse proxy (default `0.0.0.0:8788`) that rewrites the CSP to
`frame-ancestors *`, and in the process also syncs the login session across devices.

## Install

Make sure dsh and `dsh-free-pi-official` are installed, and that you have **started `dsh web` at least once**
so it creates `~/.dsh/profiles/web`.

### One-click from the plugin page (easiest)

Open the plugin page in `dsh web` → Add plugin, enter:

```
github:389377616/dsh-freepi-lan
```

Restart the engine afterwards. Equivalent CLI:

```bash
dsh plugin add github:389377616/dsh-freepi-lan
```

### One command (clone install, recommended)

```bash
git clone https://github.com/389377616/dsh-freepi-lan.git
cd dsh-freepi-lan && node install.mjs
```

On Windows double-click `install.cmd`; on Linux / macOS / Android run `./install.sh`. Same result.

No git? Grab the tarball:

```bash
curl -L https://github.com/389377616/dsh-freepi-lan/archive/refs/heads/main.tar.gz | tar xz
cd dsh-freepi-lan-main && node install.mjs
```

### Manual

Drop the directory anywhere and run:

```bash
node install.mjs --dir ~/.dsh/profiles/web
```

Restart the engine afterwards.

Options:

| Command | Effect |
|---|---|
| `node install.mjs --check` | Environment check only, changes nothing |
| `node install.mjs --profile web` | Use a different profile name (default `web`) |
| `node install.mjs --dir /path` | Point at a profile directory directly |
| `node install.mjs --uninstall` | Remove from the profile |

Restart the engine afterwards.

## LAN access

**This is the step people miss, and there is more than one way to get it wrong.**

`dsh web` always binds `127.0.0.1`. Asking for all interfaces is rejected outright:

```
$ dsh web --host 0.0.0.0
error: --host 0.0.0.0 is an unspecified (wildcard) address, which is not supported:
binding every interface would expose remote code execution to the network;
bind one concrete IPv4 or IPv6 address instead
```

So do **not** count on `--host 0.0.0.0`. Install [`@xiazhi88/dshgo`](https://github.com/xiazhi88/dshgo) instead:

```bash
dsh plugin add @xiazhi88/dshgo
```

It forwards `127.0.0.1:3080` to `0.0.0.0:3081`, satisfies the `/api` Host/Origin fence,
and gives you a QR code plus mobile layout. After installing, the address is under
**Settings → LAN access**.

> These two plugins complement each other:
> `dshgo` makes the UI reachable from other devices;
> this plugin keeps the banner from showing "refused to connect" once it is reachable.
> With only `dshgo`, the UI loads over LAN but the banner is blank.
> With only this plugin, the banner is fine but nothing can reach it.

### Manual alternative

To try it without `dshgo`, bind one concrete interface and whitelist the authority:

```bash
dsh web --host 192.168.1.100 --port 3081 --trusted-host 192.168.1.100:3081
```

The downside: change networks and the command needs editing. That is exactly why `dshgo` exists.

### Find your address

```bash
ip addr      # Linux
ifconfig     # macOS
ipconfig     # Windows
```

Other devices go to `http://<that-ip>:3081`.

## What you get

After sign-in the banner auto-collapses (remembered across page loads). FreePi quota is shown
as a pill **next to the model picker**: while a FreePi model is selected, a pill appears to
the left of the picker — hover it for the full breakdown:

```
FreePi 剩余 83%
```

Hover breakdown:

```
总额 6000 credits / $0.4500
今日 158 次
↑7.6M ↓12K
已用≈1021 credits ($0.0766 按token估)
余额≈4979 credits
08:00 重置
```

Green outline above 30%, amber below 30%, red below 10%; the pill disappears the moment
you switch to another model. Before the banner is collapsed, the banner's account row
also shows a badge (injected by `badge.js` into the banner page).

## How the quota is derived

The upstream API has a trap: `remaining_credits_today` is refilled to 4000 each day and then
**never decremented**. Compute from it and you always see 100%.

The real numbers have to be derived:

```
unit  = cap_usd_today / allowance_credits = $0.3 / 4000 = $0.000075
total = (allowance_credits + bonus_credits) * unit = 6000 * $0.000075 = $0.45
used  = max( spent_usd_today , today_tokens * lifetime_avg_price )
left  = total - used
```

That `max` is essential. Upstream settlement lags badly: after 7.6M tokens in a day,
`spent_usd_today` reported `$0.0000099` while the token count implies `$0.0766` — **a 7700× gap**.
Trusting the settled figure alone leaves the badge pinned at 99.998%.
The `≈` in the badge is a reminder that this is an estimate, not an invoice.

## Components

| File | Role |
|---|---|
| `freepi-proxy.mjs` | The proxy. Rewrites CSP, injects the session, serves the badge script; records the model field to state.json before forwarding `/v1/` |
| `guard.mjs` | Background watchdog. Relaunches the proxy within 15s; repairs profile config within 5s |
| `badge.js` | The quota badge, runs in the browser inside the banner |
| `index.js` | Plugin host half. Serves same-origin routes `/freepi-lan/state`, `/freepi-lan/models`, `/freepi-lan/quota` (the session token never leaves the server) |
| `client.js` | Browser half. Collapses the banner + pure-DOM quota pill next to the model picker |

Supporting modules:

| File | Role |
|---|---|
| `paths.mjs` | Cross-platform paths. Everything follows `DSH_HOME`, overridable by env vars |
| `proc.mjs` | Cross-platform process identity checks |
| `install.mjs` | Installer |
| `usage.mjs` | Query quota from the CLI |

## What cross-platform actually required

The original had five Linux-only assumptions:

| Original | What breaks elsewhere | Now |
|---|---|---|
| `/tmp/xxx.log` | No such dir on Windows, fails at startup | `os.tmpdir()`, preferring `%DSH_HOME%\logs` |
| `<DSH_HOME>/profiles/web` | Path doesn't exist, config guard silently dies | Follows `DSH_HOME`, defaults to `%USERPROFILE%\.dsh` |
| `<plugin dir>/sessions.json` | Token can't be saved, cross-device login breaks | Resolved relative to the plugin |
| `/proc/<pid>/cmdline` | No `/proc` on Windows or macOS | Three backends: `/proc`, `ps`, PowerShell |
| `symlinkSync` | **EPERM for normal Windows users** | Symlink → junction → directory copy |

Plus `windowsHide: true`, otherwise every child process spawns a console window on Windows.

### About the symlink fallback

The three-tier fallback is not padding:

- **Linux / macOS / Android** — plain symlink, works first try
- **Windows** — symlinks need admin rights or Developer Mode; a normal user gets `EPERM`.
  A **junction** (directory reparse point) sidesteps this without privileges
- **Last resort** — if even junctions fail (FAT32, network drives, some containers),
  the plugin directory is **copied** into place. Costs a little disk, works on any filesystem

Tested on a FUSE mount that rejects symlinks: it falls through to tier three and works fine.

### About process checks

`process.kill(pid, 0)` alone is not enough. PIDs get recycled — after the old guard exits,
that number can be taken by an unrelated process. Seeing "alive" then wrongly concludes the
guard is running, so a new one is never started, and the proxy stays dead.

So each platform reads the command line to confirm identity:

| Platform | Method |
|---|---|
| Linux / Android | `/proc/<pid>/cmdline` |
| macOS | `ps -o command= -p <pid>` |
| Windows | PowerShell `Get-CimInstance Win32_Process`, falling back to `wmic` |

When the command line can't be read (locked-down environments), it degrades to "port responds
means alive" — better to start a redundant guard (which exits on `EADDRINUSE`) than to have no proxy.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Banner says "refused to connect" | Proxy not running | Check `$DSH_HOME/logs/freepi-lan-guard.log` |
| No badge | Not logged in | Log in once in the banner |
| Badge says "额度未知" | `/me/stats` incomplete | Look for the `frame html` line in `freepi-lan.log` |
| LAN address unreachable | Engine bound to 127.0.0.1 | Add `--host 0.0.0.0` |
| LAN loads but banner blank | Firewall blocking 3081 | Allow it on private networks |
| Edited `badge.js`, no effect | Proxy caches the script in memory | Kill `freepi-proxy.mjs`; the guard restarts it within 15s |
| Plugin not loaded | Engine not restarted | Restart dsh |

Log directory is chosen automatically: `FREEPI_LOG_DIR` → `$DSH_HOME/logs` → system temp →
plugin directory, first writable one wins. The first log line prints the path actually used.

## Interaction with the plugin marketplace

Uninstalling or reinstalling FreePi from the marketplace rewrites `profile/package.json`
(`bundles` and `dependencies`), which can evict this plugin, and a real `pnpm install` can wipe
the `node_modules` link. The guard checks every 5 seconds and repairs both, logging:

```
profile 配置被改动了，已修回：dependencies、bundles（引擎下次启动即恢复；当前进程不受影响）
```

Note "restored on next start". A running engine does not hot-reload, so restart dsh after
reinstalling FreePi, or the banner will be missing until you do.

## Environment variables

All optional; useful for unusual setups (proot, containers, portable installs):

| Variable | Default | Meaning |
|---|---|---|
| `DSH_HOME` | `~/.dsh` | dsh home directory |
| `FREEPI_PROXY_PORT` | `8788` | Proxy port |
| `FREEPI_PROXY_HOST` | `0.0.0.0` | Proxy bind address |
| `FREEPI_UPSTREAM` | `https://api.freepi.ai` | Upstream base URL |
| `FREEPI_PROXY_STORE` | plugin directory | Session token file |
| `FREEPI_LOG_DIR` | `$DSH_HOME/logs` | Log directory |
| `FREEPI_PROFILE_DIR` | `$DSH_HOME/profiles/web` | Profile directory |
| `FREEPI_PROXY_LOG` | `1` | Set to `0` to silence per-request logging |

## Notes

- `sessions.json` holds a login token and is gitignored. Each machine generates its own.
- Badge numbers carry `≈`. They are local estimates, not billing figures.
- Uninstalling does not kill the guard or proxy; they stop loading after an engine restart.

## License

MIT
