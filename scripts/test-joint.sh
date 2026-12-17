#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
unset VIBE_DATABASE_URL VIBE_BIND VIBE_PUBLIC_ORIGIN VIBE_TRUST_GATEWAY
export VIBE_ANALYSIS=1 VIBE_SESSIONS=1 VIBE_PORT="${VIBE_JOINT_PORT:-4979}"
export VIBE_SERVER_URL="http://127.0.0.1:$VIBE_PORT" VIBE_WEB_PORT="$VIBE_PORT"
mkdir -p .local
VIBE_HOME=$(mktemp -d "$PWD/.local/joint.XXXXXX")
export VIBE_HOME
cleanup() {
  bash scripts/stop.sh
  if [[ "$VIBE_HOME" == "$PWD/.local/joint."* ]]; then rm -rf -- "$VIBE_HOME"; fi
}
trap cleanup EXIT
bash scripts/start-web.sh
node tests/joint-session.mjs
node tests/design-session-guards.mjs
node tests/development-session-api.mjs
node tests/joint-migration.mjs
