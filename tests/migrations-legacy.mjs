import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { db } from '../server/core.ts'

const sql = (name) => readFile(new URL('../server/migrations/' + name, import.meta.url), 'utf8')
const schema = 'legacy_' + randomUUID().replaceAll('-', '')
const c = await db.connect()
try {
  await c.query('BEGIN')
  await c.query('CREATE SCHEMA ' + schema)
  await c.query('SET LOCAL search_path TO ' + schema)
  await c.query(await sql('001-baseline.sql'))
  await c.query(`
    INSERT INTO users(id,username,name,hash) VALUES (1,'legacy','原作者','fixture');
    INSERT INTO systems(id,code,name,description,counter) VALUES (1,'EAM','设备系统','迁移验证',1);
    INSERT INTO members VALUES(1,1,ARRAY['req','admin']);
    INSERT INTO records(id,sid,num,kind,version,parent,uid,content)
    VALUES(1,1,1,'req',1,NULL,1,'{"title":"旧需求"}'),
          (2,1,1,'req',2,NULL,1,'{"title":"新版本","doc":{"blocks":[{"props":{"url":"/vibe/api/systems/1/files/00000000-0000-4000-8000-000000000001"}}]}}'),
          (3,1,1,'design',1,1,1,'{}');
    INSERT INTO attachments(id,sid,uid,kind,name,mime,size,first_record)
    VALUES('00000000-0000-4000-8000-000000000001',1,1,'req','附件.txt','application/octet-stream',1,1);
    INSERT INTO stage_times(id,sid,num,kind,owner) VALUES (1,1,1,'req',1);
    INSERT INTO time_history(slot,revision,uid,action,reason,snapshot) VALUES(1,1,1,'保存','','{"owner":1}');
    INSERT INTO record_times VALUES (2,1,1);
  `)
  await c.query(await sql('002-requirement-identity.sql'))
  assert.deepEqual((await c.query('SELECT sid,num,proposer,maintainer FROM requirements')).rows, [
    { sid: 1, num: 1, proposer: 1, maintainer: 1 },
  ])
  assert.deepEqual((await c.query('SELECT record FROM record_attachments ORDER BY record')).rows, [
    { record: 1 },
    { record: 2 },
  ])
  assert.equal((await c.query('SELECT parent FROM records WHERE id=3')).rows[0].parent, 1)
  assert.equal((await c.query('SELECT revision FROM record_times WHERE record=2')).rows[0].revision, 1)
  const old = {
    dir: randomUUID(),
    source: 'https://example.invalid/demo.git',
    branch: 'main',
    sha: '1'.repeat(40),
    updated: new Date().toISOString(),
  }
  await c.query('UPDATE systems SET repo=$1 WHERE id=1', [old])
  await c.query("INSERT INTO systems(id,code,name,description,repo) VALUES (2,'OLD','旧绑定','',$1)", [
    { ...old, dir: randomUUID(), source: '/old/repo' },
  ])
  await c.query(await sql('003-git.sql'))
  await c.query(await sql('006-client-git.sql'))
  await c.query("INSERT INTO records(id,sid,num,kind,version,parent,uid,content) VALUES(5,1,1,'dev',1,3,1,'{}')")
  await c.query(await sql('007-development-design.sql'))
  await c.query(`INSERT INTO records(id,sid,num,kind,version,parent,uid,content) VALUES
    (6,1,1,'devDesign',1,3,1,'{}'), (7,1,1,'dev',2,6,1,'{}')`)
  assert.deepEqual((await c.query("SELECT parent FROM records WHERE kind='dev' ORDER BY version")).rows,
    [{ parent: 3 }, { parent: 6 }])
  const {
    rows: [https, local],
  } = await c.query('SELECT repo FROM systems ORDER BY id')
  assert.deepEqual(https.repo, {
    source: old.source,
    branch: old.branch,
    updated: old.updated,
    bindingId: old.dir,
  })
  assert.deepEqual(local.repo, { legacy: true })
  assert.equal(
    (await c.query('SELECT initial_sha FROM git_bindings WHERE id=$1', [old.dir])).rows[0].initial_sha,
    old.sha,
  )
  console.log('PASS Git migration retains historical SHA and drops server paths from active configuration')
  await assert.rejects(
    c.query(
      `INSERT INTO records(id,sid,num,kind,version,parent,uid,content) VALUES(4,1,1,'test',1,3,1,'{}')`,
    ),
    { code: '23514' },
  )
  console.log(
    'PASS legacy database migration preserves versions, earlier parent, historical schedule and reused attachment references',
  )
} finally {
  await c.query('ROLLBACK')
  c.release()
  await db.end()
}
