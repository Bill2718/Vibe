import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { db } from '../server/core.ts'

const c = await db.connect()
try {
  await c.query('BEGIN')
  await c.query(`
    CREATE TEMP TABLE system_graphs(sid int, mode text, mode_revision int, version int, runner_enabled boolean,
      owner_seen timestamptz, checked_at timestamptz, directory_binding text, local_digest text);
    CREATE TEMP TABLE graph_versions(sid int, version int, source_mode text);
    CREATE TEMP TABLE graph_jobs(sid int, source_mode text, status text, stage text, finished timestamptz,
      lease text, expires timestamptz, candidate text, rerun boolean);
    INSERT INTO system_graphs VALUES
      (1,'repository',2,7,true,now(),now(),NULL,NULL),
      (2,'local',3,4,false,now(),now(),'same-binding','same-digest');
    INSERT INTO graph_versions VALUES (1,7,'repository'),(2,4,'local');
    INSERT INTO graph_jobs(sid,source_mode,status,lease) VALUES
      (1,'repository','running','old'),(2,'local','queued',NULL),(1,'repository','succeeded',NULL)
  `)
  await c.query(await readFile(new URL('../server/migrations/019-local-knowledge-only.sql',import.meta.url),'utf8'))
  const rows = (await c.query(`SELECT g.*, v.source_mode FROM system_graphs g
      JOIN graph_versions v USING(sid,version) ORDER BY sid`)).rows
  assert.deepEqual(rows.map(r=>[r.mode,r.version,r.source_mode,r.mode_revision,r.runner_enabled]),
    [['local',7,'repository',3,false],['local',4,'local',3,false]])
  assert.equal(rows[1].directory_binding,'same-binding')
  assert.equal(rows[1].local_digest,'same-digest')
  assert.deepEqual((await c.query('SELECT status,lease FROM graph_jobs ORDER BY status')).rows,
    ['cancelled','queued','succeeded'].map(status=>({status,lease:null})))
  await assert.rejects(c.query("UPDATE system_graphs SET mode='repository' WHERE sid=1"),{code:'23514'})
  console.log('PASS migration 019 preserves published versions and local bindings, expires old builds and enforces local mode')
} finally {
  await c.query('ROLLBACK')
  c.release()
  await db.end()
}
