#!/bin/bash
# Use a private disposable database. The path fits in 103 characters but
# exceeds 103 bytes on macOS, even when the checkout itself has a short name.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
sandbox=$(mktemp -d /tmp/vibe-path.XXXXXXXX)
export VIBE_HOME="$sandbox/本机测试 项目数据/开发环境/本机资料/测试与验收/独立服务器"
unset VIBE_DATABASE_URL PGSERVICE PGHOSTADDR PGOPTIONS
cleanup() {
  bash scripts/stop.sh
  rm -rf -- "$sandbox"
}
trap cleanup EXIT
(
  source scripts/env.sh
  start_db
  [[ -S "$PGHOST/.s.PGSQL.$PGPORT" && -O "$PGHOST" && ! -L "$PGHOST" ]]
  [[ "$(psql -XAtc 'show listen_addresses')" == '' ]]
  psql -X -v ON_ERROR_STOP=1 -c 'CREATE TABLE local_path_check AS SELECT 42 AS n' >/dev/null
  printf '%s\n' "$PGHOST" > "$sandbox/first"
)
check_readback() {
  source scripts/env.sh
  start_db
  [[ "$(psql -XAtc 'select n from local_path_check')" == 42 ]]
  env -u PGHOST -u VIBE_DATABASE_URL node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { db } from './server/core.ts'
import { localSocket } from './server/local-postgres.ts'
try {
  const { rows } = await db.query('select n, inet_server_addr() as addr from local_path_check')
  assert.deepEqual(rows, [{ n: 42, addr: null }])
  const home = process.env.VIBE_HOME + '/test-config'
  mkdirSync(home + '/postgres', { recursive: true })
  const setTarget = directory => writeFileSync(home + '/postgres/postmaster.pid', '\n\n\n\n' + directory + '\n')
  setTarget('/tmp')
  assert.equal(localSocket(home), home + '/socket')
  const insecure = mkdtempSync('/tmp/vibe-pg.AB')
  try {
    setTarget(insecure)
    chmodSync(insecure, 0o755)
    assert.throws(() => localSocket(home), /当前用户独占/)
    rmSync(insecure, { recursive: true })
    symlinkSync(home, insecure)
    assert.throws(() => localSocket(home), /当前用户独占/)
  } finally {
    rmSync(insecure, { recursive: true, force: true })
  }
} finally {
  await db.end()
}
JS
  printf '%s\n' "$PGHOST" > "$sandbox/current"
}
(check_readback)
cmp "$sandbox/first" "$sandbox/current"
bash scripts/stop.sh
[[ ! -e "$(cat "$sandbox/first")" ]]
(check_readback)
bash scripts/stop.sh
[[ ! -e "$(cat "$sandbox/current")" ]]
echo 'PASS private long UTF-8 PostgreSQL path, reuse, restart, persistent data and temporary socket cleanup'
