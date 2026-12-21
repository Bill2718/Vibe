#!/bin/bash
set -euo pipefail
unset VIBE_DATABASE_URL VIBE_BIND VIBE_SERVER_URL VIBE_PUBLIC_ORIGIN VIBE_TRUST_GATEWAY
export VIBE_ANALYSIS=1
cd "$(dirname "$0")/.."
mkdir -p .local
export VIBE_HOME="$(mktemp -d "$PWD/.local/ai.XXXXXX")"
export VIBE_PORT=4721 VIBE_WEB_PORT=4720
cleanup(){
  bash scripts/stop.sh
  mkdir -p .local/analysis-screens
  for file in "$VIBE_HOME"/analysis-*.png "$VIBE_HOME"/design-*.png; do
    if [ -f "$file" ]; then cp "$file" .local/analysis-screens/; fi
  done
  if [[ "$VIBE_HOME" == "$PWD/.local/ai."* ]]; then rm -rf "$VIBE_HOME"; fi
}
trap cleanup EXIT
if [[ ${1:-} == design ]]; then
  # Only the local form assistant uses the user's desktop Unix socket.
  # Start the API with an isolated home pointing to this run's own DSH profile.
  export VIBE_DESKTOP="${VIBE_DESKTOP:-/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness}"
  test -x "$VIBE_DESKTOP"
  export DSH_HOME="$VIBE_HOME/dsh" VIBE_SERVER_URL="http://127.0.0.1:$VIBE_PORT"
  ln -s dsh "$VIBE_HOME/.dsh"
  HOME="$VIBE_HOME" bash scripts/start-web.sh
fi
bash scripts/start.sh
if [[ "${1:-}" == testing ]]; then
  node tests/testing.mjs
  exit
fi
if [[ "${1:-}" == development ]]; then
  node tests/development.mjs
  exit
fi
if [[ "${1:-}" == design ]]; then
  cp -R "$DSH_HOME/profiles/web" "$DSH_HOME/profiles/desktop"
  sed -i '' 's/dsh-profile-web/dsh-profile-desktop/' "$DSH_HOME/profiles/desktop/package.json"
  node tests/design-browser.mjs
  exit
fi
node tests/analysis-api.mjs
node tests/analysis-browser.mjs
node tests/analysis-dialogue.mjs
node tests/analysis-guards.mjs
