#!/bin/sh
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
script=install-desktop.mjs
if [ "${1:-}" = --check ]; then exec node "$here/check-desktop-package.mjs"; fi
for app in "${VIBE_DSH_DIR:-}" "/Applications/DeepSeek Harness.app" "$HOME/Applications/DeepSeek Harness.app" /opt/DeepSeek\ Harness /opt/deepseek-harness; do
  [ -n "$app" ] || continue
  for runtime in "$app/Contents/Resources" "$app/resources"; do
    node="$runtime/runtime/primary-runtime/dependencies/node/bin/node"
    if [ -x "$node" ]; then exec "$node" "$here/$script"; fi
  done
done
echo '未找到 DSH 内置 Node.js。请先安装并启动桌面版一次，非默认安装位置可通过 VIBE_DSH_DIR 指定应用路径。' >&2
exit 1
