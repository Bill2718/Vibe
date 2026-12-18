import { createHash, randomUUID } from 'node:crypto'
import type { Router } from 'express'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { authorize, check, db, id, Problem, transaction } from './core.ts'
import { audit } from './administration.ts'
import { publicRepo } from './git.ts'
import { searchGraph, validateGraph, type Graph } from './graph-search.ts'

const hash = (raw: string) => createHash('sha256').update(raw).digest('hex')
const active = "status IN ('queued','running')"
const publicJob = 'id,source_mode AS mode,status,stage,trigger,progress,created AS "createdAt",finished AS "finishedAt"'
const snapshots = new Map<string, Graph>()
export async function invalidateGraphTasks(c: PoolClient, sid: number, owner?: number) {
  if (
    owner &&
    !(await c.query('SELECT 1 FROM system_graphs WHERE sid=$1 AND owner_id=$2', [sid, owner])).rowCount
  )
    return
  await c.query('UPDATE system_graphs SET owner_seen=NULL WHERE sid=$1', [sid])
  await cancel(c, sid)
}
async function cancel(c: PoolClient, sid: number) {
  await c.query(
    `UPDATE graph_jobs SET status='cancelled',stage='已取消',finished=now(),candidate=NULL,lease=NULL WHERE sid=$1 AND ${active}`,
    [sid],
  )
}
async function enqueue(c: PoolClient, sid: number, actor: number | null, trigger: string) {
  const {
    rows: [existing],
  } = await c.query(`SELECT ${publicJob} FROM graph_jobs WHERE sid=$1 AND ${active}`, [sid])
  if (existing) return existing
  return (
    await c.query(`INSERT INTO graph_jobs(sid,actor,trigger,source_mode) SELECT sid,$2,$3,mode FROM system_graphs WHERE sid=$1 RETURNING ${publicJob}`, [
      sid,
      actor,
      trigger,
    ])
  ).rows[0]
}
export async function scheduleGraphs() {
  await db.query('DELETE FROM graph_tickets WHERE expires<=now()')
  await db.query(
    "UPDATE graph_jobs SET status='queued',stage='等待管理员重新领取',progress=NULL,lease=NULL,candidate=NULL,sha=NULL WHERE status='running' AND expires<=now()",
  )
}
async function graphStatus(c: PoolClient, sid: number) {
  const {
    rows: [row],
  } = await c.query(
    `SELECT g.owner_id AS "ownerId",u.name AS "ownerName",g.enabled,g.version,
 g.mode,g.mode_revision AS "modeRevision",g.directory_binding IS NOT NULL AS "directoryBound",
 v.source_mode AS "versionMode",g.checked_at AS "checkedAt",v.created AS "updatedAt",v.stats,
 coalesce(g.owner_seen>now()-interval '180 seconds',false) AS online,
 ARRAY(SELECT version FROM graph_versions WHERE sid=g.sid ORDER BY version DESC) AS versions
 FROM system_graphs g JOIN users u ON u.id=g.owner_id
 LEFT JOIN graph_versions v ON v.sid=g.sid AND v.version=g.version WHERE g.sid=$1`,
    [sid],
  )
  return row
}
async function eligible(c: PoolClient, sid: number, uid: number) {
  const {
    rows: [user],
  } = await c.query(
    `SELECT u.root,m.roles FROM users u
 LEFT JOIN members m ON m.uid=u.id AND m.sid=$1 WHERE u.id=$2 AND u.enabled FOR SHARE OF u`,
    [sid, uid],
  )
  check(
    user?.root || user?.roles?.some((r: string) => r !== 'req'),
    '需要本系统技术或管理角色',
  )
  return user
}
async function manage(c: PoolClient, sid: number, uid: number, action: string, b: Record<string, unknown>) {
  const system = await authorize(
    c,
    uid,
    sid,
    ['create', 'owner', 'enabled', 'aliases'].includes(action) ? 'admin' : undefined,
    true,
  )
  check(system.enabled, '系统已停用', 409)
  const g = await graphStatus(c, sid)
  if (action === 'create' || action === 'owner') {
    const owner = id.parse(b.ownerId)
    await eligible(c, sid, owner)
    if (action === 'create') {
      check(!g, '已创建知识库', 409)
      await c.query('INSERT INTO system_graphs(sid,owner_id) VALUES($1,$2)', [sid, owner])
    } else {
      check(g && owner !== g.ownerId, '请选择新的管理员', 409)
      await invalidateGraphTasks(c, sid)
      await c.query('UPDATE system_graphs SET owner_id=$2,directory_binding=NULL,local_digest=NULL,mode_revision=mode_revision+1 WHERE sid=$1', [sid, owner])
    }
    await audit(c, uid, sid, 'graph.' + action, { owner })
    return { ok: true }
  }
  check(g, '请先创建知识库', 409)
  if (action === 'enabled') {
    const enabled = z.boolean().parse(b.enabled)
    if (!enabled) {
      await invalidateGraphTasks(c, sid)
      await c.query('DELETE FROM graph_tickets WHERE sid=$1', [sid])
    }
    await c.query('UPDATE system_graphs SET enabled=$2 WHERE sid=$1', [sid, enabled])
    await audit(c, uid, sid, 'graph.enabled', { enabled })
    return { ok: true }
  }
  check(g.enabled, '知识库已停用', 409)
  if (action === 'aliases') {
    const term = z.string().trim().min(1).max(64).parse(b.term)
    const aliases = z.array(z.string().trim().min(1).max(64)).max(24).parse(b.aliases)
    await c.query(
      'INSERT INTO graph_aliases VALUES($1,$2,$3) ON CONFLICT(sid,term) DO UPDATE SET aliases=excluded.aliases',
      [sid, term, aliases],
    )
    return { ok: true }
  }
  if (action === 'update') {
    check(g.directoryBound && (g.version || uid === g.ownerId), '请由管理员配置本地目录并完成首次同步', 409)
    return enqueue(c, sid, uid, action)
  }
  check(g.ownerId === uid)
  await eligible(c, sid, uid)
  if (action !== 'mode') await audit(c, uid, sid, 'graph.' + action, {})
  if (action === 'mode') {
    check(b.mode === 'local', '仅支持本地知识库同步', 409)
    check(g.modeRevision === b.modeRevision, '建设模式已变更，请刷新页面', 409)
    check(!(await c.query(`SELECT 1 FROM graph_jobs WHERE sid=$1 AND ${active}`, [sid])).rowCount,
      '请先取消或完成当前任务', 409)
    const binding = z.uuid().parse(b.binding)
    await c.query(`UPDATE system_graphs SET mode_revision=mode_revision+1,directory_binding=$2,
      owner_seen=NULL,checked_at=NULL WHERE sid=$1`, [sid, binding])
    await audit(c, uid, sid, 'graph.directoryChanged', {})
    await enqueue(c, sid, uid, 'localSync')
    return { ok: true }
  }
  if (action === 'cancel') {
    await cancel(c, sid)
    return { ok: true }
  }
  if (action === 'rollback') {
    const version = id.parse(b.version)
    check(g.versions.includes(version), '版本已失效', 409)
    await cancel(c, sid)
    await c.query('UPDATE system_graphs SET version=$2,local_digest=NULL WHERE sid=$1', [sid, version])
    return { version }
  }
  throw new Problem(404, '未知操作')
}
async function agent(c: PoolClient, uid: number, action: string, b: Record<string, unknown>, jobId?: number) {
  const sid = id.parse(b.sid)
  await authorize(c, uid, sid, undefined, true)
  await eligible(c, sid, uid)
  const {
    rows: [g],
  } = await c.query('SELECT * FROM system_graphs WHERE sid=$1 AND owner_id=$2 AND enabled', [sid, uid])
  check(g, '当前账号没有可用的管理授权')
  check(g.directory_binding && b.binding === g.directory_binding, '请使用已绑定本地目录的执行端', 409)
  await c.query('UPDATE system_graphs SET owner_seen=now() WHERE sid=$1', [sid])
  if (action === 'heartbeat') return { ok: true }
  if (action === 'claim') {
    const lease = randomUUID()
    const {
      rows: [job],
    } = await c.query(
      `UPDATE graph_jobs SET status='running',stage=$3,progress=NULL,lease=$2,expires=now()+interval '180 seconds',candidate=NULL,sha=NULL
    WHERE sid=$1 AND source_mode=$4 AND (status='queued' OR (status='running' AND expires<=now())) RETURNING id,trigger`,
      [sid, lease, '检查本地知识库', g.mode],
    )
    return { job: job ? { ...job, lease, digest: g.local_digest } : null }
  }
  const {
    rows: [job],
  } = await c.query(
    `UPDATE graph_jobs SET expires=now()+interval '180 seconds' WHERE sid=$1 AND id=$2 AND lease=$3 AND status='running' AND expires>now() RETURNING id,trigger`,
    [sid, jobId, z.uuid().parse(b.lease)],
  )
  check(job, '任务已取消或租约已过期', 409)
  if (action === 'progress') {
    const stage = z.enum(['validate', 'upload']).parse(b.stage)
    await c.query('UPDATE graph_jobs SET stage=$2 WHERE id=$1 AND candidate IS NULL',
      [job.id, stage === 'validate' ? '校验本地图谱' : '上传业务知识'])
  } else if (action === 'fail') {
    const reasons = {
      missing: '未找到知识库目录或图谱文件，请检查目录并完成两份图谱生成',
      invalid: '本地图谱格式无效或文件过大', unstable: '文件正在更新，请稍后重试',
      mismatch: '两份图谱版本不一致，请重新生成业务图谱', partial: '知识库尚未完整生成',
      unsafe: '文件访问或安全校验失败，请检查目录权限与内容',
      validation: '业务图谱校验失败，请检查内容及流程覆盖范围', unknown: '同步中断，请检查网络和登录状态',
    }
    const reason = z.enum(['missing','invalid','unstable','mismatch','partial','unsafe','validation','unknown']).parse(b.reason)
    await c.query('UPDATE system_graphs SET checked_at=now() WHERE sid=$1', [sid])
    await c.query(
      "UPDATE graph_jobs SET status='failed',finished=now(),stage=$2,candidate=NULL,lease=NULL WHERE id=$1",
      [job.id, reasons[reason]],
    )
  } else if (action === 'upload') {
    const sha = z
      .string()
      .regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/)
      .parse(b.sha)
    const digest = z.string().regex(/^[a-f0-9]{64}:[a-f0-9]{64}$/).parse(b.digest)
    let graph: Graph
    try {
      graph = validateGraph(b.graph)
    } catch {
      throw new Problem(422, '业务图谱结构、关系或安全检查失败')
    }
    await c.query("UPDATE graph_jobs SET candidate=$2,sha=$3,stage='候选版本已检查' WHERE id=$1", [
      job.id,
      { graph, digest },
      sha,
    ])
  } else if (action === 'complete') {
    let unchanged = z.boolean().parse(b.unchanged)
    let version = g.version
    let localDigest = g.local_digest
    if (unchanged) {
      const matches = localDigest && b.digest === localDigest
      check(version && matches, '必须上传完整图谱', 409)
    } else {
      const {
        rows: [candidate],
      } = await c.query('SELECT candidate,sha FROM graph_jobs WHERE id=$1', [job.id])
      const graph: Graph = candidate.candidate?.graph ?? candidate.candidate
      check(graph, '请先上传候选版本', 409)
      localDigest = candidate.candidate.digest
      unchanged = !!(await c.query(`SELECT 1 FROM graph_versions WHERE sid=$1 AND version=$2
        AND source_mode='local' AND graph=$3::jsonb`, [sid, version, JSON.stringify(graph)])).rowCount
      if (!unchanged) {
        const stats = {
          domains: graph.nodes.filter((n) => n.type === 'domain').length,
          flows: graph.nodes.filter((n) => n.type === 'flow').length,
          rules: graph.nodes.reduce((total, n) => total + n.rules.length, 0),
        }
        const prior = await graphStatus(c, sid)
        check(
          job.trigger === 'localSync' || !prior.stats || stats.flows * 2 >= prior.stats.flows,
          '业务流程骤减，请核实图谱完整性后重新确认目录',
          422,
        )
        version = Math.max(g.last_version, g.version ?? 0) + 1
        await c.query(
          'INSERT INTO graph_versions(sid,version,graph,stats,sha,digest,commits,source_mode) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
          [sid, version, graph, stats, candidate.sha, hash(JSON.stringify(graph)), '[]', g.mode],
        )
        await c.query(
          'DELETE FROM graph_versions WHERE sid=$1 AND version NOT IN (SELECT version FROM graph_versions WHERE sid=$1 ORDER BY version DESC LIMIT 3)',
          [sid],
        )
      }
    }
    await c.query(
      `UPDATE system_graphs SET version=$2,local_digest=$3,last_version=greatest(last_version,$2),checked_at=now() WHERE sid=$1`,
      [sid, version, localDigest],
    )
    // The two hashes are ordered as structure, domain. Older clients stored only their combined hash.
    const previous = g.local_digest?.split(':')
    const changed = previous?.length === 2
      ? localDigest.split(':').filter((entry: string, i: number) => entry !== previous[i]).length
      : g.local_digest === localDigest || g.local_digest === hash(localDigest) ? 0 : 2
    const result = changed === 0 ? '本地知识库暂无更新'
      : (previous?.length === 1 ? '已重新同步 ' : '已更新 ') + changed + ' 个图谱文件 · ' +
        (unchanged ? '业务知识无变化' : '已发布 V' + version)
    await c.query(
      "UPDATE graph_jobs SET status='succeeded',stage=$2,lease=NULL,candidate=NULL,finished=now() WHERE id=$1",
      [job.id, result],
    )
    await audit(c, uid, sid, 'graph.publish', { version, unchanged, jobId })
    return { version }
  } else throw new Problem(404, '未知任务操作')
  return { ok: true }
}

