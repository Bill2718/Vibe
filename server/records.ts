import { policy } from './policies.ts'
import { ownedRun, proof, verifySubmission } from './requirement-runs.ts'
import { current } from './knowledge.ts'
import { prepareReview, reviewSchema } from './record-knowledge.ts'
import {stagePilot} from './skills.ts'
import {checkStageRecord,stageProof as stageSchema} from './stage-runs.ts'
import { fingerprint, receipt } from './receipts.ts'
import { z } from 'zod'
import { analysisEnabled, authorize, transaction, check, id, text } from './core.ts'
import { parseDocument } from './document.ts'
import type { AttachmentRef } from './blocknote.ts'
import { publishFiles } from './attachments.ts'
import { timing, linkTime } from './schedule.ts'
import { publicRepos } from './git.ts'

type ScopeSystem = {
  repo: Record<string, string> | null
}
function analysisScope(system: ScopeSystem, stage: 'design' | 'development', useRepositories: boolean) {
  const repos = publicRepos(system.repo)
  const repositories = repos.map(({ bindingId }) => ({
    bindingId, directories: analysisEnabled && useRepositories ? ['.'] : [],
  }))
  const first = repositories.find(r => r.directories.length) ?? repositories[0]
  const directories = first?.directories ?? []
  return { bindingId: first?.bindingId ?? null, directories, repositories,
    scope: fingerprint(['local-repositories-v2', stage, repos.map(({ bindingId, source, branch }) => ({ bindingId, source, branch })), repositories]) }
}
export const designScope = (system: ScopeSystem, useRepositories = false) => analysisScope(system, 'design', useRepositories)
export const developmentScope = (system: ScopeSystem) => analysisScope(system, 'development', true)

