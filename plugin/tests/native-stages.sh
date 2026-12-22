#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
unset created VIBE_PUBLIC_ORIGIN VIBE_TRUST_GATEWAY VIBE_BIND PGHOSTADDR PGSERVICE PGOPTIONS
export PGHOST="${VIBE_TEST_SOCKET:-$PWD/.local/socket}" PGUSER=vibe PGPORT=56710
if [[ -z "${VIBE_TEST_SOCKET:-}" && -f "$PWD/.local/postgres/postmaster.pid" ]]; then
  PGHOST=$(VIBE_HOME="$PWD/.local"; source scripts/env.sh; printf '%s' "$PGHOST")
fi
[[ "$PGHOST" == /* && -S "$PGHOST/.s.PGSQL.$PGPORT" ]]
VIBE_HOME=$(mktemp -d /tmp/vibe-native-stages.XXXXXXXX)
PGDATABASE="vibe_skills_$(node -p 'require("node:crypto").randomBytes(10).toString("hex")')"
export VIBE_HOME PGDATABASE
cleanup(){
  if [[ -n ${pid:-} ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" || true; fi
  if [[ -n ${created:-} ]]; then dropdb --maintenance-db=postgres "$PGDATABASE"; fi
  rm -rf -- "$VIBE_HOME"
}
trap cleanup EXIT
createdb --maintenance-db=postgres "$PGDATABASE"
created=1
VIBE_DATABASE_URL=$(node -p '"postgresql://vibe@localhost:56710/"+process.env.PGDATABASE+"?host="+encodeURIComponent(process.env.PGHOST)')
export VIBE_DATABASE_URL VIBE_ADMIN_USERNAME=admin VIBE_STAGE_PILOT=1
unset VIBE_ADMIN_PASSWORD VIBE_REQUIREMENT_PILOT
export VIBE_PORT=49781 VIBE_WEB_PORT=49781 VIBE_SERVER_URL=http://127.0.0.1:49781
node server/main.ts &
pid=$!
for i in {1..50}; do
  kill -0 "$pid"
  if [[ -f $VIBE_HOME/access.txt ]] && curl -sf "$VIBE_SERVER_URL/vibe/api/health" >/dev/null; then break; fi
  sleep 0.2
done
node plugin/tests/native-stages.mjs
