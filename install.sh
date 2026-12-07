#!/bin/sh
# 通用安装器入口（Linux / macOS / Android proot）
cd "$(dirname "$0")" || exit 1
command -v node >/dev/null 2>&1 || { echo "[X] 找不到 node，先装 Node.js 18+"; exit 1; }
exec node install.mjs "$@"
