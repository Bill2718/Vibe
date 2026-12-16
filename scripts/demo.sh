#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
export VIBE_HOME="$PWD/.local/demo" VIBE_PORT=4691 VIBE_WEB_PORT=4690
if [ "${1:-}" = stop ]; then exec bash scripts/stop.sh; fi
bash scripts/start.sh
if [ ! -f "$VIBE_HOME/.seeded" ]; then node scripts/example.mjs; fi
