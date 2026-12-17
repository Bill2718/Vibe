// Generate a standalone DBA script from the exact migrations used by server/core.ts.
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
const directory = new URL('../server/migrations/', import.meta.url)
const files = readdirSync(directory).filter(name => /^\d+[-_].+\.sql$/.test(name)).sort()
const name = '015-multi-repository.sql'
const migrations = files.slice(0, files.indexOf(name) + 1).map(file => {
  const sql = readFileSync(new URL(file, directory), 'utf8')
  if (!/^[\w.-]+$/.test(file) || sql.includes('$vibe$')) throw Error('Unexpected migration format')
  return { file, sql, checksum: createHash('sha256').update(sql).digest('hex') }
})
const current = migrations.pop()
if (current?.file !== name || migrations.length !== 14) throw Error('Expected migrations 001 through 015')
const prerequisites = migrations.map(m => "    ('" + m.file + "', '" + m.checksum + "')").join(',\n')
process.stdout.write(`-- Vibe PostgreSQL upgrade 014 -> 015. Back up first and stop old writers.
-- Run with psql -X -v ON_ERROR_STOP=1 -f Vibe-db-014-to-015.sql
-- Optional: the matching server applies this migration automatically.
BEGIN;
SELECT pg_advisory_xact_lock(868601);
DO $vibe$
DECLARE previous text;
BEGIN
  IF EXISTS (
    SELECT 1 FROM (VALUES
${prerequisites}
    ) AS expected(name, checksum)
    LEFT JOIN schema_migrations m USING(name)
    WHERE m.checksum IS DISTINCT FROM expected.checksum
  ) THEN
    RAISE EXCEPTION 'Vibe requires matching migrations 001 through 014';
  END IF;
  SELECT checksum INTO previous FROM schema_migrations WHERE name='${name}';
  IF FOUND THEN
    IF previous IS DISTINCT FROM '${current.checksum}' THEN
      RAISE EXCEPTION 'Migration 015 checksum mismatch';
    END IF;
    RAISE NOTICE 'Vibe migration 015 already applied';
    RETURN;
  END IF;
${current.sql.trimEnd().split('\n').map(line => '  ' + line).join('\n')}
  INSERT INTO schema_migrations(name, checksum) VALUES ('${name}', '${current.checksum}');
END;
$vibe$;
COMMIT;
`)
