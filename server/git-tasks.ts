import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import pg from 'pg'
import { z } from 'zod'
import { audit } from './administration.ts'
import { authorize, check, db, Problem } from './core.ts'
import { directory, download, sync, type Repo } from './git.ts'

const lockNamespace = 1986622565

// One dedicated connection owns the session lock. Other requests retain their pool capacity.
export async function gitTask(sid: number, uid: number, action: 'bind' | 'sync', input: unknown) {
  const client = new pg.Client(db.options)
  client.on('error', () => {
    // The next database command rejects and the durable task can be recovered.
  })
  await client.connect()
  const task = randomUUID()
  try {
    const current = await authorize(client, uid, sid, 'admin')
    check(current.enabled, '请先启用系统', 409)
    const {
      rows: [lock],
    } = await client.query('SELECT pg_try_advisory_lock($1,$2) AS held', [lockNamespace, sid])
    check(lock.held, '本系统已有仓库任务正在运行，请刷新后重试', 409)

    let previous: Repo | null
    let interrupted: { id: string }[]
    await client.query('BEGIN')
    try {
      const system = await authorize(client, uid, sid, 'admin', true)
      check(system.enabled, '请先启用系统', 409)
      previous = system.repo
      const result = await client.query(
        `UPDATE git_tasks SET state='failed',message='任务中断，可重新发起',finished=now()
         WHERE sid=$1 AND state='running' RETURNING id`,
        [sid],
      )
      interrupted = result.rows
      if (action === 'sync') check(previous, '请先绑定仓库', 409)
      await client.query("INSERT INTO git_tasks(id,sid,uid,action,state) VALUES($1,$2,$3,$4,'running')", [
        task,
        sid,
        uid,
        action,
      ])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    }

    try {
      for (const row of interrupted)
        await rm(directory({ dir: row.id }), { recursive: true, force: true }).catch(() => {})
      const next = action === 'sync' && previous ? await sync(previous, task) : await download(input, task)
      next.bindingId ||= next.dir

      await client.query('BEGIN')
      try {
        const system = await authorize(client, uid, sid, 'admin', true)
        check(system.enabled, '请先启用系统', 409)
        check((system.repo?.dir ?? null) === (previous?.dir ?? null), '仓库绑定已更新，请刷新后重试', 409)
        if (action === 'bind') {
          await client.query(
            'INSERT INTO git_bindings(id,sid,uid,source,branch,initial_sha,created) VALUES($1,$2,$3,$4,$5,$6,now())',
            [next.bindingId, sid, uid, next.source, next.branch, next.sha],
          )
          await audit(client, uid, sid, 'repository.bind', { bindingId: next.bindingId, branch: next.branch })
        }
        await client.query('UPDATE systems SET repo=$1 WHERE id=$2', [next, sid])
        await client.query("UPDATE git_tasks SET state='succeeded',finished=now(),binding=$2 WHERE id=$1", [
          task,
          next.bindingId,
        ])
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      }
      return { ...next, path: directory(next) }
    } catch (error) {
      let message = '仓库任务异常，可重新发起'
      if (error instanceof Problem) message = error.message
      if (error instanceof z.ZodError) message = '请核对仓库地址和分支'
      const result = await client
        .query(
          "UPDATE git_tasks SET state='failed',message=$2,finished=now() WHERE id=$1 AND state='running' RETURNING id",
          [task, message],
        )
        .catch(() => null)
      if (result?.rowCount)
        await rm(directory({ dir: task }), { recursive: true, force: true }).catch(() => {})
      throw error
    }
  } finally {
    await client.end()
  }
}
