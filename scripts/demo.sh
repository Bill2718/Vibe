#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
unset VIBE_DATABASE_URL VIBE_PUBLIC_ORIGIN VIBE_SERVER_URL VIBE_BIND VIBE_TRUST_GATEWAY
export VIBE_HOME="$PWD/.local/demo" VIBE_PORT=4691 VIBE_WEB_PORT=4690
if [ "${1:-}" = stop ]; then exec bash scripts/stop.sh; fi
bash scripts/start.sh
if [ ! -f "$VIBE_HOME/.seeded" ]; then node scripts/example.mjs; fi
