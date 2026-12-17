import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { db } from '../server/core.ts'

const c = await db.connect()
try {
  await c.query('BEGIN')
  await c.query(`
    CREATE TEMP TABLE systems(id int,repo jsonb,analysis_dirs text[],analysis_cloud boolean,design_cloud boolean,development_cloud boolean);
    CREATE TEMP TABLE system_graphs(sid int,version int,checked_at timestamptz,runner_enabled boolean,owner_seen timestamptz);
    CREATE TEMP TABLE graph_jobs(sid int,status text,lease uuid,candidate jsonb,finished timestamptz);
    CREATE TEMP TABLE graph_versions(sid int,version int);
    INSERT INTO systems VALUES
      (1,'{"bindingId":"a"}','{src}',true,true,false),
      (2,'{"bindingId":"b","additional":[{"bindingId":"c"}]}','{web}',true,false,true),
      (3,NULL,'{}',false,false,false);
    INSERT INTO system_graphs(sid,version,runner_enabled) VALUES(1,1,true),(2,1,true);
    INSERT INTO graph_jobs(sid,status) VALUES(1,'running'),(2,'queued');
    INSERT INTO graph_versions VALUES(1,1),(2,1)`)
  await c.query(await readFile(new URL('../server/migrations/015-multi-repository.sql', import.meta.url),'utf8'))
  const rows = (await c.query('SELECT repository_scopes FROM systems ORDER BY id')).rows
  assert.deepEqual(rows.map(r => r.repository_scopes), [
    {a:{directories:['src'],design:true,development:false}},
    {b:{directories:['web'],design:false,development:true}}, {},
  ])
  assert.deepEqual((await c.query('SELECT sid FROM graph_versions')).rows,[{sid:1}])
  assert.deepEqual((await c.query('SELECT version,runner_enabled FROM system_graphs ORDER BY sid')).rows,
    [{version:1,runner_enabled:true},{version:null,runner_enabled:false}])
  assert.deepEqual((await c.query('SELECT status FROM graph_jobs ORDER BY sid')).rows,[{status:'running'},{status:'cancelled'}])
  console.log('PASS migration preserves single-repository graph, isolates grants and retires primary-only snapshots')
} finally {
  await c.query('ROLLBACK')
  c.release()
  await db.end()
}
