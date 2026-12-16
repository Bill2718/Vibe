#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .local
VIBE_HOME=$(mktemp -d "$PWD/.local/run.XXXXXX")
export VIBE_HOME VIBE_PORT=4681 VIBE_WEB_PORT=4680
cleanup(){
  bash scripts/stop.sh
  mkdir -p .local/screens
  for image in "$VIBE_HOME"/*.png; do
    if [ -f "$image" ]; then cp "$image" .local/screens/; fi
  done
  if [[ "$VIBE_HOME" == "$PWD/.local/run."* ]]; then rm -rf "$VIBE_HOME"; fi
}
trap cleanup EXIT
bash scripts/start.sh
node tests/flow.mjs
node tests/upload-limit.mjs
bash scripts/stop.sh
bash scripts/start.sh
node tests/check.mjs
node tests/schedule-api.mjs
node tests/schedule-browser.mjs
node tests/gantt-browser.mjs
bash scripts/stop.sh
bash scripts/start.sh
node tests/schedule-restart.mjs
