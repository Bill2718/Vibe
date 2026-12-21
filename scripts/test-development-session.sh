#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
unset VIBE_DATABASE_URL VIBE_BIND VIBE_PUBLIC_ORIGIN VIBE_TRUST_GATEWAY VIBE_ANALYSIS
export VIBE_SESSIONS=1 VIBE_PORT=4967 VIBE_WEB_PORT=4966
export VIBE_SERVER_URL="http://127.0.0.1:$VIBE_PORT"
export VIBE_DESKTOP="/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness"
test -x "$VIBE_DESKTOP"
mkdir -p .local/development-session-screens
VIBE_HOME=$(mktemp -d "$PWD/.local/dev.XXXXXX")
export VIBE_HOME
cleanup(){
  bash scripts/stop.sh
  if [[ "$VIBE_HOME" == "$PWD/.local/dev."* ]]; then rm -rf -- "$VIBE_HOME"; fi
}
trap cleanup EXIT
VIBE_ANALYSIS=1 bash scripts/start.sh
export DSH_HOME="$VIBE_HOME/dsh"
cp -R "$DSH_HOME/profiles/web" "$DSH_HOME/profiles/desktop"
sed -i '' 's/dsh-profile-web/dsh-profile-desktop/' "$DSH_HOME/profiles/desktop/package.json"
# Provision and verify through the same API the desktop profile connects to.
VIBE_WEB_PORT="$VIBE_PORT" node tests/development-session-desktop.mjs

node tests/development-session-guards.mjs
node tests/development-session-api.mjs
