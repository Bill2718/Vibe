import type { Router } from 'express'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { authorize, check, id, transaction } from './core.ts'
import { audit } from './administration.ts'

export async function current(c: PoolClient, sid: number) {
  return (await c.query('SELECT * FROM knowledge_bindings WHERE sid=$1 ORDER BY revision DESC LIMIT 1', [sid]))
    .rows[0] ?? { revision: 0, state: 'unbound' }
}

function view(row: Awaited<ReturnType<typeof current>>) {
  return { name: row.state === 'active' ? row.name : '', revision: row.revision, state: row.state }
}

export function installKnowledge(api: Router) {
  for (const path of ['knowledge', 'manage/knowledge']) {
    api.get('/systems/:sid/' + path, async (req, res) => {
      const sid = id.parse(req.params.sid)
      res.json(await transaction(async c => {
        await authorize(c, res.locals.user.id, sid, path === 'manage/knowledge' ? 'admin' : undefined)
        const row = await current(c, sid)
        if (path === 'manage/knowledge' && row.state === 'disabled') return { ...view(row), previousName: row.name }
        return view(row)
      }))
    })
  }
  api.post('/systems/:sid/manage/knowledge', async (req, res) => {
    const sid = id.parse(req.params.sid), uid = res.locals.user.id
    const { name, revision } = z.strictObject({
      name: z.string().trim().max(500).regex(/^[^\x00-\x1f\x7f]*$/),
      revision: z.int().nonnegative(),
    }).parse(req.body)
    res.json(await transaction(async c => {
      const system = await authorize(c, uid, sid, 'admin', true)
      check(system.enabled, '请先启用系统', 409)
      const old = await current(c, sid)
      check(old.revision === revision, '知识库配置已更新，请刷新后重试', 409)
      if (old.state !== 'disabled' && view(old).name === name) return view(old)
      const state = name ? 'active' : 'unbound'
      await c.query(`INSERT INTO knowledge_bindings(sid,revision,state,source,origin,tenant,kb,name,actor,verified)
        VALUES($1,$2,$3,'','','','',$4,$5,now())`, [sid, revision+1, state, name, uid])
      await audit(c, uid, sid, 'knowledge.' + (name ? 'bind' : 'unbind'), { revision: revision+1, state, name })
      return { name, revision: revision+1, state }
    }))
  })
}
