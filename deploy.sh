#!/bin/sh
# 安全部署：仓库副本 -> 线上插件目录
#
# 为什么需要它：仓库形态和部署形态不是一回事。仓库里有 README / install 脚本 /
# paths.mjs 这类只有安装时才用到的文件，线上目录只有运行期文件。手工 cp 单个
# 文件过去，很容易把一个 import 了仓库独有模块的文件扔进线上目录，代理启动即崩，
# 而看门狗只会无脑重启它 —— 于是 8788 永远起不来，所有设备的横幅一起消失。
#
# 这个脚本做四件事：
#   1. 语法检查（node --check）
#   2. 依赖完备性检查：文件 import 的相对模块，目标目录最终是否拿得到
#   3. 白名单整批部署 + 备份（绝不碰 sessions.json 和 package.json）
#   4. 用临时端口做冒烟测试，起不来或不会回 HTTP 就自动回滚
#
# 用法：
#   ./deploy.sh              部署到 $DSH_HOME/plugins/dsh-freepi-lan
#   ./deploy.sh <目标目录>    部署到指定目录
#   DSH_DEPLOY_NO_RESTART=1 ./deploy.sh   只部署不重启线上

set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
DSH_ROOT=${DSH_HOME:-$HOME/.dsh}
DEST=${1:-$DSH_ROOT/plugins/dsh-freepi-lan}

# 运行期文件白名单。sessions.json（登录令牌）和 package.json（线上版本号）
# 刻意不在列表里 —— 它们属于那一台设备自己，不该被覆盖。
FILES="freepi-proxy.mjs guard.mjs index.js badge.js usage.mjs paths.mjs proc.mjs cordis.patch.yml"

PORT=${FREEPI_PROXY_PORT:-8788}
SMOKE=$((PORT + 10000))
STAMP=$(date +%Y%m%d-%H%M%S)
BACKUP="$DEST.bak-$STAMP"

die() { echo "[X] $1" >&2; exit 1; }

[ -d "$DEST" ] || die "目标目录不存在：$DEST（先运行一次 dsh web 让插件装好）"
command -v node >/dev/null 2>&1 || die "找不到 node"
command -v curl >/dev/null 2>&1 || die "找不到 curl"

# ── 1. 语法检查 ────────────────────────────────────────────────────────────
echo "[1/5] 语法检查"
for f in $FILES; do
  [ -f "$HERE/$f" ] || continue
  case "$f" in
    *.mjs) node --check "$HERE/$f" || die "$f 语法错误，已中止（线上未改动）" ;;
  esac
done
echo "      ok"

# ── 2. 依赖完备性 ──────────────────────────────────────────────────────────
# node --check 只查语法，不解析 import 目标存不存在 —— 上次就是这样漏掉的。
echo "[2/5] 依赖完备性"
for f in $FILES; do
  [ -f "$HERE/$f" ] || continue
  case "$f" in *.mjs) ;; *) continue ;; esac
  for dep in $(sed -n "s/.*from[[:space:]]*'\.\/\([^']*\)'.*/\1/p" "$HERE/$f" 2>/dev/null); do
    if [ ! -f "$HERE/$dep" ]; then
      die "$f 引用了 ./$dep，但源目录没有这个文件"
    fi
    # 部署是整批白名单同步，所以只要源目录有、且在白名单里，目标目录就会有。
    case " $FILES " in
      *" $dep "*) ;;
      *) die "$f 引用了 ./$dep，但它不在部署白名单 FILES 里 —— 请先把它加进去" ;;
    esac
  done
done
echo "      ok"

# ── 3. 备份 + 部署 ─────────────────────────────────────────────────────────
echo "[3/5] 备份 -> $BACKUP"
cp -a "$DEST" "$BACKUP" || die "备份失败，已中止（线上未改动）"

echo "[4/5] 部署 ${FILES}"
for f in $FILES; do
  [ -f "$HERE/$f" ] || continue
  cp "$HERE/$f" "$DEST/$f" || die "拷贝 $f 失败"
done
echo "      ok"

# ── 4. 冒烟测试（临时端口，不碰线上 8788）────────────────────────────────
echo "[5/5] 冒烟测试（127.0.0.1:$SMOKE）"
SMOKE_LOG=$(mktemp)
TMPSTORE=$(mktemp)
rollback() {
  echo "[X] $1" >&2
  tail -6 "$SMOKE_LOG" >&2 || true
  cp -a "$BACKUP/." "$DEST/" 2>/dev/null || true
  rm -f "$SMOKE_LOG" "$TMPSTORE"
  echo "[!] 已回滚到部署前版本" >&2
  exit 1
}

FREEPI_PROXY_PORT=$SMOKE \
FREEPI_PROXY_HOST=127.0.0.1 \
FREEPI_PROXY_STORE=$TMPSTORE \
  node "$DEST/freepi-proxy.mjs" >"$SMOKE_LOG" 2>&1 &
SP=$!
sleep 3
kill -0 "$SP" 2>/dev/null || rollback "冒烟失败：代理启动即退出"

# curl 失败时 -w 已经输出 000；若再加 `|| echo 000` 会得到 "000000"，
# 让 [ != "000" ] 假通过、把没起来的服务报成成功。这里统一收敛成三位码。
CODE=$(curl -s -m 5 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$SMOKE/dsh/frame" 2>/dev/null || true)
CODE=${CODE:-000}
kill "$SP" 2>/dev/null || true
wait "$SP" 2>/dev/null || true
rm -f "$SMOKE_LOG" "$TMPSTORE"

case "$CODE" in
  2??|3??|4??) : ;;                       # 有真实 HTTP 响应即算起来（401/403 也是引擎在答）
  *) rollback "冒烟失败：端口 $SMOKE 无 HTTP 响应（$CODE）" ;;
esac
echo "      ok（HTTP $CODE）"

# ── 5. 重启线上（交给看门狗拉起，不自己 setsid）────────────────────────────
if [ "${DSH_DEPLOY_NO_RESTART:-0}" = "1" ]; then
  echo "[✓] 部署完成（未重启，线上仍是旧进程）"
  exit 0
fi

echo "[+] 重启线上代理"
OLD=$(ps -eo pid,args | awk '$3 ~ /freepi-proxy\.mjs$/ {print $1}')
if [ -n "$OLD" ]; then
  for p in $OLD; do kill "$p" 2>/dev/null || true; done
fi

# guard.mjs 每 15 秒把 8788 拉回来；最多等 30 秒。
i=0
while [ "$i" -lt 30 ]; do
  sleep 1
  i=$((i + 1))
  NOW=$(curl -s -m 2 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/dsh/frame" 2>/dev/null || true)
  NOW=${NOW:-000}
  case "$NOW" in
    2??|3??|4??)
      echo "[✓] 线上 http://127.0.0.1:$PORT 已恢复（HTTP $NOW，等待 ${i}s）"
      echo "[✓] 备份保留在 $BACKUP"
      exit 0 ;;
  esac
done

echo "[!] 线上 30 秒内未恢复，看门狗可能没在跑。检查：" >&2
echo "    ps -eo pid,args | awk '\$3 ~ /guard\\.mjs\$/'" >&2
echo "    tail -20 /tmp/freepi-lan.log" >&2
exit 1
