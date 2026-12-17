#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
unset VIBE_DATABASE_URL VIBE_BIND VIBE_PUBLIC_ORIGIN VIBE_TRUST_GATEWAY
export VIBE_PORT="${VIBE_FIRST_DELIVERY_PORT:-4893}"
export VIBE_WEB_PORT="$VIBE_PORT"
mkdir -p .local
VIBE_HOME="$(mktemp -d "$PWD/.local/first-delivery.XXXXXX")"
export VIBE_HOME
trap 'bash scripts/stop.sh' EXIT
git clone -q "${VIBE_FIRST_DELIVERY_SOURCE:?Supply the source repository analyzed by UA}" "$VIBE_HOME/sample"
bash scripts/start-web.sh
node tests/first-delivery.mjs
