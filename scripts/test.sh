#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
node tests/connection.mjs
node tests/desktop-setup.mjs
node tests/desktop-runtime.mjs
bash tests/local-socket.sh
mkdir -p .local
VIBE_HOME=$(mktemp -d "$PWD/.local/run.XXXXXX")
export VIBE_HOME VIBE_PORT=${VIBE_TEST_PORT:-4681} VIBE_WEB_PORT=${VIBE_TEST_WEB_PORT:-4680}
export VIBE_TEST_PICK_DIRECTORY="$VIBE_HOME/我的项目 EAM"
mkdir "$VIBE_TEST_PICK_DIRECTORY"
export VIBE_LOCAL_GIT=1 VIBE_GIT_HOME="$VIBE_HOME/client" VIBE_GIT_FIXTURES="$VIBE_HOME/sources"
unset VIBE_DATABASE_URL VIBE_ANALYSIS VIBE_BIND VIBE_SERVER_URL VIBE_PUBLIC_ORIGIN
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
node tests/upload-limit.mjs devDesign
bash scripts/stop.sh
bash scripts/start.sh
node tests/check.mjs
bash scripts/test-restore.sh
node tests/schedule-api.mjs
node tests/schedule-browser.mjs
node tests/gantt-browser.mjs
bash scripts/stop.sh
# Recovery also covers administrators explicitly disabling the analysis UI.
VIBE_ANALYSIS=0 bash scripts/start.sh
node tests/schedule-restart.mjs
node tests/migrations-legacy.mjs
node tests/migrations.mjs
node tests/recovery.mjs
node tests/queries.mjs
