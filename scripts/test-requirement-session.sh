#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
unset VIBE_DATABASE_URL VIBE_BIND VIBE_PUBLIC_ORIGIN VIBE_TRUST_GATEWAY VIBE_ANALYSIS
unset VIBE_SESSIONS
export VIBE_PORT=4987 VIBE_WEB_PORT=4986
export VIBE_SERVER_URL="http://127.0.0.1:$VIBE_PORT"
export VIBE_DESKTOP="/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness"
test -x "$VIBE_DESKTOP"
mkdir -p .local/requirement-session-screens
VIBE_HOME=$(mktemp -d "$PWD/.local/req-session.XXXXXX")
export VIBE_HOME
cleanup(){
  VIBE_HOME="$VIBE_HOME/second" bash scripts/stop.sh
  bash scripts/stop.sh
  if [[ "$VIBE_HOME" == "$PWD/.local/req-session."* ]]; then rm -rf -- "$VIBE_HOME"; fi
}
trap cleanup EXIT
bash scripts/start.sh
export VIBE_SECOND_PORT=4988
VIBE_HOME="$VIBE_HOME/second" VIBE_PORT="$VIBE_SECOND_PORT" bash scripts/start-web.sh
export DSH_HOME="$VIBE_HOME/dsh"
cp -R "$DSH_HOME/profiles/web" "$DSH_HOME/profiles/desktop"
sed -i '' 's/dsh-profile-web/dsh-profile-desktop/' "$DSH_HOME/profiles/desktop/package.json"
if [[ ${1:-} == qa ]]; then
  node tests/knowledge-qa-desktop.mjs
  exit
fi
node tests/requirement-session-desktop.mjs
node tests/requirement-session-guards.mjs
