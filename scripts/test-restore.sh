#!/bin/bash
# Only invoked by test.sh, after the fixture API has finished writing.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "${VIBE_HOME:-}" == "$PWD/.local/run."* ]] || exit 2
source scripts/env.sh
src="$VIBE_HOME"
target=$(mktemp -d "$PWD/.local/restore.XXXXXX")
cleanup(){
  if [[ "${VIBE_HOME}" == "$target" ]]; then bash scripts/stop.sh; fi
  if [[ "$target" == "$PWD/.local/restore."* ]]; then rm -r -- "$target"; fi
}
trap cleanup EXIT
pg_dump -Fc --no-owner -f "$target/database.dump"
cp -R "$src/attachments" "$src/repos" "$src/sources" "$src/access.txt" "$target/"
inventory() {
  psql -X -At -v ON_ERROR_STOP=1 -c "
    SELECT tbl, count(*), md5(string_agg(payload,'' ORDER BY payload))
    FROM (
      SELECT 'records' AS tbl, to_jsonb(r)::text AS payload FROM records r
      UNION ALL SELECT 'requirements',to_jsonb(r)::text FROM requirements r
      UNION ALL SELECT 'records-times',to_jsonb(r)::text FROM record_times r
      UNION ALL SELECT 'time-history',to_jsonb(r)::text FROM time_history r
      UNION ALL SELECT 'receipts',to_jsonb(r)::text FROM submission_receipts r
      UNION ALL SELECT 'bindings',to_jsonb(r)::text FROM git_bindings r
      UNION ALL SELECT 'files',to_jsonb(r)::text FROM record_attachments r
    ) snapshots GROUP BY tbl ORDER BY tbl"
  (cd "$VIBE_HOME/attachments"; find . -type f -exec shasum -a 256 {} + | sort)
}
inventory > "$target/expected"
export VIBE_HOME="$target" VIBE_PORT="${VIBE_RESTORE_PORT:-4895}"
export VIBE_WEB_PORT="$VIBE_PORT"
source scripts/env.sh
start_db
pg_restore -d vibe --exit-on-error --no-owner "$target/database.dump"
psql -X -v ON_ERROR_STOP=1 -c 'TRUNCATE sessions'
inventory > "$target/actual"
diff -u "$target/expected" "$target/actual"
bash scripts/start-web.sh
node tests/check.mjs
echo 'PASS clean PostgreSQL restore, receipts, version chains, Git bindings, historical schedules and attachment hashes'