const commitList = z.array(z.strictObject({
  bindingId: z.uuid(), sha: z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/),
})).optional()
const sessionEvidence = z.strictObject({
  commits: commitList,
  scope: z.string().regex(/^[a-f0-9]{64}$/),
  sha: z
    .string()
    .regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
    .optional(),
  references: z.array(z.strictObject({ bindingId: z.uuid().optional(), path: z.string().min(1).max(1024), from: id, to: id })).max(80),
})
function validateReferences(
  references: z.infer<typeof sessionEvidence>['references'],
  sha: string | undefined,
  directories: string[],
) {
  check(
    references.every(
      (r) =>
        sha &&
        r.from <= r.to &&
        !r.path.startsWith('/') &&
        !r.path.includes('\\') &&
        r.path.split('/').every((x) => x && !x.startsWith('.')) &&
        directories.some((d) => d === '.' || r.path === d || r.path.startsWith(d + '/')),
    ),
    '无效的引用位置',
    400,
  )
}
function validateTrace(scope: ReturnType<typeof analysisScope>, trace: Partial<z.infer<typeof sessionEvidence>>) {
  const active = scope.repositories.filter(r => r.directories.length)
  const refs = trace.references ?? []
  if (!trace.sha && !trace.commits && !refs.length) return
  check(trace.sha && active.length, '代码授权已失效', 409)
  if (scope.repositories.length === 1) {
    check(!trace.commits && refs.every(r => !r.bindingId), '仓库范围不匹配', 409)
    validateReferences(refs, trace.sha, scope.directories)
    return
  }
  const commits = trace.commits
  check(commits && commits.length === active.length && commits[0]?.sha === trace.sha &&
    active.every((r,i) => commits[i].bindingId === r.bindingId), '联合分析基线不完整，请重新进入', 409)
  check(refs.every(ref => active.some(r => r.bindingId === ref.bindingId)), '引用仓库未授权', 409)
  for (const [i, repo] of active.entries())
    validateReferences(refs.filter(ref => ref.bindingId === repo.bindingId), commits[i].sha, repo.directories)
}
const envelope = z.object({
  requestId: z.uuid().optional(),
  timing: timing.optional(),
  designSession: sessionEvidence.optional(),
  developmentSession: z
    .strictObject({
      scope: z.string().length(64),
      commits: commitList,
      references: sessionEvidence.shape.references.optional(),
      sha: sessionEvidence.shape.sha.unwrap(),
    })
    .optional(),
  designAnalysis: z.uuid().optional(),
  analysis: z.uuid().optional(),
  graph: z.never().optional(), // Reject obsolete clients instead of silently losing their evidence.
  knowledge: reviewSchema.optional(),
  kind: z.enum(['req', 'design', 'devDesign', 'dev', 'test']),
  num: id.optional(),
  base: z.number().int().nonnegative(),
  parent: id.optional(),
  content: z.record(z.string(), z.unknown()),
})
const body = z.string().trim().max(40000)
const item = z.object({ scene: body, expected: body, actual: body.optional() })
const rich = {
  devDesign: z.object({ doc: z.unknown() }),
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
  dev: z.object({
    changes: body.min(1),
    self: body,
    notes: body,
    sha: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
    bindingId: z.uuid(),
    message: z.string().trim().max(500).optional(),
  }),
  test: z.object({
    environment: body,
    cases: z.array(item),
    issues: body,
    result: z.enum(['通过', '未通过', '未完成']),
  }),
}
// Match only the first cell of a real test row, never a TC mentioned in prose or evidence.
function checkTestLinks(content: Record<string, unknown>, review: z.infer<typeof reviewSchema>) {
  const links = new Set(review.decisions.flatMap(d => d.cases ?? []))
  if (!links.size) return
  const seen = new Set<string>()
  function row(name: string) {
    const key = /^TC-[0-9]{1,6}(?![a-zA-Z0-9_-])/.exec(name.trim())?.[0]
    if (!key) return
    check(!seen.has(key), '测试项编号重复', 400)
    seen.add(key)
  }
  type Text = { text?: string; content?: Text[] }
  type Block = { type: string; content?: { rows?: { cells: { content: Text[] }[] }[] }; children?: Block[] }
  const plain = (runs: Text[]): string => runs.map(t => t.text ?? plain(t.content ?? [])).join('')
  function visit(blocks: Block[]) {
    for (const b of blocks) {
      if (b.type === 'table') for (const r of b.content?.rows ?? []) {
        if (r.cells.length === 5) row(plain(r.cells[0].content))
      }
      if (b.children) visit(b.children)
    }
  }
  visit((content.doc as { blocks?: Block[] })?.blocks ?? [])
  for (const item of (content.cases ?? []) as {scene: string}[]) row(item.scene)
  check([...links].every(id => seen.has(id)), '关联的测试项已删除或编号不匹配，请重新核对', 400)
}

