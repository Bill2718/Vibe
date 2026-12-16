import type express from 'express'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { authorize, check, effectiveRoles, eligibleOwner, id, text, transaction } from './core.ts'

const stage = z.enum(['init', 'req', 'design', 'dev', 'test'])
const day = z.iso
  .date()
  .refine((v) => v.slice(0, 4) !== '0000')
  .nullable()
  .optional()
export const timing = z.strictObject({
  id: id.optional(),
  base: z.int().nonnegative(),
  owner: id.nullable().optional(),
  ps: day,
  pe: day,
  started: day,
  finished: day,
  reason: z.string().trim().max(500).default(''),
})
const command = timing.extend({
  kind: stage,
  num: id.optional(),
  title: text.optional(),
  action: z.enum(['save', 'next', 'cancel', 'correct']).default('save'),
})
type Input = z.infer<typeof command>
export const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })
const cols = "to_jsonb(t) || jsonb_build_object('owner_name',u.name)"
const locked = '排期已被更新，请核对最新时间后再保存'
async function latest(c: PoolClient, sid: number, kind: string, num?: number) {
  if (!num && kind !== 'init') return
  return (
    await c.query(
      `SELECT to_jsonb(t) AS value FROM stage_times t
   WHERE sid=$1 AND kind=$2 AND num IS NOT DISTINCT FROM $3 AND NOT canceled ORDER BY round DESC LIMIT 1`,
      [sid, kind, num ?? null],
    )
  ).rows[0]?.value
}

