#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .local
VIBE_HOME=$(mktemp -d "$PWD/.local/git.XXXXXX")
export VIBE_HOME
export VIBE_PORT="${VIBE_GIT_TEST_PORT:-4831}" VIBE_WEB_PORT="${VIBE_GIT_TEST_WEB_PORT:-4830}"
export VIBE_LOCAL_GIT=1 VIBE_GIT_HOME="$VIBE_HOME/client" VIBE_GIT_FIXTURES="$VIBE_HOME/sources"
unset VIBE_DATABASE_URL VIBE_ANALYSIS VIBE_BIND VIBE_SERVER_URL VIBE_PUBLIC_ORIGIN
cleanup() {
  bash scripts/stop.sh
  if [[ "$VIBE_HOME" == "$PWD/.local/git."* ]]; then rm -r -- "$VIBE_HOME"; fi
}
trap cleanup EXIT
bash scripts/start.sh
node tests/git-tasks.mjs
HOME="$VIBE_HOME/desktop-test" node tests/desktop-git.mjs