export async function record(sid: number, uid: number, input: unknown, token: string, runId?:string) {
  const {managed,stageProof,...request}=z.object({managed:proof.optional(),stageProof:stageSchema.optional()}).passthrough().parse(input)
  check(runId===managed?.runId,'请通过对应的需求运行提交',400)
  const owner={sid,uid,login:token}
  const e = envelope.parse(request)
  if(stageProof)check(!managed && e.kind!=='req' && e.requestId,'阶段凭据不符',400)
  if(managed) check(e.kind==='req' && e.requestId,'仅支持需求提交',400)
  const kind = e.kind
  const stage = kind === 'devDesign' ? 'dev' : kind
  const key = e.requestId
  const hash = key ? fingerprint(stageProof?{stageProof,request}:managed?{managed,request}:e) : undefined
  if(stageProof && key){
    const prior=await transaction(async c=>{
      await authorize(c,uid,sid,stage,true)
      const saved=await receipt(c,sid,uid,key,hash)
      await checkStageRecord(c,owner,stageProof,request,saved?.id)
      return saved
    })
    if(prior)return prior
  }
  if(managed && key){
    const prior=await transaction(async c=>{
      const sys=await authorize(c,uid,sid,'req',true)
      const run=await ownedRun(c,owner,managed.runId,managed.sessionId)
      const saved=await receipt(c,sid,uid,key,hash)
      if(!saved) await verifySubmission(c,owner,sys,run,managed,request)
      return saved
    })
    if(prior) return prior
  }
  const files: AttachmentRef[] = []
  const content: Record<string, unknown> =
    kind === 'devDesign' || (kind !== 'dev' && 'doc' in e.content)
      ? { ...rich[kind].parse(e.content), doc: parseDocument(e.content.doc, files) }
      : forms[kind].parse(e.content)
  let knowledge: Awaited<ReturnType<typeof prepareReview>> | undefined
  if (e.knowledge) {
    if (key && !managed && !stageProof) {
      const saved = await transaction(async c => {
        await authorize(c, uid, sid, stage)
        return receipt(c, sid, uid, key, hash)
      })
      if (saved) return saved
    }
    if (kind === 'test') checkTestLinks(content, e.knowledge)
    const sha = kind === 'dev' ? e.developmentSession?.sha ?? String(content.sha) : undefined
    knowledge = await prepareReview(
      { sid, uid, stage: kind, parent: e.parent, num: e.num, base: e.base, requestId: managed?.searchId ?? key, sha, runId },
      e.knowledge,
      !!managed || (kind === 'dev' && !!e.developmentSession),
    )
  }
  return transaction(async (c) => {
    const system = await authorize(c, uid, sid, stage, true)
    // Authorization holds the system row lock until the receipt is committed.
    if (key) {
      const saved = await receipt(c, sid, uid, key, hash)
      if (saved) return saved
    }
    if (stagePilot && !stageProof && (e.designSession || e.developmentSession)) {
      const { rowCount } = await c.query(
        'SELECT 1 FROM skill_stage_settings WHERE sid=$1 AND stage=$2 AND enabled', [sid, kind])
      check(!rowCount, '本阶段已启用 Skill，请升级插件并重开会话', 409)
    }
    if(stageProof) await checkStageRecord(c,owner,stageProof,request)
    if (managed){
      const run=await ownedRun(c,owner,managed.runId,managed.sessionId)
      await verifySubmission(c,owner,system,run,managed,request)
    }
    if (knowledge) check(knowledge.policyRevision === (await policy(c, sid, kind)).revision,
      '知识策略已变化，请重新检索', 409)
    const binding = await current(c, sid)
    check(binding.state === 'active' ? knowledge?.revision === binding.revision : !knowledge,
      '请先核对当前系统的知识参考，配置变更后需重新打开编辑器', 409)
    check(!e.analysis,'请使用新版 DSH 需求会话',409)
    if (e.designAnalysis) check(kind === 'design' && analysisEnabled, '方案分析不可用', 400)
    let designEvidence: unknown = e.designAnalysis
      ? await (
          await import('./design.ts')
        ).verifyDesign(
          c,
          { sid, uid, token, num: e.num!, base: e.base, parent: e.parent! },
          e.designAnalysis,
          content.doc,
        )
      : null
    if (e.designSession) {
      check(kind === 'design' && !e.designAnalysis, '方案依据类型错误', 400)
      const trace = e.designSession
      const business = designScope(system)
      const scope = trace.scope === business.scope ? business : designScope(system, true)
      check(scope.scope === trace.scope, '仓库已变更，请重新打开方案', 409)
      validateTrace(scope, trace)
      const repos = publicRepos(system.repo)
      designEvidence = {
        parent: e.parent,
        uses: (trace.commits ?? [{ bindingId: trace.sha ? scope.bindingId : null, sha: trace.sha }]).map(({ bindingId, sha }) => {
          const repo = repos.find(r => r.bindingId === bindingId)
          const references = trace.references.filter(r => !r.bindingId || r.bindingId === bindingId)
          return { skill: 'vibe-design', engine: 'desktop-session', reviewed: false, source: 'client-reported',
            bindingId, branch: repo?.branch, name: repo?.name, sha, references,
            status: references.length ? 'partial' : 'unverified' }
        }),
      }
    }
    if (e.developmentSession) {
      const scope = developmentScope(system)
      check(
        stage === 'dev' && scope.directories.length && scope.scope === e.developmentSession.scope,
        '开发仓库或会话范围已变化，请重新进入',
        409,
      )
      validateTrace(scope, e.developmentSession)
      if (kind === 'dev') {
        check(content.bindingId === scope.bindingId, '开发会话提交与编码目标仓库不符', 409)
        const latest = await c.query(
          "SELECT id,content FROM records WHERE sid=$1 AND num=$2 AND kind='devDesign' ORDER BY version DESC LIMIT 1",
          [sid, e.num],
        )
        const row = latest.rows[0]
        check(
          row &&
            row.id === e.parent &&
            row.content.developmentSession?.scope === scope.scope &&
            row.content.developmentSession.sha === e.developmentSession.sha &&
            fingerprint(row.content.developmentSession.commits ?? []) === fingerprint(e.developmentSession.commits ?? []),
          '开发设计或基线已变化',
          409,
        )
      }
      if (e.developmentSession.references) {
        check(kind === 'devDesign', '代码依据仅适用于开发设计', 400)
      }
      content.developmentSession = e.developmentSession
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
      const hasDetail =
        kind === 'dev' &&
        (
          await c.query("SELECT 1 FROM records WHERE sid=$1 AND num=$2 AND kind='devDesign' LIMIT 1", [
            sid,
            num,
          ])
        ).rowCount
      const parentKind = {
        design: 'req',
        devDesign: 'design',
        dev: hasDetail ? 'devDesign' : 'design',
        test: 'dev',
      }[kind]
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
        hasDetail ? '请选择同一需求的开发设计版本，若列表未更新请刷新' : '请选择本系统同一需求的上游记录',
        400,
      )
    }
    if (kind === 'dev') {
      const repo = publicRepos(system.repo).find(r => r.bindingId === content.bindingId)
      check(repo, '仓库绑定已更新，请刷新后重新选择提交', 409)
      // Client supplied metadata is a declaration, not server-verified Git history.
      content.git = {
        sha: content.sha,
        message: content.message || '',
        branch: repo.branch,
        repoId: repo.bindingId,
      }
      delete content.sha
      delete content.message
      delete content.bindingId
    }
    check(e.base === (latest?.version || 0), '此记录已有新版本，请保留修改内容，刷新后再提交', 409)
    const {
      rows: [row],
    } = await c.query(
      `INSERT INTO records(sid,num,kind,version,parent,uid,content)
      VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,num,version`,
      [sid, num, kind, e.base + 1, e.parent || null, uid, content],
    )
    if(stageProof) await c.query('UPDATE stage_runs SET result=$2 WHERE id=$1',[stageProof.runId,row.id])
    if (managed) await c.query('UPDATE requirement_runs SET result=$2 WHERE id=$1',[managed.runId,row.id])
    if (knowledge) await c.query(
      'INSERT INTO record_knowledge(record,sid,revision,review) VALUES($1,$2,$3,$4)',
      [row.id, sid, knowledge.revision, knowledge])
    if (designEvidence) await c.query('INSERT INTO design_evidence VALUES($1,$2)', [row.id, designEvidence])
    await publishFiles(c, sid, uid, kind, row.id, files)
    await linkTime(c, sid, uid, system, stage, num!, row.id, !e.num, e.timing)
    if (key)
      await c.query(
        'INSERT INTO submission_receipts(sid,uid,request_id,fingerprint,record_id,num) VALUES($1,$2,$3,$4,$5,$6)',
        [sid, uid, key, hash, row.id, num],
      )
    return row
  })
}
