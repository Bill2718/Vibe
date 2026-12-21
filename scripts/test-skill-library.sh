#!/usr/bin/env bash
# Test only on a disposable database on the project's local PostgreSQL server.
set -euo pipefail
cd "$(dirname "$0")/.."
unset created VIBE_PUBLIC_ORIGIN VIBE_TRUST_GATEWAY VIBE_BIND PGHOSTADDR PGSERVICE PGOPTIONS
export PGHOST="${VIBE_TEST_SOCKET:-$PWD/.local/socket}" PGUSER=vibe PGPORT=56710
if [[ -z "${VIBE_TEST_SOCKET:-}" && -f "$PWD/.local/postgres/postmaster.pid" ]]; then
  PGHOST=$(VIBE_HOME="$PWD/.local"; source scripts/env.sh; printf '%s' "$PGHOST")
fi
[[ "$PGHOST" == /* && -S "$PGHOST/.s.PGSQL.$PGPORT" ]]
VIBE_HOME=$(mktemp -d /tmp/vibe-library.XXXXXXXX)
PGDATABASE="vibe_skills_$(node -p 'require("node:crypto").randomBytes(10).toString("hex")')"
export VIBE_HOME PGDATABASE
cleanup() {
  if [[ -n ${created:-} ]]; then dropdb --maintenance-db=postgres "$PGDATABASE"; fi
  rm -rf -- "$VIBE_HOME"
}
trap cleanup EXIT
createdb --maintenance-db=postgres "$PGDATABASE"
created=1
VIBE_DATABASE_URL=$(node -p '"postgresql://vibe@localhost:56710/"+process.env.PGDATABASE+"?host="+encodeURIComponent(process.env.PGHOST)')
VIBE_ADMIN_PASSWORD=$(node -p 'crypto.randomUUID()')
export VIBE_DATABASE_URL VIBE_ADMIN_USERNAME=admin VIBE_ADMIN_PASSWORD
unset VIBE_REQUIREMENT_PILOT VIBE_STAGE_PILOT
if [[ ${1:-} == stages || ${1:-} == live-stages ]]; then export VIBE_STAGE_PILOT=1; fi
if [[ ${1:-} == managed || ${1:-} == live || ${1:-} == formal ]]; then export VIBE_REQUIREMENT_PILOT=1; fi
if [[ ${1:-} == live-stages || ${1:-} == dsh || ${1:-} == managed || ${1:-} == live ]]; then
  bash scripts/test-skill-trial.sh "$1"
elif [[ ${1:-} == legacy-stages || ${1:-} == stages || ${1:-} == knowledge || ${1:-} == guards || ${1:-} == formal ]]; then
  export VIBE_WEKNORA_FILE="$VIBE_HOME/sources.json"
  export VIBE_PORT=49672 VIBE_WEB_PORT=49672 VIBE_SERVER_URL=http://127.0.0.1:49672
  unset VIBE_ADMIN_PASSWORD
  node server/main.ts &
  pid=$!
  trap 'kill "$pid" 2>/dev/null || true; wait "$pid" || true; cleanup' EXIT
  for i in {1..50}; do
    kill -0 "$pid"
    if [[ -f $VIBE_HOME/access.txt ]] && curl -sf "$VIBE_SERVER_URL/vibe/api/health" >/dev/null; then break; fi
    sleep 0.2
  done
  case "$1" in
    stages)
      if [[ ${VIBE_TEST_SIMULATE_TAP:-} == 1 ]]; then
        node --experimental-test-module-mocks tests/stage-sessions.mjs --simulate-tap
      else
        node tests/stage-sessions.mjs
      fi ;;
    formal) "${VIBE_TEST_RUNNER:-node}" tests/requirement-managed.mjs ;;
    knowledge) node tests/knowledge.mjs --api-only; node tests/knowledge-connection.mjs ;;
    legacy-stages)
      node tests/design-session-guards.mjs
      node tests/development-session-api.mjs ;;
    guards) node tests/requirement-session-guards.mjs ;;
  esac
else
  VIBE_STAGE_PILOT=1 VIBE_REQUIREMENT_PILOT=1 node tests/skill-library.mjs
fi
