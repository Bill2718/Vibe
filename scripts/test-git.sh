#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .local
VIBE_HOME=$(mktemp -d "$PWD/.local/git.XXXXXX")
export VIBE_HOME
export VIBE_PORT="${VIBE_GIT_TEST_PORT:-4831}" VIBE_WEB_PORT="${VIBE_GIT_TEST_PORT:-4831}"
export VIBE_DATABASE_URL= VIBE_PUBLIC_ORIGIN= VIBE_BIND=127.0.0.1
source scripts/env.sh

cleanup() {
  if [ -n "${vibe_api_pid:-}" ]; then
    kill "$vibe_api_pid" 2>/dev/null || true
    wait "$vibe_api_pid" 2>/dev/null || true
  fi
  pg_ctl -D "$pgdir" -m fast -w stop >/dev/null 2>&1 || true
  rm -rf "$VIBE_HOME"
}
trap cleanup EXIT
start_db
mkdir -p "$VIBE_HOME/bin"
export VIBE_TEST_GIT
VIBE_TEST_GIT=$(command -v git)
{
  printf '#!/bin/bash\n'
  printf 'gate=%q\n' "$VIBE_HOME/git-gate"
  printf 'git=%q\n' "$VIBE_TEST_GIT"
  cat <<'WRAPPER'
for arg in "$@"; do
  if [ "$arg" = 'ls-remote' ] && [ -f "$gate" ]; then
    touch "$gate.ready"
    for attempt in {1..200}; do
      [ ! -f "$gate" ] && break
      sleep 0.05
    done
    break
  fi
done
exec "$git" "$@"
WRAPPER
} > "$VIBE_HOME/bin/git"
chmod +x "$VIBE_HOME/bin/git"
PATH="$VIBE_HOME/bin:$PATH" node server/main.ts > "$VIBE_HOME/api.log" 2>&1 &
vibe_api_pid=$!
for attempt in {1..80}; do
  if curl -sf "http://127.0.0.1:$VIBE_PORT/vibe/api/health" >/dev/null; then break; fi
  kill -0 "$vibe_api_pid" 2>/dev/null || { cat "$VIBE_HOME/api.log"; exit 1; }
  sleep 0.1
done
node tests/git-tasks.mjs
