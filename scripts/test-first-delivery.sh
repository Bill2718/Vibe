#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
unset VIBE_DATABASE_URL VIBE_BIND VIBE_PUBLIC_ORIGIN VIBE_TRUST_GATEWAY
export VIBE_PORT="${VIBE_FIRST_DELIVERY_PORT:-4893}"
export VIBE_WEB_PORT="$VIBE_PORT"
mkdir -p .local
VIBE_HOME="$(mktemp -d "$PWD/.local/first-delivery.XXXXXX")"
export VIBE_HOME
cleanup() {
  bash scripts/stop.sh
  if [[ "$VIBE_HOME" == "$PWD/.local/first-delivery."* ]]; then rm -rf -- "$VIBE_HOME"; fi
}
trap cleanup EXIT
bash scripts/test-first-delivery-fixture.sh "$VIBE_HOME/sample"
bash scripts/start-web.sh
node tests/first-delivery.mjs
