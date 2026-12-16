import { fingerprint, receipt } from './receipts.ts'
import { z } from 'zod'
import { authorize, db, transaction, check, id, text } from './core.ts'
import { parseDocument } from './document.ts'
import type { AttachmentRef } from './blocknote.ts'
import { publishFiles } from './attachments.ts'
import { timing, linkTime } from './schedule.ts'
import { snapshot } from './git.ts'

const envelope = z.object({
  requestId: z.uuid().optional(),
  timing: timing.optional(),
  kind: z.enum(['req', 'design', 'dev', 'test']),
  num: id.optional(),
  base: z.number().int().nonnegative(),
  parent: id.optional(),
  content: z.record(z.string(), z.unknown()),
})
const body = z.string().trim().max(40000)
const item = z.object({ scene: body, expected: body, actual: body.optional() })
const rich = {
  req: z.object({ title: text, doc: z.unknown() }),
  design: z.object({ doc: z.unknown() }),
  test: z.object({ result: z.enum(['通过', '未通过', '未完成']), doc: z.unknown() }),
}
// Keep existing clients and historical structured records readable.
const forms = {
  req: z.object({
    title: text,
    background: body,
    goal: body,
    detail: body.min(1),
    sections: z.array(z.object({ heading: text, paragraph: body.min(1) })).default([]),
    cases: z.array(item),
    notes: body,
  }),
  design: z.object({ business: body.min(1), technical: body, ui: body, tasks: body, verify: body }),
  dev: z.object({ changes: body.min(1), self: body, notes: body, sha: z.string().regex(/^[a-f0-9]{40}$/) }),
  test: z.object({
    environment: body,
    cases: z.array(item),
    issues: body,
    result: z.enum(['通过', '未通过', '未完成']),
  }),
}
export async function record(sid: number, uid: number, input: unknown) {
  const e = envelope.parse(input)
  const kind = e.kind
  const key = e.requestId
  const hash = key ? fingerprint(e) : undefined
  if (key && kind === 'dev') {
    // Replays must still work after a rebind or when the Git host is offline.
    const found = await transaction(async (c) => {
      await authorize(c, uid, sid, kind)
      return receipt(c, sid, uid, key, hash)
    })
    if (found) return found
  }
  const files: AttachmentRef[] = []
  const content: Record<string, unknown> =
    kind !== 'dev' && 'doc' in e.content
      ? { ...rich[kind].parse(e.content), doc: parseDocument(e.content.doc, files) }
      : forms[kind].parse(e.content)
  let gitDir: string | undefined
  if (kind === 'dev') {
    const { repo } = await authorize(db, uid, sid, 'dev')
    check(repo, '请先绑定 Git 仓库', 409)
    content.git = await snapshot(repo, content.sha as string)
    gitDir = repo.dir
    delete content.sha
  }
  return transaction(async (c) => {
    const system = await authorize(c, uid, sid, kind, true)
    // Authorization holds the system row lock until the receipt is committed.
    if (key) {
      const saved = await receipt(c, sid, uid, key, hash)
      if (saved) return saved
    }
    let num = e.num
    if (!num) {
      check(kind === 'req' && e.base === 0, '请选择当前系统的需求', 400)
      num = system.counter + 1
      await c.query('UPDATE systems SET counter=counter+1 WHERE id=$1', [sid])
      await c.query(
        'INSERT INTO requirements(sid,num,proposer,maintainer,created) VALUES($1,$2,$3,$3,now())',
        [sid, num, uid],
      )
    }
    const {
      rows: [latest],
    } = await c.query(
      'SELECT * FROM records WHERE sid=$1 AND num=$2 AND kind=$3 ORDER BY version DESC LIMIT 1',
      [sid, num, kind],
    )
    if (kind === 'req') {
      check(!e.parent && (!e.num || latest), '需求不存在', 404)
      if (latest) {
        const {
          rows: [requirement],
        } = await c.query('SELECT maintainer FROM requirements WHERE sid=$1 AND num=$2 FOR UPDATE', [
          sid,
          num,
        ])
        check(requirement && (system.root || requirement.maintainer === uid), '仅需求维护人可编辑需求')
      }
    } else {
      const parentKind = { design: 'req', dev: 'design', test: 'dev' }[kind]
      check(
        e.parent &&
          (
            await c.query('SELECT 1 FROM records WHERE sid=$1 AND num=$2 AND id=$3 AND kind=$4', [
              sid,
              num,
              e.parent,
              parentKind,
            ])
          ).rowCount,
        '请选择本系统同一需求的上游记录',
        400,
      )
    }
    if (kind === 'dev') {
      check(system.repo?.dir === gitDir, '仓库已更新，请重新选择 Git 提交', 409)
    }
    check(e.base === (latest?.version || 0), '此记录已有新版本，请保留修改内容，刷新后再提交', 409)
    const {
      rows: [row],
    } = await c.query(
      `INSERT INTO records(sid,num,kind,version,parent,uid,content)
      VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,num,version`,
      [sid, num, kind, e.base + 1, e.parent || null, uid, content],
    )
    await publishFiles(c, sid, uid, kind, row.id, files)
    await linkTime(c, sid, uid, system, kind, num!, row.id, !e.num, e.timing)
    if (key)
      await c.query(
        'INSERT INTO submission_receipts(sid,uid,request_id,fingerprint,record_id,num) VALUES($1,$2,$3,$4,$5,$6)',
        [sid, uid, key, hash, row.id, num],
      )
    return row
  })
}
