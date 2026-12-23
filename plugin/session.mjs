import { sessionStore, basis } from './session-store.mjs'
import { selectBaseSkill, attachBaseSkill } from './base-skill.mjs'
import { isDeepStrictEqual } from 'node:util'
import { editsField, editBlocks, locations, replaceText } from './document-edit.mjs'
import { assembleDraft, partField, docField, fullDraft, fullInstruction, previewDocument as preview, revisionSummary } from './full-document.mjs'
import { createHandoffGuard, delegationNotice, skillPrompt } from './session-policy.mjs'
import { submissionGuard, userMessages, utterance } from './submission-intent.mjs'
import { knowledgePrompt, installKnowledgeAccess, knowledgeTools } from './weknora.mjs'
import { prepareSkills, attachSkills, disposeSkills, recommendations } from './enterprise-skills.mjs'
import { mcpFields, queryMcp, presentSkill } from './skill-runtime.mjs'
import { loadTesting, registerTesting } from './testing-session.mjs'
import { repositoryGuidance, sessionEvidence, testRepositoryGuidance, testingScope } from './repository-context.mjs'
import { authorizeDev, loadDev, registerDev } from './development-session.mjs'
import {
  authorizeDesign,
  loadDesign,
  designContext,
  designDraft,
  designFields,
  designChanges,
} from './design-session.mjs'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { readFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { requestVibe } from './vibe-record.mjs'
import { template } from '../editor/templates.js'
import { managedBaseSkill, resolveRequirement, readRequirement, stageMode, bindStage, enterStage, stageCall, prepareStage } from './skill-runtime.mjs'

const legacySkill = () => readFileSync(new URL('./skills/vibe-requirement/session.md', import.meta.url), 'utf8')
const check = (ok, message) => {
  if (!ok) throw Error(message)
}
const nonempty = (v) => typeof v === 'string' && v.trim().length > 0
const label = (task) => (task.num ? task.system.code + '-' + String(task.num).padStart(4, '0') : '新建需求')
function runs(value, out = []) {
  if (Array.isArray(value)) for (const item of value) runs(item, out)
  else if (value?.type === 'text') out.push(value)
  else if (value) for (const key of ['content', 'rows', 'cells', 'children']) runs(value[key], out)
  return out
}
// Keep row addressing and append on the same unambiguous, unmerged table.
function acceptanceTable(blocks) {
  const tables = blocks.filter(b => b.type === 'table' &&
    b.content.rows[0]?.cells.length === 2 &&
    b.content.rows[0].cells.every((cell, i) =>
      runs(cell).map(t => t.text).join('') === ['验收场景', '预期结果'][i]))
  if (!tables.length && !blocks.some(b => b.type === 'table')) return null
  check(tables.length === 1, '验收表无法唯一定位，请在工作台编辑')
  const { rows } = tables[0].content
  check(rows.every(row => row.cells.length === 2 && row.cells.every(
    cell => (cell.props?.rowspan ?? 1) === 1 && (cell.props?.colspan ?? 1) === 1,
  )), '复杂表格请在工作台编辑')
  return rows
}

export function makeDraft(content, input) {
  const { title, background, goal, detail, cases = [], changes = [] } = input
  check(
    Array.isArray(cases) && cases.every((row) => nonempty(row.scene) && nonempty(row.expected)),
    '请补全验收行',
  )
  if (!content) {
    check(
      input.action === 'draft' && [title, background, goal, detail].every(nonempty) && cases.length,
      '请填写标题、三段正文和验收行',
    )
    return {
      title,
      doc: { type: 'blocknote', version: 1, blocks: template('req', { background, goal, detail, cases }) },
    }
  }
  check(input.action === 'edit', '请用 edit 传完整新版 doc')
  const copy = structuredClone(content)
  if (nonempty(title)) copy.title = title
  for (const { from, to, row, column } of changes) {
    check(nonempty(from) && typeof to === 'string', '请提供原文及替换值')
    const scoped = row !== undefined || column !== undefined
    let target = copy.doc.blocks
    if (scoped) {
      const rows = acceptanceTable(target)
      check(rows && Number.isSafeInteger(row) && row > 0 && row < rows.length &&
        ['scene', 'expected'].includes(column), '请核对验收行号和列名，首条为第 1 行，不含表头')
      target = rows[row].cells[column === 'scene' ? 0 : 1]
    }
    const hits = runs(target).filter((run) => run.text.includes(from))
    if (!scoped && from === content.title && (!title || title === to) && !hits.length) {
      copy.title = to
      continue
    }
    if (scoped) {
      const cell = Array.isArray(target) ? target : target.content
      replaceText([{type:'paragraph',content:cell}],from,to)
    } else replaceText(target,from,to)
  }
  if (cases.length) {
    const additions = template('req', { cases })
    const blocks = copy.doc.blocks
    const rows = acceptanceTable(blocks)
    if (rows) rows.push(...additions.at(-1).content.rows.slice(1))
    else blocks.push(...additions)
  }
  return copy
}

function candidate(t,args,design) {
  if (args.action === 'restore' || args.action === 'preview') return t.content
  if (args.edits !== undefined) {
    check(args.action === 'edit' && t.content && args.revision === (t.editRevision ?? 0),
      '请从 context 读取最新位置和 revision')
    check(args.doc === undefined,'edits 与 doc 只能选一种')
    const {edits,...rest}=args
    return fullDraft(t,{...rest,doc:editBlocks(t.content.doc,edits)})
  }
  if (args.doc !== undefined) return fullDraft(t,args)
  return design ? designDraft(t,args,runs) : makeDraft(t.content,args)
}

function commit(task) {
  const { origin, cookie, uid, sid, draft: request } = task
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('./vibe-record.mjs', import.meta.url))], {
      env: { ELECTRON_RUN_AS_NODE: '1', NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS },
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 50000,
    })
    let result = ''
    child.stdout.setEncoding('utf8').on('data', (chunk) => (result += chunk))
    const unknown = () => resolve({ error: '提交回执未知，请在原会话重试', submissionState: 'unknown' })
    child.on('error', unknown)
    child.stdin.on('error', unknown)
    child.on('close', () => {
      try {
        resolve(JSON.parse(result))
      } catch {
        resolve({ error: '提交回执未知，请在原会话重试', submissionState: 'unknown' })
      }
    })
    child.stdin.end(JSON.stringify({ origin, cookie, uid, sid, request, recovering: !!task.recovering }))
  })
}
const pendingDetail = '（已提交，详情待同步）'
async function savedReceipt(task, call) {
  if (task.saved?.endsWith(pendingDetail) && task.record) {
    try {
      const {content} = await call(task, 'systems/' + task.sid + '/board/records/' + task.record)
      if (content) task.saved = task.saved.slice(0, -pendingDetail.length)
    } catch { /* Keep the valid receipt and retry only this read next time. */ }
  }
  return task.saved
}
const str = { type: 'string' }
const pairs = (a, b) => ({
  type: 'array',
  items: { type: 'object', required: [a, b], properties: { [a]: str, [b]: str } },
})
export function installSessions(ctx, endpoint, home, desktopSessions, bridge) {
  const currentOrigin = typeof endpoint === 'function' ? endpoint : () => endpoint
  const handoff = createHandoffGuard()
  const transferred = '转交已完成。当前会话只需告知用户已转交，不能代办或宣称已登记。请勿继续调查这项任务、轮询、读取其他会话日志或插件内部文件。如无其他独立任务，结束本轮。'
  const messagesOf = session => userMessages(session, tasks.get(session.id))
  const tasks = new Map()
  const store = desktopSessions && sessionStore(home)
  const restoring = new Map()
  let disposed = false
  const closed = new Set()
  function release(t) {
    t.cancelled = true
    disposeSkills(t)
    if (tasks.get(t.sessionId) === t) tasks.delete(t.sessionId)
    if (!t.persist) closed.add(t.sessionId)
  }
  function revoke(cookie) {
    for (const t of tasks.values()) if (!cookie || t.cookie === cookie) release(t)
  }
  ctx.effect?.(() => () => { disposed = true; revoke() })
  async function cancel(t) {
    if (t.cancelled) return
    release(t)
    store?.remove(t.sessionId)
    closed.add(t.sessionId)
    if (t.stageRun) await stageCall(t, call, 'stop')
    if (t.skillRun?.managed) await managedCall(t, 'stop')
    if (t.trial && t.skillRun) await call(t, 'systems/'+t.sid+'/skill-runs/'+t.skillRun.runId+'/stop', {})
  }
  const testingRoot = join(home, 'testing')
  mkdirSync(testingRoot, { recursive: true, mode: 0o700 })
  const trialRoot = join(home, 'skill-trials')
  mkdirSync(trialRoot, { recursive: true, mode: 0o700 })
  const root = join(home, 'requirements')
  const devRoot = join(home, 'development')
  mkdirSync(devRoot, { recursive: true, mode: 0o700 })
  const designRoot = join(home, 'designs')
  mkdirSync(designRoot, { recursive: true, mode: 0o700 })
  mkdirSync(root, { recursive: true, mode: 0o700 })
  async function call(t, path, body) {
    try {
      return await requestVibe(t.origin, t.cookie, t.uid, path, body)
    } catch (error) {
      if (store && error.status === 401) error.message = '请在 Vibe 工作台重新登录原账号后继续'
      if (store && [404,409].includes(error.status) &&
          /\/(stage-runs|requirement-runs)\/[^/]+\/(check|read|requirement|loaded)$/.test(path)) {
        error.message += '。原受管运行不可用，请核对工作台运行状态，未自动创建新运行'
      }
      throw error
    }
  }
  const managedCall = (t,action,extra={}) => call(t,'systems/'+t.sid+'/requirement-runs/'+t.skillRun.runId+'/'+action,
    {sessionId:t.skillRun.sessionId,...extra})
  async function authorize(t) {
    check(!t.cancelled, '会话已结束')
    if (t.trial && t.started) check(Date.now() - t.started < 12 * 3600_000, '技能试用已过期')
    if (t.conflict) throw Error(t.conflict)
    if (desktopSessions)
      check(
        currentOrigin() === t.origin && [...desktopSessions.values()].includes(t.cookie),
        '登录已切换，请从 Vibe 重新进入',
      )
    const { user, systems, analysisEnabled } = await call(t, 'me')
    check(!t.cancelled, '会话已结束')
    const system = systems.find((s) => s.id === t.sid)
    if (!t.started && store) check(user.id === t.uid, '该会话属于其他账号，请登录原账号')
    const role = t.testing ? 'test' : t.development ? 'dev' : t.design ? 'design' : 'req'
    if (t.started && (user.id !== t.uid || !system?.enabled || !system.roles.includes(role))) {
      release(t)
      throw Error('当前账号的业务授权已变化，请重新打开')
    }
    if (t.started && (t.testing || t.development || t.design)) {
      const mode = stageMode(t,system)
      check(mode.enabled === !!t.stageRun && mode.split === t.split, '阶段接入方式已变化，请重新打开')
    }
    if (t.started) check((system?.knowledgeRevision ?? null) === (t.system?.knowledgeRevision ?? null), '知识库配置已变化，请重新打开会话')
    if (t.testing) {
      check(user.id === t.uid && system?.enabled && system.roles.includes('test'), '需要测试角色')
      check((system.knowledgeRevision ?? null) === (t.knowledgeRevision ?? null), '企业知识库已变化，请重新开始测试')
      t.system = system
      t.scope = testingScope(system, !!desktopSessions && analysisEnabled === true)
      return
    }
    if ((t.design || (t.development && !t.coding)) && system?.enabled) {
      const ids = (system.repos ?? [system.repo].filter(Boolean)).map(r => r.bindingId)
      if (t.useRepositories?.length) {
        check(Array.isArray(t.useRepositories) && ids.length === t.useRepositories.length &&
          ids.every(id => t.useRepositories.includes(id)), '仓库列表已变化，请重新打开')
      } else t.withoutGit = true
    }
    if (t.development) {
      check(user.id === t.uid && system?.enabled && system.roles.includes('dev'), '当前账号无开发权限')
      t.system = system
      return authorizeDev(t, call, home)
    }
    if (t.design) {
      check(user.id === t.uid && system?.enabled && system.roles.includes('design'), '当前账号无方案设计权限')
      t.system = system
      return authorizeDesign(t, call, home)
    }
    check(user.id === t.uid && system?.enabled && system.roles.includes('req'), '当前账号无需求权限')
    if (t.trial) check(system.roles.includes('admin'), '试用需要系统管理权限')
    if (t.started) {
      check((system.requirementSkillProtocol ?? null) === (t.system.requirementSkillProtocol ?? null),
        '需求技能接入方式已变化，请重新打开')
    }
    const roleNames = {
      admin: '系统管理员',
      req: '需求人员',
      design: '设计人员',
      dev: '开发人员',
      test: '测试人员',
    }
    t.viewer = {
      username: user.username,
      name: user.name,
      superAdmin: user.root,
      roles: system.roles.map((role) => roleNames[role] ?? role),
    }
    if (t.num) {
      const { records } = await call(t, 'systems/' + t.sid + '/board/requirements/' + t.num)
      const latest = records.find((r) => r.kind === 'req')
      check(latest && (user.root || (latest.maintainer ?? latest.uid) === user.id), '仅需求维护人可编辑')
      if (!t.pending) check(latest.id === t.record, '需求已更新，请保留修改并从最新版重新进入')
      t.base = latest.version
    }
    t.system = system
  }
  // A stale version invalidates the whole preview. Never rebase a pending write or a Git delivery.
  // A conflict never changes the binding or mutates an unsaved draft.
  async function refreshDocument(t, error) {
    if (t.conflict || t.cancelled || !t.started || !t.num || t.trial || t.pending || t.saved || t.stageSaved ||
        !/需求已更新|方案已更新|开发设计已更新|此记录已有新版本|上游、复测依据或当前版本不符|当前版本已变化|已有新的开发记录|已有更新版本/.test(error.message))
      throw error
    const kind = t.testing ? 'test' : t.development ? (t.coding ? 'dev' : 'devDesign') : t.design ? 'design' : 'req'
    const {records} = await call(t, 'systems/' + t.sid + '/board/requirements/' + t.num)
    const latest = records.find(r => r.kind === kind)
    const base = t.coding ? t.devBase : t.base
    if (!latest || latest.version <= base) throw error
    t.conflict = '当前稿基于 V' + base + '，已有 V' + latest.version +
      '。未提交，草稿已保留。停止自动操作，请由用户决定是否查看差异或从工作台重新进入。'
    throw Error(t.conflict)
  }
  async function prepare(t, id) {
    t.sessionId = id
    try {
      await bind(t, id)
      check(!t.cancelled, '会话已取消')
      if (desktopSessions) check(currentOrigin() === t.origin && [...desktopSessions.values()].includes(t.cookie), '登录已切换')
      t.opening = [initialPrompt(t), !t.trial && skillPrompt()].filter(Boolean).join('\n')
      t.persist?.()
      return { id, root: t.sessionRoot, prompt: t.opening }
    } catch (error) {
      await cancel(t).catch(() => {})
      throw error
    }
  }
  async function bind(t, id, saved) {
    check(!tasks.has(id), '会话已有绑定，请另开一个会话')
    await authorize(t)
    if (t.testing) {
      check(desktopSessions || t.system.skillStages?.test,'测试执行需要原生桌面，请从桌面工作台进入')
      t.planOnly = !desktopSessions
      await loadTesting(t, call)
    }
    else if (t.development) await loadDev(t, call, preview)
    else if (t.design) await loadDesign(t, call, preview)
    else if (t.num) {
      const { content } = await call(t, 'systems/' + t.sid + '/board/records/' + t.record)
      t.content = {
        title: content.title,
        doc: { type: 'blocknote', version: 1, blocks: template('req', content) },
      }
    }
    if (saved) {
      check(isDeepStrictEqual(saved.basis, basis(t)),
        '业务版本、仓库或知识配置已变化，原草稿已保留，请核对后重新进入')
    }
    if (t.content) t.official = t.content
    if (t.form && !t.testing) {
      check(!t.trial && !t.coding && (t.design || t.development || typeof t.form.title==='string') &&
        (t.form.base === undefined || t.form.base === t.base) && t.form.doc?.version===1 && t.form.doc.type==='blocknote' &&
        Array.isArray(t.form.doc.blocks) && !JSON.stringify(t.form.doc).includes('/uploads/'), '请检查转入的表单和附件')
      const doc = t.form.doc
      if (t.development) {
        t.documentObject = {doc}
        t.document = preview({doc})
        t.ready = false
      } else t.content = t.design ? {doc} : {title:t.form.title,doc}
      t.unsaved=true
    }
    t.sessionRoot = t.trial ? trialRoot : t.testing ? testingRoot : t.development ? devRoot : t.design ? designRoot : root
    if (t.testing && !t.planOnly) {
      t.sessionRoot = join(testingRoot, id)
      mkdirSync(t.sessionRoot, { recursive: true, mode: 0o700 })
    }
    if (!t.trial) {
      t.enterpriseAuthorize = () => authorize(t)
      const stage = knowledgeStage(t)
      const managed = stage === 'req' ? t.system.requirementSkillProtocol != null : !!t.system.skillStages?.[stage]
      if (saved) check(managed === !!(saved.stageRun || saved.skillRun), '技能接入方式已变化，请重新进入')
      if (!managed) {
        t.baseSkill = await selectBaseSkill(t, stage, call)
        if (saved) check(t.baseSkill.version === saved.skill, '基础技能版本已变化，原稿已保留，请重新进入')
        const { content, ...skillSource } = t.baseSkill
        if (content) t.stageContext = { skill:content, skillSource }
        else t.bundledSource = skillSource
      }
      await prepareSkills(t, stage, home, call)
    }
    if (saved) {
      // Reuse only the original run. Its read/loaded checks remain mandatory.
      const {latest, incomplete, ...draft} = saved.draft
      Object.assign(t, draft, {stageRun:saved.stageRun, skillRun:saved.skillRun, split:saved.split,
        openingHash:saved.openingHash})
      if (t.testing) t.testingDraft = t[latest]
      if (t.draft?.content) t.content = t.draft.content
      if (t.proposal) t.ready = false
      if (incomplete && !t.development) t.editFailed = true
      check(!disposed && store.has(id) && currentOrigin() === t.origin &&
        desktopSessions.size === 1 && desktopSessions.values().next().value === t.cookie, '登录已切换，请重新进入')
    } else if (!t.design && !t.development && !t.testing)
      t.skillRun = await resolveRequirement(t, id, call)
    else await bindStage(t,id,call)
    if (!t.trial && (t.skillRun || t.stageRun)) t.baseSkill = managedBaseSkill(ctx, t, call)
    check(!tasks.has(id), '会话已绑定')
    t.started = Date.now()
    if (store && !t.trial) t.persist = () => store.save(t)
    closed.delete(id)
    tasks.set(id, t)
  }
  const lookup = (t, { keyword, num, before } = {}) => {
    const query = new URLSearchParams()
    if (keyword !== undefined) query.set('keyword', keyword)
    if (num !== undefined) query.set('num', num)
    if (before !== undefined) query.set('before', before)
    return call(t, 'systems/' + t.sid + '/board/requirement-context?' + query)
  }
  const context = async (t, agent, args) => {
    if (!t.trial) await attachSkills(t, agent)
    const reuse = t.skillRun?.managed && t.skillAgent?.deref() === agent &&
      t.definition?.skillSource.runId === t.skillRun.runId
    t.skillAgent = undefined
    if (reuse) await managedCall(t,'check')
    const definition = reuse ? t.definition :
      t.skillRun ? await readRequirement(ctx, agent, t, call) : t.stageContext ?? { skill: legacySkill(), skillSource:t.bundledSource }
    if (t.skillRun?.managed) t.definition = definition
    if (t.trial) {
      check(!t.cancelled && t.skillRun, '试用已停止')
      return JSON.stringify({...definition,code:t.system.code,system:t.system.name,
        trial:true,limits:'仅供模拟访谈，禁止查询业务、知识检索和提交。仅在对话中展示模拟结果。'})
    }
    const result = JSON.stringify({
      ...(t.skillRun && !t.skillRun.managed ? definition : presentSkill(t,agent,args,definition)),
      ...recommendations(t),
      code: t.system.code,
      system: t.system.name,
      businessScope:
        t.system.description?.match(/(?:^|[；;。\n])\s*业务范围[：:]\s*([^\n]+)/u)?.[1]?.trim() || null,
      viewer: t.viewer,
      requirements: await lookup(t),
      knowledge: knowledgePrompt(t.system, 'req'),
      description: t.system.description,
      requirement: label(t),
      version: t.base,
      status: t.draft || t.unsaved ? '未提交修改' : t.base ? '已提交正式版本 V' + t.base : '尚未新建',
      title: t.content?.title,
      content: t.content && preview(t.content),
      doc: t.content?.doc, locations: t.content && locations(t.content.doc), revision: t.editRevision ?? 0,
      incomplete: !!t.editFailed, editHint: fullInstruction,
    })
    check(!t.cancelled, '需求会话已取消')
    if (t.skillRun) t.skillAgent = new WeakRef(agent)
    return result
  }
  const entryActions = {
    vibe_requirement: 'action=new 或 edit',
    vibe_design: 'action=design（code 为系统代码，num 为需求序号）',
    vibe_dev: 'action=develop（developmentStage 为 design 或 coding）',
    vibe_test: 'action=test',
  }
  const boundTool = task => task.testing ? 'vibe_test' : task.development ? 'vibe_dev' : task.design ? 'vibe_design' : 'vibe_requirement'
  const knowledgeStage = t => t.testing || t.design || t.development ? stageMode(t, t.system).key : 'req'
  const guardKnowledge = installKnowledgeAccess(ctx, tasks, knowledgeStage, authorize)
  // Keep the isolated administrator trial separate from business sessions.
  const maskedTrials = new WeakSet()
  // Stage endpoints require a bound task. Do not advertise unusable Vibe
  // endpoints in ordinary chats. Never filter native or third-party tools.
  const ordinaryScopes = new WeakMap()
  // Coalesce agent creation, inbox and the first tool call. Never infer
  // a binding from a title, a directory, or a model-supplied argument.
  async function restore(id, saved) {
    const b = saved.binding
    check(!disposed && currentOrigin() === b.origin, 'Vibe 服务地址已变化，请切回原服务')
    check(desktopSessions.size === 1, '请在 Vibe 工作台登录原账号后继续当前对话')
    const t = {...b, cookie:desktopSessions.values().next().value, base:0, form:saved.draft?.form}
    if (saved.receipt || saved.pending) {
      const {user,systems} = await call(t, 'me')
      check(user.id === b.uid, '该会话属于其他账号，请登录原账号')
      const role = b.testing ? 'test' : b.development ? 'dev' : b.design ? 'design' : 'req'
      check(systems.some(s => s.id === b.sid && s.enabled && s.roles.includes(role)), '当前账号已无该业务权限')
      // Never use the normal submit retry path on startup: it can write.
      let readOnly = saved.receipt
      if (saved.pending) {
        const request = saved.pending
        const {record} = await call(t, 'systems/'+b.sid+'/receipts/'+request.requestId)
        check(record?.id && record.version === request.base + 1 && (!b.num || record.num === b.num),
          '此前提交结果待核实，已保留原请求，请核对工作台，勿重复提交')
        readOnly = '原提交已有回执，记录 '+record.id+' V'+record.version+'，请在工作台核对正文'
      }
      check(!disposed && currentOrigin() === b.origin && desktopSessions.size === 1 &&
        desktopSessions.values().next().value === t.cookie, '登录已切换')
      return {readOnly, ...b}
    }
    try {
      await bind(t,id,saved)
      return t
    } catch (error) {
      disposeSkills(t)
      throw error
    }
  }
  function recover(id, saved) {
    if (!restoring.has(id)) restoring.set(id, restore(id,saved).finally(() => restoring.delete(id)))
    return restoring.get(id)
  }
  async function resume(agent) {
    const id = agent?.session?.id
    const saved = store?.read(id)
    if (!saved) return
    const b = saved.binding
    const rootForTask = b.testing ? join(testingRoot,id) : b.development ? devRoot : b.design ? designRoot : root
    check(!agent.session.header?.cwd || agent.session.header.cwd === rootForTask, 'Vibe 工作区已变化，请重新进入')
    const t = await recover(id,saved)
    if (!t.readOnly) {
      check(tasks.get(id) === t && !t.cancelled, '会话已结束')
      if (!t.boundAgent) syncTools({agent})
      check(t.boundAgent?.deref() === agent, '当前会话已恢复，请使用最新会话')
    }
    return t
  }
  const syncTools = ({ agent }) => {
    const task = tasks.get(agent.session?.id)
    if (!task && store?.has(agent.session?.id)) {
      // Keep stage tools visible even while logged out. The guard restricts
      // them to the original stage; execution waits for authorization.
      resume(agent).catch(() => {}) // Surface failures on the next explicit operation.
      return
    }
    if (desktopSessions && agent.session?.id && !task && !ordinaryScopes.has(agent)) {
      const tools = agent.ctx?.get ? agent.ctx.get('tools') : agent.ctx?.tools
      const release = tools?.restrict?.({deny:Object.keys(entryActions)})
      if (typeof release === 'function') ordinaryScopes.set(agent, release)
    } else if (task && ordinaryScopes.has(agent)) {
      ordinaryScopes.get(agent)()
      ordinaryScopes.delete(agent)
    }
    if (task && !task.trial) {
      const restored = task.boundAgent && task.boundAgent.deref() !== agent
      task.boundAgent = new WeakRef(agent)
      attachBaseSkill(task, agent)
      if (restored) {
        disposeSkills(task)
        task.refresh = authorize(task)
          .then(() => prepareSkills(task, knowledgeStage(task), home, call))
          .then(() => {
            if (task.boundAgent.deref() === agent) return attachSkills(task, agent)
          })
        task.refresh.catch(() => { if (task.boundAgent.deref() === agent) release(task) })
      } else if (!task.refresh) attachSkills(task, agent)
    }
    if (task?.trial && !maskedTrials.has(agent)) {
      const tools = agent.ctx?.get ? agent.ctx.get('tools') : agent.ctx?.tools
      tools?.restrict?.({allow:[boundTool(task)]})
      maskedTrials.add(agent)
    }
  }
  ctx.on?.('session/disposed', session => {
    // DSH also emits disposed on unload, so keep the file.
    const task = tasks.get(session.id)
    if (task?.persist && !task.busy && task.boundAgent?.deref()?.session === session) release(task)
  })
  ctx.on?.('agent/created', syncTools)
  ctx.on?.('agent/inbox/claimed', syncTools)
  ctx.tools.guard((exec) => {
    const session = exec.agent?.session
    const task = tasks.get(session?.id)
    const trial = task?.trial || session?.header?.cwd === trialRoot
    const knowledge = knowledgeTools.includes(exec.name)
    if (!trial && !knowledge && !exec.name?.startsWith('vibe_')) return
    if (!task && !trial && store?.has(session?.id)) {
      try {
        const tool = boundTool(store.read(session.id).binding)
        return exec.name === tool ? undefined : '请先调用原会话的 '+tool+' context 恢复业务'
      } catch (error) { return error.message }
    }
    if (closed.has(session?.id)) return 'Vibe 会话已结束，请重新进入'
    if (task?.boundAgent && task.boundAgent.deref() !== exec.agent) return '当前会话已恢复，请使用最新会话'
    if (task && session.header?.cwd && session.header.cwd !== task.sessionRoot) return 'Vibe 工作区已变化，请重新进入'
    if (trial) return task?.trial && exec.name === boundTool(task) ? undefined : '试用仅允许模拟需求访谈'
    if (task && knowledge) return guardKnowledge(task, exec)
    if (task && exec.name !== boundTool(task)) return '本会话已绑定，请直接使用 ' + boundTool(task) + ' 的 context，无需再次连接或转交。'
    if (!task && exec.name?.startsWith('vibe_') && exec.name !== 'vibe_connect' && handoff.blocked(session)) return transferred
    if (!task && desktopSessions && Object.hasOwn(entryActions, exec.name))
      return '这里是普通对话。用 vibe_connect 的 ' + entryActions[exec.name] +
        ' 转交当前目标，connect 只列系统，不会绑定会话。转交后由新会话调用 ' + exec.name + '，无需操作桌面。'
    if (!task && [root, designRoot, devRoot, testingRoot].includes(session?.header?.cwd) && exec.name !== 'vibe_connect')
      return '请先连接 Vibe'
  })
  ctx.on?.('tools/pre-execute', async (exec, next) => {
    const t = tasks.get(exec.agent?.session?.id)
    if (t?.refresh && (exec.name?.startsWith('vibe_') || knowledgeTools.includes(exec.name))) {
      try { await t.refresh } catch (error) { return { kind:'deny', reason:error.message } }
    }
    return next()
  })
  registerTesting(ctx, { tasks, resume, authorize, refreshDocument, commit, call, messagesOf, home })
  if (desktopSessions) registerDev(ctx, { tasks, resume, authorize, refreshDocument, call, commit, home, messagesOf })
  function initialPrompt(t) {
    const { testing, development, coding, design, num } = t
    if (t.trial) {
      const prompt = 'Vibe · '+t.system.code+' · 需求分析试用。请先调用 vibe_requirement 的 context，按返回的规则模拟需求访谈。仅在对话内演示，禁止查询业务、检索知识或提交。'
      return prompt
    }
    const stage = testing ? '系统测试' : coding ? '编码与自测' : development ? '开发设计' : design ? '方案' : '需求'
    const goal = t.direct ? '执行下方用户本次任务。' :
      t.planOnly ? '仅编写测试用例并回填，不能执行或提交。' :
      coding ? '按所选已提交开发设计直接开展编码与自测，自主调查、规划、修改代码并执行测试。Git 提交、推送及 Vibe 登记分别需要用户授权。' :
      testing ? '根据开发记录准备测试。自主选择测试环境并如实记录结果，按证据判断总体结论，获用户提交授权后登记。' :
      t.record || t.form ? '根据当前稿和用户目标按需调查或修订，目标不明时再询问。' :
      design || development ? '根据上游资料生成草稿，不自动提交。' : '询问用户的需求。'
    return 'Vibe · ' + label(t) + ' · ' + stage + '。使用 ' + boundTool(t) +
      ' 的 context 获取当前完整业务资料，保留所选上游版本和未提交稿。' + goal +
      (t.withoutGit ? '本次不调查源码。' : design || development ? '\n' + repositoryGuidance :
        testing && !t.planOnly ? '\n' + testRepositoryGuidance : '')
  }
  async function openBusiness(t, session, prompt, rpcId) {
    check(bridge && !tasks.has(session.id), '请从桌面工作台发起独立业务会话')
    const rollback = handoff.begin(session, rpcId)
    try {
      const target = await prepare(t, 'session-' + randomUUID())
      t.originalTask = prompt
      t.opening = target.prompt + '\n以下是原对话中用户本人的任务：\n' + prompt +
        '\n转交状态：本会话已接手。原话中的连接和转交步骤已完成，不再调用 vibe_connect。直接使用 ' + boundTool(t) +
        ' 处理实际业务。仅从绑定上下文、授权项目或用户获取依据，不读取其他会话日志、插件内部文件或登录资料。' +
        delegationNotice(session, rpcId)
      t.persist?.()
      await bridge.open({ ...target, cookie: t.cookie, origin: t.origin, uid: t.uid, sourceId: session.id,
        prompt: t.opening }, () => cancel(t))
      return '已打开独立 Vibe 业务会话。' + transferred
    } catch (error) {
      rollback()
      throw error
    }
  }
  // Only the personal desktop owns a unique authenticated browser bridge.
  if (desktopSessions)
    ctx.tools.register({
      name: 'vibe_connect',
      description:
        '普通对话的 Vibe 业务入口。需要转交的任务由接手会话统一处理，包括可选的子智能体协作。已知目标时可直接用对应 action 转交，code 填系统代码，num 填需求序号。connect 只列系统，不绑定会话。mine/designs/developments 查询本人记录，new/edit 新建或编辑需求，design 方案，develop 开发设计或编码，test 测试或复测。目标不明时先澄清。转交成功后由新会话独立执行，原对话只报告转交状态，不再调查或办理该任务。仅查看或仅登记时保留用户限定。',
      parameters: {
        type: 'object',
        required: ['action'],
        properties: {
          action: {
            type: 'string',
            enum: ['connect', 'mine', 'new', 'edit', 'design', 'designs', 'develop', 'developments', 'test'],
          },
          developmentStage: {type:'string',enum:['design','coding'],description:'develop 必填。编写或修订开发设计用 design；依据已有设计实施、编码、自测或登记实际提交用 coding。'},
          retest: {type:'boolean',description:'复测最近报告时设为 true。'},
          withoutGit: {type:'boolean',description:'用户只要业务资料、无需代码时设为 true，不加载本机仓库。'},
          before: { type: 'integer', minimum: 1, description: 'mine 每页最多5条，用户要求继续时传 nextBefore' },
          code: { type: 'string', description: '系统代码，如 EAM' },
          version: { type: 'integer', description: '仅用户明确指定依据需求 V 几时填写' },
          num: { type: 'integer', description: '需求序号，如 2' },
        },
      },
      output: { schema: str, render: (_, text) => [{ type: 'text', text }] },
      async execute({ action, code, num, version, before, developmentStage, withoutGit, retest = false }, exec) {
        const session = exec.agent?.session
        const message = session && messagesOf(session).at(-1)
        const rpcId = message?.source.rpcId
        const prompt = utterance(message)
        check(prompt, '需要本人消息才能连接 Vibe')
        const opening = ['new','edit','design','develop','test'].includes(action)
        if (opening) check(!handoff.blocked(session), '本轮任务已转交，请在新会话继续')
        const origin = currentOrigin()
        check(origin, '请先在 Vibe 工作台配置服务地址')
        check(desktopSessions.size === 1, '请先在 Vibe 工作台登录唯一账号')
        const cookie = desktopSessions.values().next().value
        const { user, systems } = await requestVibe(origin, cookie, '', 'me')
        const available = systems.filter((s) => s.enabled && (!code || s.code === code))
        if (action === 'connect' || available.length !== 1)
          return JSON.stringify({
            提示:'已登录。当前仅列出可见系统，未打开业务会话。需要办理业务时直接调用 vibe_connect，选用下列 action，原始任务自动转交。无需查找本机配置、登录凭据、其他会话或操作桌面。',
            入口:{需求:'new 或 edit',方案:'design',开发:'develop 并注明 developmentStage 为 design 或 coding',测试:'test'},
            编号:'例如 ABC-0012 对应 code=ABC、num=12。仅核对已提交方案可选 action=design、withoutGit=true，无需重新登录。',
            systems: systems.filter((s) => s.enabled).map(({ name, code, roles, knowledgeName }) => ({ name, code, roles, knowledgeName })),
          })
        const system = available[0]
        const t = { origin, cookie, uid: user.id, sid: system.id, base: 0, direct: true, withoutGit: withoutGit === true }
        if (opening && action !== 'new') check(Number.isSafeInteger(num) && num > 0, '请指定有效需求编号')
        if (action === 'test') {
          check(system.roles.includes('test'), '需要测试权限')
          check(typeof retest === 'boolean', '无效的复测选项')
          const { records } = await call(t, 'systems/' + t.sid + '/board/requirements/' + num)
          const dev = records.find(row => row.kind === 'dev')
          check(dev, '没有可用的开发记录')
          const last = retest && records.find(row => row.kind === 'test')
          if (retest) check(last, '没有可用的复测报告')
          Object.assign(t, { testing: true, num, record: dev.id, retest: last?.id, knowledgeRevision: system.knowledgeRevision })
          return openBusiness(t, session, prompt, rpcId)
        }
        if (action === 'developments') {
          check(system.roles.includes('dev'), '需要开发权限')
          const { records } = await call(t, 'systems/' + t.sid + '/development-session/mine')
          return JSON.stringify({
            系统: system.code,
            我的开发: records.map((r) => ({
              ...r,
              编号: system.code + '-' + String(r.num).padStart(4, '0'),
            })),
          })
        }
        if (['design', 'develop'].includes(action)) {
          if (!t.withoutGit) t.useRepositories = (system.repos ?? [system.repo].filter(Boolean)).map(r => r.bindingId)
        }
        if (action === 'develop') {
          check(['design','coding'].includes(developmentStage), '请通过 developmentStage 指定开发设计或编码自测')
          Object.assign(t, { development: true, num, coding: developmentStage === 'coding' })
          return openBusiness(t, session, prompt, rpcId)
        }
        if (action === 'designs') {
          const { records } = await call(t, 'systems/' + t.sid + '/design-session/mine')
          return JSON.stringify({ system: system.code, 我的方案: records })
        }
        if (action === 'design') {
          if (version !== undefined) check(Number.isSafeInteger(version) && version > 0, '无效的需求版本')
          Object.assign(t, {
            design: true,
            num,
            version,
          })
          return openBusiness(t, session, prompt, rpcId)
        }
        if (action === 'mine') {
          const query = new URLSearchParams({ mine: '1' })
          if (before !== undefined) query.set('before', before)
          const { items, nextBefore } = await call(t, 'systems/' + t.sid + '/board/requirement-context?' + query)
          return JSON.stringify({ system: system.code, 我提出的需求: items, nextBefore })
        }
        if (action === 'edit') {
          t.num = num
          const { records } = await call(t, 'systems/' + t.sid + '/board/requirements/' + num)
          t.record = records.find((row) => row.kind === 'req')?.id
        } else check(action === 'new', '无效的业务操作')
        return openBusiness(t, session, prompt, rpcId)
      },
    })
  for (const design of [false, true])
    ctx.tools.register({
      name: design ? 'vibe_design' : 'vibe_requirement',
      description: design
        ? '仅限已绑定的 Vibe 方案会话。普通对话用 vibe_connect 的 action=design 转交。context 加载需求、知识库、现有方案与仓库路径，使用 DSH 原生工具调查代码，draft 新建草稿，edit 用 edits 定位或 doc 整稿修订，restore 恢复最后有效稿，submit 按用户明确指令提交当前完整方案，可与修改同轮。'
        : '仅供 Vibe 需求专用会话使用。普通对话用 vibe_connect 的 action=new 或 edit 转交。context 读取系统和需求概览，lookup 查历史版本，draft 新建草稿，edit 用 edits 定位或 doc 整稿修订，restore 恢复最后有效稿，preview 按新依据重新预览已有正文，submit 按用户明确指令提交当前完整稿，可与修改同轮。',
      parameters: {
        type: 'object',
        required: ['action'],
        additionalProperties: false,
        properties: {
          ...mcpFields,
          part:partField,
          action: {
            type: 'string',
            enum: ['context', 'mcp', 'draft', 'edit', 'restore', 'submit', ...(design ? [] : ['lookup','preview'])],
          },
          citations: { type: 'array', items: { type: 'object', required: ['title'], properties: { title: str, document: str, location: str, usage: str } } },
          keyword: { type: 'string', maxLength: 64, description: 'lookup 标题关键词' },
          ...(design
            ? designFields
            : {
                num: { type: 'integer', minimum: 1, description: 'lookup 历史版本，传编号数字部分' },
                before: { type: 'integer', minimum: 1, description: 'lookup 下一页使用上次的 nextBefore' },
                title: { type: 'string', description: '新建或修改标题直接填写新标题，不用 changes' },
                background: str,
                goal: str,
                detail: str,
                cases: pairs('scene', 'expected'),
              }),
          doc: docField,
          edits: editsField,
          revision: {type:'integer',minimum:0,description:'使用 edits 时传 context 的当前 revision，以免旧位置误改新版'},
          changes: design ? designChanges : {
            type: 'array',
            description: '兼容旧请求。普通正文 from 全文唯一。验收表重复文字必须指定 row 和 column，此时只在目标单元格内唯一匹配 from。cases 仅用于追加。',
            items: {
              type: 'object', required: ['from', 'to'], additionalProperties: false,
              properties: {
                from: str, to: str,
                row: { type: 'integer', minimum: 1, description: '验收数据行号，从 1 开始，不含表头' },
                column: { type: 'string', enum: ['scene', 'expected'], description: '验收场景 scene 或预期结果 expected，和 row 同时提供' },
              },
            },
          },
        },
      },
      output: { schema: str, render: (_, text) => [{ type: 'text', text }] },
      async execute(args, exec) {
        const session = exec.agent?.session
        const t = tasks.get(session?.id) ?? await resume(exec.agent)
        if (t?.readOnly) return t.readOnly
        check(!t?.busy, '上一次业务操作尚未完成，请稍后重试')
        check(
          t && !t.development && !t.testing && !!t.design === design && t.cookie,
          '请从 Vibe 对应业务入口打开会话',
        )
        t.busy = true
        try {
          const messages = messagesOf(session)
          const last = messages.at(-1)
          const verify = args.action === 'submit' ? submissionGuard(session, messagesOf) : null
          if (args.action === 'submit' && !t.conflict && !t.editFailed && !t.draft && t.alreadyCurrent === messages.length) {
            await authorize(t)
            return '当前稿与正式版本相同，未生成重复版本。'
          }
          if (args.action === 'submit' && (t.editFailed || t.multipart)) {
            await authorize(t)
            return JSON.stringify({status:'incomplete',message:'本次修改未完成，未提交。继续修订，或由用户指定恢复上一稿。'})
          }
          if (t.conflict) throw Error(t.conflict)
          await authorize(t)
          if (t.saved && t.savedRpc === last?.source?.rpcId) return savedReceipt(t,call)
          if (design) {
            if (t.stageRun && t.saved) return savedReceipt(t,call)
            if (t.stageRun && t.pending) check(args.action==='submit','请重试原提交')
            await enterStage(ctx,exec,t,call,args.action==='context')
          }
          if (design && args.action === 'context')
            return designContext(t, args, exec, call, preview, label, home)
          const managed = t.skillRun?.managed
          if (managed && t.saved) return (await savedReceipt(t,call)) + '。如需修改请从最新需求另开编辑会话。'
          if (managed && t.pending) check(args.action==='submit','上次提交结果待核实，请重试原提交')
          if (args.action === 'context') return await context(t, exec.agent, args)
          check(!t.trial, '试用只允许读取 Skill，不能查询、写入或提交业务')
          if (!design && t.skillRun) {
            if (t.skillAgent?.deref() !== exec.agent) await context(t,exec.agent,{})
            if (managed) {
              if(!t.pending) await managedCall(t,'check')
            } else check(args.action !== 'submit', '需求技能试点暂不支持正式提交')
          }
          if (args.action==='mcp') return await queryMcp(t,args,call)
          if (args.action==='preview') check(managed && t.content,'请先生成或载入需求正文')
          if (!design && args.action === 'lookup') return JSON.stringify(await lookup(t, args))

          if (args.action !== 'submit') {
            check(!t.pending,
              '请先说明具体需求，或重试提交原稿')
            if (args.action === 'preview' && t.editFailed)
              return JSON.stringify({status:'incomplete',message:'修订未完成，可继续修改或按本人要求恢复上一稿。'})
            if (args.action === 'restore') {
              check(t.content && t.editFailed && utterance(last),'请根据本人要求恢复上一稿')
            }
            let content
            const retry = t.editFailed
            t.editFailed = true
            try {
              const assembled = assembleDraft(t,args,messages.length)
              if (assembled.pending) return JSON.stringify(assembled)
              args = assembled.args
              content = candidate(t,args,design)
            } catch (error) {
              const reason = error.message
              const repeated = reason === t.lastEditError
              t.lastEditError = reason
              return JSON.stringify({status:'needs_revision',reason,revision:t.editRevision ?? 0,
                locations: !repeated && t.content ? locations(t.content.doc) : undefined,
                next: repeated ? '当前方法仍无法定位，请直接使用完整 doc 或澄清目标。勿重复相同操作。' : fullInstruction})
            }
            const unchanged = isDeepStrictEqual(content,t.content)
            if (t.official && !t.previous && !args.citations && isDeepStrictEqual(content,t.official) && (!retry || args.action === 'restore')) {
              t.draft = null
              t.unsaved = false
              t.editFailed = false
              t.content = t.official
              if (!unchanged) t.editRevision = (t.editRevision ?? 0) + 1
              t.alreadyCurrent = messages.length
              return JSON.stringify({status:'unchanged',version:t.base,draft:false,message:'当前稿与正式版本相同。'})
            }
            if (args.action === 'edit' && unchanged && t.draft && !args.citations) {
              t.editFailed = !!retry
              return JSON.stringify({status:'unchanged',revision:t.editRevision ?? 0,draft:!!t.draft,incomplete:t.editFailed,
                message:retry?'前一次修改未完成，请继续修订或由用户选择恢复上一稿。':'正文无变化，保留当前状态。'})
            }
            const knowledge = t.system.knowledgeAllowed?.[design ? 'design' : 'req'] !== false && t.system.knowledgeRevision && args.citations?.length
              ? { revision: t.system.knowledgeRevision, citations: args.citations } : undefined
            check(
              (design || content.title.trim().length <= 180) &&
                Buffer.byteLength(JSON.stringify(content)) < 510 * 1024,
              '标题或正文过长，请缩短',
            )
            const display = [revisionSummary(t.content,content),preview(content)].filter(Boolean).join('\n')
            const prepared = {
              requestId: randomUUID(),
              ...(knowledge && { knowledge }),
              kind: design ? 'design' : 'req',
              num: t.num,
              base: t.base,
              content,
              ...(design
                ? {
                    parent: t.parent,
                    designSession: sessionEvidence(t),
                  }
                : {}),
            }
            if (managed) {
              t.unsaved=true
              const {revision}=await managedCall(t,'prepare',{request:prepared})
              check(Number.isSafeInteger(revision) && revision>0,'需求预览修订无效')
              prepared.managed={runId:t.skillRun.runId,sessionId:t.skillRun.sessionId,revision}
            }
            if (t.stageRun) prepared.stageProof=await prepareStage(t,call,prepared)
            t.content = content
            t.alreadyCurrent = undefined
            t.editRevision = (t.editRevision ?? 0) + 1
            t.lastEditError = undefined
            t.editFailed = false
            t.draft=prepared
            return '草稿 revision=' + t.editRevision + '，未提交，完整预览如下：\n' + display +
              (knowledge ? '\n知识参考\n' + knowledge.citations.map(c => [c.title,c.location,c.usage].filter(Boolean).join(' · ')).join('\n') : '')
          }
          if (!t.draft && t.saved) return savedReceipt(t,call)
          if (!t.draft && t.official && !t.form) return '当前为已保存版本 V'+t.base+'，没有新修改。'
          check(!t.multipart && t.draft, '请先准备完整草稿')
          verify()
          t.recovering = !!t.pending
          t.pending = true
          t.persist?.()
          const result = await commit(t)
          if (result.error) {
            if (result.submissionState === 'rejected' || (result.status >= 400 && result.status < 500 && result.submissionState !== 'unknown')) t.pending = false
            throw Error(result.error)
          }
          check([result.num,result.id,result.version].every(x=>Number.isSafeInteger(x) && x>0) &&
            (!t.num || t.num===result.num) && result.version === (t.base ?? 0)+1,'提交回执待核实，请保留原请求。')
          t.official = t.content
          t.unsaved = false
          t.form = undefined
          t.num = result.num
          t.record = result.id
          if (design) t.previous = undefined
          t.base = result.version
          t.pending = false
          t.draft = null
          t.savedRpc = last?.source?.rpcId
          t.saved = design
            ? '已提交 ' + label(t) + ' 方案 V' + result.version + '，依据需求 V' + t.reqVersion
            : '已提交 ' + label(t) + ' ' + result.title + ' V' + result.version
          if (result.detailPending) t.saved += pendingDetail
          return t.saved
        } catch(error) {
          if (args.action === 'submit' && (error.code === 'network' || error.message === 'fetch failed')) {
            throw Error((t.pending ? '此前提交结果待核实。' : '本次未发出正式提交。') + error.message)
          }
          return await refreshDocument(t,error)
        } finally {
          t.busy = false
          if (!t.cancelled && !['context','mcp','lookup'].includes(args.action)) t.persist?.()
        }
      },
    })
  async function handle(req, res, cookie) {
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.setHeader('cache-control', 'no-store')
    try {
      const origin = currentOrigin()
      check(origin && cookie && req.method === 'POST' && req.headers['x-vibe'] === '1', '请登录 Vibe')
      const managedEntry = req.url==='/vibe/api/requirement-managed'
      const takesForm = managedEntry || /^\/vibe\/api\/(requirement|design|development|testing)-session$/.test(req.url)
      req.setEncoding?.('utf8')
      let raw = ''
      for await (const chunk of req) {
        raw += chunk
        check(raw.length < (takesForm ? 512*1024 : 2048), '请求过长')
      }
      if (takesForm) check(Buffer.byteLength(raw)<512*1024,'表单内容过长')
      const input = JSON.parse(raw)
      if (req.url === '/vibe/api/requirement-session/cancel') {
        const task = tasks.get(input.id)
        if (task) {
          check(!task.direct && task.sid === input.sid &&
            task.cookie === cookie && task.origin === origin && task.uid === Number(req.headers['x-vibe-user']),
            '需求会话不匹配')
          await cancel(task)
        }
        res.end(JSON.stringify({ ok: true }))
        return
      }
      if (req.url === '/vibe/api/testing-session/report') {
        let task = tasks.get(input.id)
        if (!task && store?.has(input.id)) {
          const saved = store.read(input.id)
          const b = saved.binding
          check(b.testing && b.sid === input.sid && b.record === input.record && b.origin === origin &&
            b.uid === Number(req.headers['x-vibe-user']) && desktopSessions.values().next().value === cookie,
            '测试会话不匹配')
          task = await recover(input.id,saved)
        }
        check(!task?.readOnly && task?.testing && task.sid === input.sid && task.record === input.record &&
          task.cookie === cookie && task.origin === origin && task.uid === Number(req.headers['x-vibe-user']),
          '测试会话已结束，请重新打开')
        await authorize(task)
        if(task.stageRun) await stageCall(task,call,'check')
        check(!task.pending && !task.invalidTestingDraft, '请先完成测试稿并核对提交状态')
        res.end(JSON.stringify({ report: task.testingDraft ?? null, retest: task.retest ?? null }))
        return
      }
      const { sid, num, record, parent, withoutGit, coding } = input
      const trying = req.url === '/vibe/api/requirement-trial'
      check(trying ? input.trial && Object.keys(input).every(k => ['sid','trial'].includes(k)) : !('trial' in input),
        '请从 Skills 管理发起试用')
      const testing = req.url === '/vibe/api/testing-session'
      if (testing) {
        check(Number.isSafeInteger(num) && num > 0 && Number.isSafeInteger(record) && record > 0, '请选择开发记录')
      }
      const development = req.url === '/vibe/api/development-session'
      check(!development || desktopSessions, '请在桌面端打开')
      const design = req.url === '/vibe/api/design-session'
      if (design || development)
        check(
          Number.isSafeInteger(num) &&
            num > 0 &&
            Number.isSafeInteger(parent) &&
            parent > 0 &&
            (record === null || (Number.isSafeInteger(record) && record > 0)),
          '无效的方案编号或依据',
        )
      else
        check(
          num === undefined ||
            (Number.isSafeInteger(record) && record > 0 && Number.isSafeInteger(num) && num > 0),
          '无效的需求版本',
        )
      const t = {
        managedEntry,
        form: takesForm ? input.form : undefined,
        trial: trying ? input.trial : undefined,
        testing,
        retest: testing && input.retest ? input.retest : undefined,
        knowledgeRevision: testing ? input.knowledgeRevision : undefined,
        design,
        development,
        coding,
        parent,
        useRepositories: (design || development) && !withoutGit ? input.useRepositories : undefined,
        withoutGit: !coding && withoutGit === true,
        origin,
        cookie,
        uid: Number(req.headers['x-vibe-user']),
        sid,
        num: num || undefined,
        record,
        base: 0,
      }
      check(Number.isSafeInteger(sid) && sid > 0, '无效的需求')
      res.end(JSON.stringify(await prepare(t, 'session-' + randomUUID())))
    } catch (error) {
      res.writeHead(400).end(JSON.stringify({ error: error.message }))
    }
  }
  return Object.assign(handle, { revoke })
}
