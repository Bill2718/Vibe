import type express from 'express'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { authorize, check, id, transaction } from './core.ts'
import { today } from './schedule.ts'

const mount = '/systems/:sid/board/records'
const canSeeGit = (roles: string[]) => roles.some((role) => ['admin', 'dev', 'design', 'test'].includes(role))
const projection = `
  SELECT r.id,r.num,r.kind,r.version,r.parent,r.uid,r.created,u.name AS author,
    CASE WHEN q.proposer<>r.uid THEN q.proposer END AS proposer,
    CASE WHEN q.proposer<>r.uid THEN p.name END AS proposer_name,
    CASE WHEN q.maintainer<>r.uid THEN q.maintainer END AS maintainer,
    jsonb_strip_nulls(jsonb_build_object('title',r.content->'title','result',r.content->'result',
      'git', CASE WHEN $3::boolean AND r.content#>>'{git,sha}' IS NOT NULL
        THEN jsonb_build_object('sha',r.content#>>'{git,sha}') END
    )) AS content
  FROM selected r JOIN requirements q ON q.sid=r.sid AND q.num=r.num
  JOIN users u ON u.id=r.uid JOIN users p ON p.id=q.proposer
  ORDER BY r.id DESC`
async function slots(c: PoolClient, sid: number, num: number | null) {
  const { rows } = await c.query(
    `SELECT to_jsonb(t) || jsonb_build_object('owner_name',u.name) AS value FROM stage_times t LEFT JOIN users u ON u.id=t.owner
      WHERE t.sid=$1 AND (t.num=$2 OR ($2::int IS NULL AND t.num IS NULL)) AND NOT t.canceled
      ORDER BY t.id DESC`,
    [sid, num],
  )
  return rows.map(({ value }) => value)
}
export function installQueries(api: express.Router) {
  api.get(mount, async (req, res) => {
    const sid = id.parse(req.params.sid)
    const cursor = req.query.before === undefined ? null : id.parse(req.query.before)
    const limit =
      req.query.limit === undefined ? null : z.coerce.number().int().min(1).max(200).parse(req.query.limit)
    res.json(
      await transaction(async (c) => {
        await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
        const system = await authorize(c, res.locals.user.id, sid)
        const { rows } = await c.query(
          `WITH RECURSIVE numbers AS (
          SELECT num FROM requirements WHERE sid=$1 AND ($2::int IS NULL OR num<$2)
          ORDER BY num DESC LIMIT $4
        ), heads AS (
          SELECT DISTINCT ON (r.num,r.kind) r.id,r.parent
          FROM numbers n JOIN records r ON r.sid=$1 AND r.num=n.num
          ORDER BY r.num,r.kind,r.version DESC
        ), ancestry AS (
          SELECT * FROM heads
          UNION
          SELECT r.id,r.parent FROM ancestry p JOIN records r ON r.id=p.parent
        ), selected AS (
          SELECT r.* FROM ancestry a JOIN records r ON r.id=a.id
        )
        ${projection}`,
          [sid, cursor, canSeeGit(system.roles), limit],
        )
        const numbers = cursor === null && limit === null ? null : [...new Set(rows.map((r) => r.num))]
        const { rows: involved } = await c.query(
          'SELECT DISTINCT num FROM records WHERE sid=$1 AND uid=$2 AND ($3::int[] IS NULL OR num=ANY($3))',
          [sid, res.locals.user.id, numbers],
        )
        const { rows: compact } = await c.query(
          `SELECT DISTINCT ON (num,kind) num,kind,ps::text,pe::text,started::text,finished::text
         FROM stage_times WHERE sid=$1 AND num IS NOT NULL AND NOT canceled
           AND ($2::int[] IS NULL OR num=ANY($2))
         ORDER BY num,kind,round DESC`,
          [sid, numbers],
        )
        const dates = [null] as (string | null)[]
        const seenDates = new Map<string | null, number>([[null, 0]])
        const indexDate = (value: string | null) => {
          if (!seenDates.has(value)) {
            seenDates.set(value, dates.length)
            dates.push(value)
          }
          return seenDates.get(value)
        }
        const names = [] as string[]
        const seenNames = new Map<string, number>()
        const indexName = (name: string) => {
          if (!seenNames.has(name)) {
            seenNames.set(name, names.length)
            names.push(name)
          }
          return seenNames.get(name)
        }
        const records = rows.map((r) => {
          const row = [
            r.id,
            r.num,
            r.kind,
            r.version,
            r.parent,
            r.uid,
            new Date(r.created).getTime(),
            indexName(r.author),
            r.content.title ?? null,
            r.content.result ?? null,
            r.content.git?.sha ?? null,
            r.proposer,
            r.proposer_name === null ? null : indexName(r.proposer_name),
            r.maintainer,
          ]
          while (row.at(-1) === null) row.pop()
          return row
        })
        const result = {
          records,
          names,
          dates,
          involved: involved.map(({ num }) => num),
          calendar: {
            today: today(),
            times: [
              ...(await slots(c, sid, null)),
              ...compact.map((t) => [t.num, t.kind, ...[t.ps, t.pe, t.started, t.finished].map(indexDate)]),
            ],
            members: [],
            records: [],
            compact: true,
          },
        }
        return result
      }),
    )
  })

  api.get('/systems/:sid/board/requirements/:num', async (req, res) => {
    const sid = id.parse(req.params.sid)
    const num = id.parse(req.params.num)
    res.json(
      await transaction(async (c) => {
        await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
        const system = await authorize(c, res.locals.user.id, sid)
        const { rows: records } = await c.query(
          `WITH selected AS (SELECT * FROM records WHERE sid=$1 AND num=$2) ${projection}`,
          [sid, num, canSeeGit(system.roles)],
        )
        check(records.length, '需求不存在', 404)
        return { records, times: await slots(c, sid, num) }
      }),
    )
  })

  api.get(mount + '/:record', async (req, res) => {
    const sid = id.parse(req.params.sid)
    const record = id.parse(req.params.record)
    res.json(
      await transaction(async (c) => {
        const system = await authorize(c, res.locals.user.id, sid)
        const {
          rows: [row],
        } = await c.query(
          `SELECT r.id,r.content,h.snapshot AS timing
        FROM records r LEFT JOIN record_times l ON l.record=r.id
        LEFT JOIN time_history h ON h.slot=l.slot AND h.revision=l.revision
        WHERE r.sid=$1 AND r.id=$2`,
          [sid, record],
        )
        check(row, '成果不存在', 404)
        if (!canSeeGit(system.roles)) {
          delete row.content.git
          delete row.content.developmentSession
        }
        return row
      }),
    )
  })
}
