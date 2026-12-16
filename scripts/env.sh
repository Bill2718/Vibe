set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
export VIBE_HOME="${VIBE_HOME:-$PWD/.local}"
export VIBE_PORT="${VIBE_PORT:-4671}" VIBE_WEB_PORT="${VIBE_WEB_PORT:-4670}"
export DSH_HOME="$VIBE_HOME/dsh"
export PGHOST="$VIBE_HOME/socket" PGPORT=56710 PGDATABASE=vibe PGUSER=vibe
unset PGSERVICE PGHOSTADDR PGOPTIONS
mkdir -p "$VIBE_HOME" "$DSH_HOME" "$PGHOST" "$VIBE_HOME/sources"
chmod 700 "$VIBE_HOME" "$PGHOST"
pgdir="$VIBE_HOME/postgres"
start_db(){
  if [ ! -e "$pgdir/PG_VERSION" ]; then
    initdb -D "$pgdir" -U vibe --auth-local=trust --auth-host=reject --encoding=UTF8 --locale=C >/dev/null
  fi
  if ! pg_ctl -D "$pgdir" status >/dev/null 2>&1; then
    pg_ctl -D "$pgdir" -l "$VIBE_HOME/db.log" -o "-h '' -k '$PGHOST' -p $PGPORT" -w start
  fi
  if ! psql -X -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname='vibe'" | grep -q 1; then createdb vibe; fi
}
