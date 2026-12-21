import type express from 'express'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { authorize, check, id, transaction } from './core.ts'
import { today } from './schedule.ts'

const mount = '/systems/:sid/board/records'

const projection = `
  SELECT r.id,r.num,r.kind,r.version,r.parent,r.uid,r.created,u.name AS author,
    CASE WHEN q.proposer<>r.uid THEN q.proposer END AS proposer,
    CASE WHEN q.proposer<>r.uid THEN p.name END AS proposer_name,
    CASE WHEN q.maintainer<>r.uid THEN q.maintainer END AS maintainer,
    jsonb_strip_nulls(jsonb_build_object('title',r.content->'title','result',r.content->'result',
      'git', CASE WHEN r.content#>>'{git,sha}' IS NOT NULL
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
  // Keep the model's context independent of the board's size and revision depth.
  api.get('/systems/:sid/board/requirement-context', async (req, res) => {
    const sid = id.parse(req.params.sid)
    const { keyword, num, before, mine } = z.strictObject({
      mine: z.literal('1').optional(),
      keyword: z.string().trim().min(1).max(64).optional(),
      num: id.max(2147483647).optional(),
      before: id.max(2147483647).optional(),
    }).parse(req.query)
    check(!num || (!keyword && !mine), '请按标题搜索或按编号查看历史', 400)
    const limit = 5
    res.json(await transaction(async (c) => {
      await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
      const system = await authorize(c, res.locals.user.id, sid, mine ? undefined : 'req')
      const { rows } = num
        ? await c.query(
            `SELECT num,version,left(content->>'title',100) AS title,created,
                left((SELECT string_agg(part #>> '{}', ' ') FROM jsonb_path_query(content->'doc',
                  'strict $.** ? (exists (@.text)).text') AS part), 400) AS excerpt
             FROM records WHERE sid=$1 AND kind='req' AND num=$2 AND ($3::int IS NULL OR version<$3)
             ORDER BY version DESC LIMIT $4`,
            [sid, num, before, limit + 1],
          )
        : await c.query(
            `SELECT q.num,r.version,left(r.title,100) AS title,r.created
             FROM requirements q CROSS JOIN LATERAL (
               SELECT version,content->>'title' AS title,created FROM records
               WHERE sid=q.sid AND num=q.num AND kind='req' ORDER BY version DESC LIMIT 1
             ) r WHERE q.sid=$1 AND ($2::int IS NULL OR q.num<$2)
               AND ($4::int IS NULL OR q.proposer=$4)
               AND ($3::text IS NULL OR strpos(lower(r.title),lower($3))>0)
             ORDER BY q.num DESC LIMIT $5`,
            [sid, before, keyword, mine ? res.locals.user.id : null, limit + 1],
          )
      const items = rows.slice(0, limit).map((row) => ({
        ...row, number: system.code + '-' + String(row.num).padStart(4, '0'),
      }))
      return {
        systemTotal: system.counter,
        items,
        nextBefore: rows.length > limit ? items.at(-1)[num ? 'version' : 'num'] : null,
      }
    }))
  })

  api.get(mount, async (req, res) => {
    const sid = id.parse(req.params.sid)
    const cursor = req.query.before === undefined ? null : id.parse(req.query.before)
    const limit =
      req.query.limit === undefined ? null : z.coerce.number().int().min(1).max(200).parse(req.query.limit)
    res.json(
      await transaction(async (c) => {
        await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
        await authorize(c, res.locals.user.id, sid)
        const { rows } = await c.query(
          `WITH RECURSIVE numbers AS (
          SELECT num FROM requirements WHERE sid=$1 AND ($2::int IS NULL OR num<$2)
          ORDER BY num DESC LIMIT $3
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
          [sid, cursor, limit],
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
        await authorize(c, res.locals.user.id, sid)
        const { rows: records } = await c.query(
          `WITH selected AS (SELECT * FROM records WHERE sid=$1 AND num=$2) ${projection}`,
          [sid, num],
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
        await authorize(c, res.locals.user.id, sid)
        const {
          rows: [row],
        } = await c.query(
          `SELECT r.id,r.content,h.snapshot AS timing,k.review AS knowledge, g.version AS "graphVersion",
        CASE WHEN v.id IS NOT NULL THEN json_build_object('runId',v.id,'version',v.version,'sha256',v.sha256,
        'digest',v.digest,'files',v.files,'source',v.source,'loaded',v.loaded,'revision',v.revision,
        'policy',v.policy,'knowledgeRevision',v.knowledge_revision) WHEN st.id IS NOT NULL THEN json_build_object('runId',st.id,'stage',st.stage,
        'version',st.version,'sha256',st.sha256,'digest',st.digest,'files',st.files,'source',st.source,
        'loaded',st.loaded,'revision',st.revision,'policy',st.policy,'knowledgeRevision',st.knowledge_revision) END AS "skillSource"
        FROM records r LEFT JOIN record_knowledge k ON k.record=r.id AND k.sid=r.sid
        LEFT JOIN stage_runs st ON st.result=r.id AND st.sid=r.sid
        LEFT JOIN requirement_runs v ON v.result=r.id AND v.sid=r.sid
        LEFT JOIN graph_references g ON g.record=r.id AND g.sid=r.sid
        LEFT JOIN record_times l ON l.record=r.id
        LEFT JOIN time_history h ON h.slot=l.slot AND h.revision=l.revision
        WHERE r.sid=$1 AND r.id=$2`,
          [sid, record],
        )
        check(row, '成果不存在', 404)
        if (!row.skillSource) delete row.skillSource
        else row.skillSource.tools = (await c.query(
          `SELECT alias,revision,state,elapsed FROM mcp_events WHERE sid=$1 AND run=$2 AND state IN ('success','empty') ORDER BY id`,
          [sid,row.skillSource.runId])).rows
        if (row.skillSource) {
          const methods = (await c.query(
            `SELECT DISTINCT ON(position) position,attempt,version,state->>'key' AS key,
             state->>'status' AS status,state->>'digest' AS digest FROM composition_steps
             WHERE run_id=$1 ORDER BY position,attempt DESC`, [row.skillSource.runId])).rows
          if (methods.length) row.skillSource.methods = methods
        }
        if (!row.graphVersion) delete row.graphVersion
        if (!row.knowledge) delete row.knowledge
        else {
          const { name, status, revision, policyRevision, reason, references, prior, requirementPrior, developmentPrior, codingPrior, citations } = row.knowledge
          row.knowledge = { name, status, revision, policyRevision, reason, prior, requirementPrior, developmentPrior, codingPrior, citations, references: references.map(
            ({ ref, target, note, cases, title, document, chunk, location, usage }: Record<string, unknown>) => ({ ref, target, note, cases, title, document, chunk, location, usage })) }
        }
        return row
      }),
    )
  })
}
