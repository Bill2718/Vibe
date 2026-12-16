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
