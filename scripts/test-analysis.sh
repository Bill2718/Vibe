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
  node tests/design-browser.mjs
  exit
fi
node tests/analysis-api.mjs
node tests/analysis-browser.mjs
node tests/analysis-dialogue.mjs
node tests/analysis-guards.mjs
