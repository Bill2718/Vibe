import { policy } from './policies.ts'
import type { Router } from 'express'
import { z } from 'zod'
import { authorize, check, id, transaction } from './core.ts'
import { current } from './knowledge.ts'

export const reviewSchema = z.strictObject({
  revision: id,
  citations: z.array(z.strictObject({
    title: z.string().trim().min(1).max(500),
    document: z.string().trim().min(1).max(500).optional(),
    location: z.string().trim().max(500).optional(),
    usage: z.string().trim().max(2000).optional(),
  })).max(100),
})
type Basis = {
  sid: number
  uid: number
  stage: 'req' | 'design' | 'devDesign' | 'dev' | 'test'
}

export async function prepareReview(b: Basis, review: z.infer<typeof reviewSchema>) {
  return transaction(async c => {
    await authorize(c, b.uid, b.sid, b.stage === 'devDesign' ? 'dev' : b.stage)
    const binding = await current(c, b.sid)
    check(binding.state === 'active' && review.revision === binding.revision,
      '知识库配置已变化，请重新打开编辑器', 409)
    const snapshot = await policy(c, b.sid, b.stage)
    check(snapshot.config.allowModel, '本阶段禁止 AI 使用知识库', 403)
    return {
      revision: binding.revision,
      policyRevision: snapshot.revision,
      status: 'reported',
      name: binding.name,
      citations: review.citations,
      references: review.citations.map((citation, i) => ({
        ref: 'K' + (i + 1), ...citation, target: citation.location, note: citation.usage,
      })),
    }
  })
}

export function installRecordKnowledge(api: Router) {
  api.get('/systems/:sid/records/:record/knowledge/:ref', async (req, res) => {
    const sid = id.parse(req.params.sid), record = id.parse(req.params.record)
    await transaction(async c => {
      await authorize(c, res.locals.user.id, sid)
      const { rows: [trace] } = await c.query('SELECT review FROM record_knowledge WHERE sid=$1 AND record=$2', [sid, record])
      const ref = trace?.review.references?.find((item: {ref: string}) => item.ref === req.params.ref)
      check(ref, '来源不可用', 404)
      check(false, '请通过 DSH 中的 WeKnora 插件按当前权限查看原文', 409)
    })
  })
}