// All writers already hold the system lock (also used for numbering and membership).
export async function saveTime(
  c: PoolClient,
  sid: number,
  uid: number,
  access: { roles: readonly string[]; root: boolean },
  v: Input,
  bindTo?: number,
) {
  const { kind, num, action, reason } = v
  const init = kind === 'init',
    research = !init && !num
  check(!init || !num, '初始化时间仅属于系统', 400)
  check(!research || kind === 'req', '请选择需求', 400)
  let current
  if (research && v.id) {
    current = (
      await c.query(
        "SELECT to_jsonb(t) AS value FROM stage_times t WHERE sid=$1 AND id=$2 AND kind='req' AND num IS NULL AND NOT canceled",
        [sid, v.id],
      )
    ).rows[0]?.value
    check(current, locked, 409)
  } else current = await latest(c, sid, kind, num)
  check((current?.revision ?? 0) === v.base && current?.id === v.id, locked, 409)
  const { roles, root } = access
  const admin = roles.includes('admin')
  let author = uid
  if (num) {
    const row = (await c.query('SELECT maintainer FROM requirements WHERE sid=$1 AND num=$2', [sid, num]))
      .rows[0]
    check(row, '当前系统中没有该需求', 404)
    author = row.maintainer
  } else if (research) author = current?.owner ?? uid
  const worker = root || (init ? admin : roles.includes(kind) && (kind !== 'req' || uid === author))
  check(admin || worker)
  if (research && (!current || bindTo)) check(worker)
  if (bindTo) check(current && research, '请选择可关联的调研', 400)
  if (action === 'next') check(!init && num && current?.finished, '请先完成上一轮工作', 409)
  if (action === 'correct') check(current, '找不到待更正的排期', 409)
  if (action === 'next') check(v.ps || v.started || v.finished, '请先填写新一轮计划或实际时间', 400)
  const old = action === 'next' ? undefined : current
  if (action === 'cancel') {
    check(
      old &&
        !old.started &&
        !old.finished &&
        !(await c.query('SELECT 1 FROM record_times WHERE slot=$1', [old.id])).rowCount,
      '已经开展或关联成果的工作不能撤销',
      409,
    )
    check(reason, '请填写撤销原因', 400)
    await c.query('UPDATE stage_times SET canceled=true,revision=revision+1 WHERE id=$1', [old.id])
    return log(c, old.id, uid, '撤销', reason)
  }
  const ps = v.ps === undefined ? (old?.ps ?? null) : v.ps
  const pe = v.pe === undefined ? (old?.pe ?? null) : v.pe
  const started = v.started === undefined ? (old?.started ?? null) : v.started
  const finished = v.finished === undefined ? (old?.finished ?? null) : v.finished
  const owner = kind === 'req' ? author : v.owner !== undefined ? v.owner : (current?.owner ?? null)
  const title = research ? (v.title ?? old?.title) : old?.title
  check(!research || title, '请填写调研标题', 400)
  check(!v.title || research, '仅调研可设置工作标题', 400)
  check(
    kind !== 'req' || v.owner === undefined || v.owner === author,
    '需求阶段负责人须通过需求移交更新',
    400,
  )
  const planChanged = ps !== (old?.ps ?? null) || pe !== (old?.pe ?? null)
  const actualChanged = started !== (old?.started ?? null) || finished !== (old?.finished ?? null)
  if (actualChanged)
    check(
      root ||
        (worker &&
          (init || kind === 'req' || (!(old?.owner && old.owner !== uid) && (!owner || owner === uid)))),
      '实际日期仅限本阶段负责人维护',
    )
  if (owner && (owner !== old?.owner || !old) && kind !== 'req') {
    check(await eligibleOwner(c, sid, owner, init ? 'admin' : kind), '请选择具有对应角色的有效成员', 400)
  }
  check(Boolean(ps) === Boolean(pe) && (!ps || ps <= pe), '请填写完整且顺序正确的计划日期', 400)
  check(!started || !finished || started <= finished, '实际完成不能早于实际开始', 400)
  const now = today()
  check((!started || started <= now) && (!finished || finished <= now), '实际日期不能晚于今天', 400)
  check(!research || ps, '调研需要计划日期', 400)
  check(!old?.ps || ps, '已设定的计划请改期或撤销', 400)
  if (old?.finished && (planChanged || actualChanged || old.owner !== owner))
    check(action === 'correct', '已完成的工作请使用更正时间', 409)
  if (
    action === 'correct' ||
    (old?.ps && planChanged) ||
    (old?.started && started !== old.started) ||
    (old?.finished && finished !== old.finished)
  )
    check(reason, '请填写调整或更正原因', 400)
  check(ps || started || finished || research || owner, '请至少登记负责人或时间', 400)
  if (old && !bindTo && !planChanged && !actualChanged && owner === old.owner && title === old.title)
    return old
  const fields = [
    owner,
    ps,
    pe,
    started,
    finished,
    old?.initial_start ?? ps,
    old?.initial_end ?? pe,
    old?.planned_on ?? (pe ? now : null),
    bindTo ?? num ?? null,
    title ?? null,
  ]
  const changed = old
    ? await c.query(
        'UPDATE stage_times SET owner=$1,ps=$2,pe=$3,started=$4,finished=$5,initial_start=$6,initial_end=$7,planned_on=$8,num=$9,title=$10,revision=revision+1 WHERE id=$11 RETURNING id',
        [...fields, old.id],
      )
    : await c.query(
        'INSERT INTO stage_times(owner,ps,pe,started,finished,initial_start,initial_end,planned_on,num,title,sid,kind,round) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id',
        [...fields, sid, kind, (current?.round ?? 0) + 1],
      )
  return log(
    c,
    changed.rows[0].id,
    uid,
    bindTo
      ? '关联需求'
      : action === 'next'
        ? '新增一轮'
        : action === 'correct'
          ? '更正'
          : old
            ? '调整'
            : '创建',
    reason,
  )
}
export async function log(c: PoolClient, slot: number, uid: number, action: string, reason: string) {
  const { rows } = await c.query(
    `INSERT INTO time_history(slot,revision,uid,action,reason,snapshot)
 SELECT t.id,t.revision,$2,$3,$4,${cols} FROM stage_times t LEFT JOIN users u ON u.id=t.owner WHERE t.id=$1 RETURNING snapshot`,
    [slot, uid, action, reason],
  )
  return rows[0].snapshot
}
export async function linkTime(
  c: PoolClient,
  sid: number,
  uid: number,
  access: { roles: readonly string[]; root: boolean },
  kind: Input['kind'],
  num: number,
  record: number,
  first: boolean,
  change?: z.infer<typeof timing>,
) {
  const binding = first && !!change?.id
  const slot = change
    ? await saveTime(
        c,
        sid,
        uid,
        access,
        { ...change, kind, num: binding ? undefined : num, action: 'save' },
        binding ? num : undefined,
      )
    : await latest(c, sid, kind, num)
  if (binding && slot?.owner && slot.owner !== uid) {
    // A super administrator can submit another person's research without taking ownership.
    await c.query('UPDATE requirements SET maintainer=$3 WHERE sid=$1 AND num=$2', [sid, num, slot.owner])
  }
  if (slot)
    await c.query('INSERT INTO record_times(record,slot,revision) VALUES($1,$2,$3)', [
      record,
      slot.id,
      slot.revision,
    ])
}
export function installSchedule(api: express.Router) {
  api.post('/systems/:sid/schedule', async (req, res) => {
    const sid = id.parse(req.params.sid),
      uid = res.locals.user.id
    res.json(
      await transaction(async (c) => {
        const system = await authorize(c, uid, sid, undefined, true)
        return saveTime(c, sid, uid, system, command.parse(req.body))
      }),
    )
  })
  api.get('/systems/:sid/schedule', async (req, res) => {
    const sid = id.parse(req.params.sid)
    res.json(
      await transaction(async (c) => {
        await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
        await authorize(c, res.locals.user.id, sid)
        const times = (
          await c.query(
            `SELECT ${cols} AS value FROM stage_times t LEFT JOIN users u ON u.id=t.owner WHERE t.sid=$1 ORDER BY t.id DESC`,
            [sid],
          )
        ).rows.map((r) => r.value)
        const members = (
          await c.query(
            `SELECT u.id,u.name,${effectiveRoles} AS roles FROM users u
             LEFT JOIN members m ON u.id=m.uid AND m.sid=$1
             WHERE (u.root OR m.uid IS NOT NULL) AND u.enabled ORDER BY u.id`,
            [sid],
          )
        ).rows
        const records = (
          await c.query(
            `SELECT r.id,r.num,r.kind,r.version,r.parent,r.uid,r.created,u.name AS author,
       r.content->>'title' AS title,r.content->>'result' AS result,l.slot,l.revision,
       q.proposer, q.maintainer, p.name AS proposer_name, m.name AS maintainer_name
       FROM records r JOIN users u ON u.id=r.uid LEFT JOIN record_times l ON l.record=r.id
       JOIN requirements q ON (q.sid,q.num)=(r.sid,r.num)
       JOIN users p ON p.id=q.proposer JOIN users m ON m.id=q.maintainer WHERE r.sid=$1 ORDER BY r.id DESC`,
            [sid],
          )
        ).rows
        return { today: today(), times, members, records }
      }),
    )
  })
  api.get('/systems/:sid/schedule/history', async (req, res) => {
    const sid = id.parse(req.params.sid)
    res.json(
      await transaction(async (c) => {
        await authorize(c, res.locals.user.id, sid)
        const slot = id.parse(req.query.id)
        return (
          await c.query(
            `SELECT h.revision,h.changed,h.reason,h.snapshot,h.action,u.name AS actor
       FROM time_history h JOIN stage_times t ON t.id=h.slot JOIN users u ON u.id=h.uid
       WHERE t.sid=$1 AND t.id=$2 ORDER BY h.revision DESC`,
            [sid, slot],
          )
        ).rows
      }),
    )
  })
}
