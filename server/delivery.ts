import type { Router } from 'express'
import { z } from 'zod'
import { authorize, check, id, transaction } from './core.ts'
import { publicRepos } from './git.ts'

export function installDelivery(api: Router) {
  const path = '/systems/:sid/delivery/:record'
  api.all(path, async (req, res) => {
    if (!['GET', 'POST'].includes(req.method)) return res.sendStatus(405)
    const sid = id.parse(req.params.sid),
      record = id.parse(req.params.record),
      uid = res.locals.user.id
    res.json(
      await transaction(async (c) => {
        const action = req.method === 'POST' ? z.enum(['push', 'verify']).parse(req.body.action) : undefined
        const system = await authorize(
          c,
          uid,
          sid,
          action === 'push' ? 'dev' : action === 'verify' ? 'test' : undefined,
          !!action,
        )
        const {
          rows: [row],
        } = await c.query(
          "SELECT num,content->'git' AS git FROM records WHERE id=$1 AND sid=$2 AND kind='dev'",
          [record, sid],
        )
        check(row?.git, '开发记录没有可用的提交', 404)
        const repo = publicRepos(system.repo).find(r => r.bindingId === row.git.repoId)
        const valid = repo && repo.bindingId === row.git.repoId
        const branch = 'vibe-delivery/' + repo?.bindingId + '/' + record
        if (action) {
          check(system.sourceAccess, '需要本系统源码权限')
          check(
            valid &&
              z
                .string()
                .regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/)
                .safeParse(row.git.sha).success,
            '仓库绑定或提交无效',
            409,
          )
          check(req.body.sha === row.git.sha, '交付提交不一致', 409)
          if (action === 'push')
            await c.query(
              'INSERT INTO code_deliveries(record,sid,binding,sha,branch,pushed_by) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(record) DO NOTHING',
              [record, sid, repo.bindingId, row.git.sha, branch, uid],
            )
          else
            check(
              (
                await c.query(
                  'UPDATE code_deliveries SET verified_at=now(),verified_by=$2 WHERE record=$1 AND binding=$3 AND sha=$4',
                  [record, uid, repo.bindingId, row.git.sha],
                )
              ).rowCount,
              '尚未交付测试',
              409,
            )
        }
        const {
          rows: [delivery],
        } = await c.query('SELECT pushed_at,verified_at FROM code_deliveries WHERE record=$1', [record])
        return {
          status: !valid ? 'rebound' : delivery?.verified_at ? 'verified' : delivery ? 'pushed' : 'pending',
          pushedAt: delivery?.pushed_at,
          verifiedAt: delivery?.verified_at,
          canPush: !!valid && system.sourceAccess && system.roles.includes('dev'),
          canVerify: !!valid && system.sourceAccess && system.roles.includes('test'),
          ...(valid && system.sourceAccess && (system.roles.includes('dev') || system.roles.includes('test'))
            ? { repo, sha: row.git.sha, branch, num: row.num }
            : {}),
        }
      }),
    )
  })
}
