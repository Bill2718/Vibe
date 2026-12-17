#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
unset VIBE_DATABASE_URL VIBE_BIND VIBE_PUBLIC_ORIGIN VIBE_TRUST_GATEWAY VIBE_ANALYSIS
export VIBE_SESSIONS=1 VIBE_PORT=4977 VIBE_WEB_PORT=4976
export VIBE_SERVER_URL="http://127.0.0.1:$VIBE_PORT"
export VIBE_DESKTOP="/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness"
test -x "$VIBE_DESKTOP"
mkdir -p .local/design-session-screens
VIBE_HOME=$(mktemp -d "$PWD/.local/design-session.XXXXXX")
export VIBE_HOME
cleanup(){
  bash scripts/stop.sh
  if [[ "$VIBE_HOME" == "$PWD/.local/design-session."* ]]; then rm -rf -- "$VIBE_HOME"; fi
}
trap cleanup EXIT
VIBE_ANALYSIS=1 bash scripts/start.sh
export DSH_HOME="$VIBE_HOME/dsh"
cp -R "$DSH_HOME/profiles/web" "$DSH_HOME/profiles/desktop"
sed -i '' 's/dsh-profile-web/dsh-profile-desktop/' "$DSH_HOME/profiles/desktop/package.json"
node tests/design-session-desktop.mjs
node tests/design-session-guards.mjs
