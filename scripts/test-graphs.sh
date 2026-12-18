#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
unset VIBE_DATABASE_URL VIBE_BIND VIBE_PUBLIC_ORIGIN VIBE_TRUST_GATEWAY VIBE_ANALYSIS
mkdir -p .local
export VIBE_PORT="${VIBE_GRAPH_TEST_PORT:-4883}"
export VIBE_WEB_PORT="$VIBE_PORT"
VIBE_HOME=$(mktemp -d "$PWD/.local/graphs.XXXXXX")
export VIBE_HOME
cleanup() {
  bash scripts/stop.sh
  if [[ "$VIBE_HOME" == "$PWD/.local/graphs."* ]]; then rm -rf -- "$VIBE_HOME"; fi
}
trap cleanup EXIT
bash scripts/start-web.sh
node tests/graph-local-migration.mjs
node tests/graphs.mjs || { tail -30 "$VIBE_HOME/api.log"; exit 1; }
node tests/graph-local-sync.mjs || { tail -30 "$VIBE_HOME/api.log"; exit 1; }
node tests/graph-browser.mjs
node tests/first-delivery-browser.mjs
node tests/graph-desktop-sync.mjs
