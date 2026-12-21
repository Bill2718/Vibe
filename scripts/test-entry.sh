#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
unset VIBE_DATABASE_URL VIBE_BIND VIBE_ANALYSIS VIBE_TRUST_GATEWAY
mkdir -p .local
export VIBE_HOME
VIBE_HOME=$(mktemp -d "$PWD/.local/entry.XXXXXX")
export VIBE_PORT="${VIBE_ENTRY_API_PORT:-4911}" VIBE_WEB_PORT="${VIBE_ENTRY_DSH_PORT:-4910}"
export VIBE_SERVER_URL="http://127.0.0.1:$VIBE_PORT"
export VIBE_PUBLIC_ORIGIN="$VIBE_SERVER_URL"
cleanup() {
  if [[ -d "$VIBE_HOME/second" ]]; then VIBE_HOME="$VIBE_HOME/second" bash scripts/stop.sh; fi
  bash scripts/stop.sh
  if [[ "$VIBE_HOME" == "$PWD/.local/entry."* ]]; then rm -r -- "$VIBE_HOME"; fi
}
trap cleanup EXIT
# Boot the independent service before installing or starting DSH.
bash scripts/start-web.sh
if VIBE_HOME="$VIBE_HOME/second" bash scripts/start-web.sh >"$VIBE_HOME/conflict.log" 2>&1; then
  echo "第二个目录不应把原实例的健康响应当作启动成功" >&2
  exit 1
fi
grep -Fq "$VIBE_PORT" "$VIBE_HOME/conflict.log"
VIBE_HOME="$VIBE_HOME/second" bash scripts/stop.sh
curl --fail --silent --max-time 5 "$VIBE_SERVER_URL/vibe/api/health" | grep -q '"ok":true'
echo 'PASS occupied port cannot masquerade as a new instance, original API remains available'
node tests/entry.mjs standalone
bash scripts/start.sh
node tests/entry.mjs both
VIBE_WEB_PORT="$VIBE_PORT" node tests/workbench-browser.mjs
