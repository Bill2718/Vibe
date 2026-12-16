import type { Client, PoolClient } from 'pg'
import { z } from 'zod'
import { check, id } from './core.ts'
import { log } from './schedule.ts'

export async function audit(
  c: PoolClient | Client,
  actor: number,
  sid: number | null,
  action: string,
  detail: object,
) {
  await c.query('INSERT INTO management_audit(actor,sid,action,detail) VALUES($1,$2,$3,$4)', [
    actor,
    sid,
    action,
    detail,
  ])
}

export async function lockAdministratorChanges(c: PoolClient) {
  await c.query('SELECT pg_advisory_xact_lock(868602)')
}

// Caller serializes account and role transitions. Check enabled members of each
// affected system, including systems temporarily disabled for business activity.
export async function preserveAdministrators(c: PoolClient, uid: number, sid?: number) {
  const { rows } = await c.query(
    `SELECT s.code FROM members a JOIN systems s ON s.id=a.sid
     WHERE a.uid=$1 AND 'admin'=ANY(a.roles) AND ($2::int IS NULL OR a.sid=$2)
       AND NOT EXISTS (
         SELECT 1 FROM members b JOIN users u ON u.id=b.uid
         WHERE b.sid=a.sid AND b.uid<>$1 AND u.enabled AND 'admin'=ANY(b.roles)
       )`,
    [uid, sid ?? null],
  )
  check(!rows.length, '请先为这些系统指定其他有效管理员：' + rows.map((row) => row.code).join('、'), 409)
}

export async function transferRequirements(c: PoolClient, sid: number, actor: number, body: unknown) {
  const { from, to, reason } = z
    .object({
      from: id,
      to: id,
      reason: z.string().trim().min(1).max(500),
    })
    .parse(body)
  check(from !== to, '请选择其他需求人员', 400)
  const member = await c.query(
    `SELECT 1 FROM members m JOIN users u ON u.id=m.uid
     WHERE m.sid=$1 AND m.uid=$2 AND u.enabled AND 'req'=ANY(m.roles) FOR SHARE OF m,u`,
    [sid, to],
  )
  check(member.rowCount, '接替者须为本系统已启用的需求人员', 400)
  const { rows } = await c.query(
    'UPDATE requirements SET maintainer=$3 WHERE sid=$1 AND maintainer=$2 RETURNING num',
    [sid, from, to],
  )
  check(rows.length, '没有待移交的需求', 409)
  const nums = rows.map((row) => row.num)
  const { rows: slots } = await c.query(
    `UPDATE stage_times SET owner=$3,revision=revision+1
     WHERE sid=$1 AND num=ANY($2::int[]) AND kind='req' AND NOT canceled AND finished IS NULL RETURNING id`,
    [sid, nums, to],
  )
  for (const slot of slots) await log(c, slot.id, actor, '需求移交', reason)
  await audit(c, actor, sid, 'requirements.transfer', { from, to, nums, reason })
  return { transferred: nums.length }
}
