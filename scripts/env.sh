set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
export VIBE_HOME="${VIBE_HOME:-$PWD/.local}"
export VIBE_PORT="${VIBE_PORT:-4671}" VIBE_WEB_PORT="${VIBE_WEB_PORT:-4670}"
export DSH_HOME="$VIBE_HOME/dsh"
export PGHOST="$VIBE_HOME/socket" PGPORT=56710 PGDATABASE=vibe PGUSER=vibe
unset PGSERVICE PGHOSTADDR PGOPTIONS
mkdir -p "$VIBE_HOME" "$DSH_HOME" "$PGHOST"
chmod 700 "$VIBE_HOME" "$PGHOST"
pgdir="$VIBE_HOME/postgres"
# The fifth line of a local PostgreSQL postmaster.pid is the first socket
# directory. Only accept our own private short directory for a running DB.
vibe_private_socket() {
  [[ "$1" =~ ^/tmp/vibe-pg\.[a-zA-Z0-9]{8}$ && -d "$1" && -O "$1" && ! -L "$1" ]]
}
if [[ -r "$pgdir/postmaster.pid" ]] && pg_ctl -D "$pgdir" status >/dev/null 2>&1; then
  running_socket=$(sed -n '5p' "$pgdir/postmaster.pid")
  if vibe_private_socket "$running_socket"; then PGHOST="$running_socket"; fi
fi
vibe_needs_short_socket() {
  # sockaddr_un counts bytes, so a short CJK path can already exceed the limit.
  local LC_ALL=C
  local address="$PGHOST/.s.PGSQL.$PGPORT"
  [[ ${#address} -gt 103 || "$PGHOST" != /* || "$PGHOST" == *"'"* || "$PGHOST" == *","* ]]
}
wait_for_vibe_service() {
  local label="$1" url="$2" pid deadline=$((SECONDS + 120))
  shift 2
  pid=$(cat "$VIBE_HOME/$label.pid")
  while (( SECONDS < deadline )); do
    if ! kill -0 "$pid" 2>/dev/null; then
      echo "Vibe $label 启动进程已退出。请检查 $VIBE_HOME/$label.log" >&2
      return 1
    fi
    if [[ "$label" == api ]] && ! grep -Fxq "Vibe management API listening $VIBE_PORT" "$VIBE_HOME/api.log"; then
      if grep -q '^Vibe management API listening ' "$VIBE_HOME/api.log"; then
        echo "该目录的服务已使用其他端口。请先停止原服务或切换 VIBE_HOME。" >&2
        return 1
      fi
      sleep 0.25
      continue
    fi
    if curl -sf --max-time 2 "$@" "$url" | grep -Eq '"ok"[[:space:]]*:[[:space:]]*true' &&
      kill -0 "$pid" 2>/dev/null; then return 0; fi
    sleep 0.25
  done
  echo "Vibe $label 等待 120 秒后仍未就绪。请检查 $VIBE_HOME/$label.log" >&2
  return 1
}
start_db(){
  if [ ! -e "$pgdir/PG_VERSION" ]; then
    initdb -D "$pgdir" -U vibe --auth-local=trust --auth-host=reject --encoding=UTF8 --locale=C >/dev/null
  fi
  if ! pg_ctl -D "$pgdir" status >/dev/null 2>&1; then
    if vibe_needs_short_socket; then PGHOST=$(mktemp -d /tmp/vibe-pg.XXXXXXXX); fi
    if ! pg_ctl -D "$pgdir" -l "$VIBE_HOME/db.log" -o "-h '' -k '$PGHOST' -p $PGPORT" -w start; then
      if vibe_private_socket "$PGHOST"; then rmdir "$PGHOST" 2>/dev/null || true; fi
      echo "PostgreSQL 启动失败。请检查 $VIBE_HOME/db.log" >&2
      return 1
    fi
  fi
  if ! psql -X -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname='vibe'" | grep -q 1; then createdb vibe; fi
}
