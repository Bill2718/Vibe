import { createHash } from 'node:crypto'
import type { PoolClient } from 'pg'
import type { Router } from 'express'
import { z } from 'zod'
import { authorize, check, id, transaction } from './core.ts'

// Sort object keys recursively, preserving order in rich text and tables.
export function fingerprint(input: unknown) {
  const value = JSON.stringify(input, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  )
  return createHash('sha256').update(value).digest('hex')
}

export async function receipt(c: PoolClient, sid: number, uid: number, key: string, hash?: string) {
  const {
    rows: [saved],
  } = await c.query(
    `SELECT r.id,r.num,r.version,r.kind,s.fingerprint
     FROM submission_receipts s JOIN records r ON r.id=s.record_id
     WHERE s.sid=$1 AND s.uid=$2 AND s.request_id=$3`,
    [sid, uid, key],
  )
  if (!saved) return null
  check(!hash || saved.fingerprint === hash, '此操作已提交其他内容，请查看原记录后再修订', 409)
  return { id: saved.id, num: saved.num, version: saved.version }
}

export function installReceipts(api: Router) {
  api.get('/systems/:sid/receipts/:key', async (req, res) => {
    const sid = id.parse(req.params.sid),
      uid = res.locals.user.id
    const key = z.uuid().parse(req.params.key)
    res.json(
      await transaction(async (c) => {
        await authorize(c, uid, sid)
        return { record: await receipt(c, sid, uid, key) }
      }),
    )
  })
}