const queryType = z.enum(['search', 'workflow', 'rules', 'related'])
const queryInput = z.strictObject({
  query: z.string().trim().min(1).max(256),
  version: id,
  base: z.number().int().nonnegative(),
  num: id.optional(),
})
async function lookup(
  c: PoolClient,
  sid: number,
  uid: number,
  token: string,
  action: z.infer<typeof queryType>,
  input: unknown,
) {
  const b = queryInput.parse(input)
  const s = await authorize(c, uid, sid, 'req', true)
  if (b.num) {
    const {
      rows: [r],
    } = await c.query(
      "SELECT maintainer,max(version) AS version FROM requirements JOIN records USING(sid,num) WHERE sid=$1 AND num=$2 AND kind='req' GROUP BY maintainer",
      [sid, b.num],
    )
    check(r && (s.root || r.maintainer === uid) && r.version === b.base, '请核对需求维护人及版本', 409)
  } else check(!b.base, '无效需求版本', 400)
  const {
    rows: [v],
  } = await c.query(
    `SELECT digest FROM graph_versions JOIN system_graphs USING(sid,version) WHERE sid=$1 AND version=$2 AND enabled`,
    [sid, b.version],
  )
  check(v, '知识库版本已变化，请重新调查', 409)
  const key = sid + ':' + v.digest
  let graph = snapshots.get(key)
  if (!graph) {
    const {
      rows: [snapshot],
    } = await c.query('SELECT graph FROM graph_versions WHERE sid=$1 AND version=$2', [sid, b.version])
    graph = snapshot.graph as Graph
    if (snapshots.size >= 8) snapshots.delete(snapshots.keys().next().value!)
    snapshots.set(key, graph)
  }
  const aliases = await c.query('SELECT term,aliases FROM graph_aliases WHERE sid=$1', [sid])
  const result = searchGraph(
    graph,
    action,
    b.query,
    Object.fromEntries(aliases.rows.map((a) => [a.term, a.aliases])),
  )
  const ticket = randomUUID()
  await c.query(
    'INSERT INTO graph_tickets(ticket,sid,uid,session_hash,num,base,version,action,nodes) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [
      ticket,
      sid,
      uid,
      hash(token),
      b.num ?? null,
      b.base,
      b.version,
      action,
      result.hits.map((hit) => hit.id),
    ],
  )
  return { ...result, ticket, version: b.version }
}
export const graphReview = z.strictObject({ version: id, tickets: z.array(z.uuid()).min(1).max(64) })
export async function linkGraph(
  c: PoolClient,
  sid: number,
  uid: number,
  token: string,
  num: number | undefined,
  base: number,
  record: number,
  review: z.infer<typeof graphReview>,
) {
  const { rows } = await c.query(
    `SELECT action,nodes FROM graph_tickets JOIN system_graphs USING(sid,version)
 WHERE enabled AND sid=$1 AND uid=$2 AND session_hash=$3 AND num IS NOT DISTINCT FROM $4 AND base=$5 AND version=$6 AND ticket=ANY($7::uuid[]) AND expires>now()`,
    [sid, uid, hash(token), num ?? null, base, review.version, review.tickets],
  )
  check(
    rows.length === review.tickets.length && rows.some((r) => r.action === 'search'),
    '知识依据过期或变化，请重新检索',
    409,
  )
  await c.query('INSERT INTO graph_references(record,sid,version,nodes) VALUES($1,$2,$3,$4)', [
    record,
    sid,
    review.version,
    [...new Set(rows.flatMap((r) => r.nodes))],
  ])
}
export function installGraphs(api: Router) {
  api.get('/systems/:sid/graph/jobs/:job', async (req, res) => {
    const sid = id.parse(req.params.sid)
    res.json(
      await transaction(async (c) => {
        await authorize(c, res.locals.user.id, sid)
        const {
          rows: [job],
        } = await c.query(`SELECT ${publicJob} FROM graph_jobs WHERE sid=$1 AND id=$2`, [
          sid,
          id.parse(req.params.job),
        ])
        check(job, '未找到任务', 404)
        return job
      }),
    )
  })
  api.get('/systems/:sid/graph{/:view}', async (req, res) => {
    const sid = id.parse(req.params.sid)
    res.json(
      await transaction(async (c) => {
        const system = await authorize(c, res.locals.user.id, sid)
        const { rows: jobs } = await c.query(
          `SELECT ${publicJob} FROM graph_jobs WHERE sid=$1 ORDER BY id DESC LIMIT 50`,
          [sid],
        )
        if (req.params.view === 'jobs') return { jobs }
        check(!req.params.view, '未知操作', 404)
        const g = await graphStatus(c, sid)
        return {
          mode: 'local',
          ownerId: null,
          ownerName: null,
          enabled: false,
          version: null,
          stats: null,
          versions: [],
          online: false,
          ...g,
          hasRepo: !!publicRepo(system.repo),
          ...(g?.version ? {
            commits: (await c.query('SELECT commits FROM graph_versions WHERE sid=$1 AND version=$2', [sid, g.version])).rows[0]?.commits,
          } : {}),
          job: jobs[0] ?? null,
        }
      }),
    )
  })
  api.post('/systems/:sid/graph{/:action}', async (req, res) => {
    const sid = id.parse(req.params.sid),
      uid = res.locals.user.id,
      action = req.params.action ?? 'create'
    check(action !== 'source', '接口不存在', 404)
    const q = queryType.safeParse(action)
    res.json(
      await transaction((c) =>
        q.success
          ? lookup(c, sid, uid, res.locals.token, q.data, req.body)
          : manage(c, sid, uid, action, req.body),
      ),
    )
  })
  api.post(['/graph-agent/:action', '/graph-agent/jobs/:job/:action'], async (req, res) => {
    const action = z.string().parse(req.params.action),
      job = req.params.job
    check(!job === ['claim', 'heartbeat'].includes(action), '未知操作', 404)
    res.json(
      await transaction((c) =>
        agent(c, res.locals.user.id, action, req.body, job ? id.parse(job) : undefined),
      ),
    )
  })
  const run = () => scheduleGraphs().catch(() => console.error('知识库调度失败，将自动重试'))
  void run()
  setInterval(run, 30000).unref()
}
