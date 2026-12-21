#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
unset VIBE_DATABASE_URL VIBE_ADMIN_PASSWORD VIBE_PUBLIC_ORIGIN VIBE_TRUST_GATEWAY VIBE_BIND VIBE_WEKNORA_FILE
export VIBE_PORT="${VIBE_DUAL_PORT:-49773}" VIBE_WEB_PORT="${VIBE_DUAL_PORT:-49773}"
export VIBE_HOME="$(mktemp -d /tmp/vibe-dual.XXXXXXXX)"
cleanup() {
  bash scripts/stop.sh
  if [[ "$VIBE_HOME" == /tmp/vibe-dual.* ]]; then rm -rf -- "$VIBE_HOME"; fi
}
trap cleanup EXIT
bash scripts/start-web.sh
node tests/dual-knowledge.mjs
