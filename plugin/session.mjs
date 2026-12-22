import { isDeepStrictEqual } from 'node:util'
import { editsField, editBlocks, locations, replaceText } from './document-edit.mjs'
import { assembleDraft, partField, docField, fullDraft, fullInstruction, previewDocument as preview, revisionSummary } from './full-document.mjs'
import { createHandoffGuard, skillPrompt } from './session-policy.mjs'
import { requireIntent } from './submission-intent.mjs'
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
import { resolveRequirement, readRequirement, stageMode, bindStage, enterStage, stageCall, prepareStage } from './skill-runtime.mjs'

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
// Desktop v0.2 exposes a sequence reader. Web v0.1 exposes the event array.
function rawMessages(session) {
  const messages = []
  for (let i = (session.events?.length ?? session.seq) - 1; i >= 0; i--) {
    const event = session.events ? session.events[i] : session.eventAt(i)
    if (event?.type === 'user/message' && event.data.source.kind === 'user') messages.unshift(event.data)
  }
  return messages
}
const utterance = (message) =>
  message?.source.rpcId && message.content.every((b) => b.type === 'text')
    ? message.content
        .map((b) => b.text)
        .join('')
        .trim()
    : ''

export function installSessions(ctx, endpoint, home, desktopSessions, bridge) {
  const currentOrigin = typeof endpoint === 'function' ? endpoint : () => endpoint
  const handoff = createHandoffGuard()
  // The host posts the launch prompt as a user event. Only the original
  // user-supplied task, never template or record text, can authorize a write.
  function messagesOf(session) {
    const messages = rawMessages(session)
    const task = tasks.get(session.id)
    if (task?.opening && messages.length && utterance(messages[0]) === task.opening.trim())
      messages[0] = {...messages[0], content:[{type:'text',text:task.originalTask ?? ''}]}
    return messages
  }
  const tasks = new Map()
  const closed = new Set()
  function release(t) {
    t.cancelled = true
    disposeSkills(t)
    tasks.delete(t.sessionId)
    closed.add(t.sessionId)
  }
  function revoke(cookie) {
    for (const t of tasks.values()) if (!cookie || t.cookie === cookie) release(t)
  }
  ctx.effect?.(() => () => revoke())
  async function cancel(t) {
    if (t.cancelled) return
    release(t)
    if (t.stageRun) await stageCall(t, call, 'stop')
    if (t.skillRun?.managed) await managedCall(t, 'stop')
    if (t.trial && t.skillRun) await call(t, 'systems/'+t.sid+'/skill-runs/'+t.skillRun.runId+'/stop', {})
  }
  function prune() {
    const expiry = Date.now() - 12 * 3600_000
    for (const t of tasks.values()) if (!t.busy && t.started < expiry) release(t)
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
  const call = (t, path, body) => requestVibe(t.origin, t.cookie, t.uid, path, body)
  const managedCall = (t,action,extra={}) => call(t,'systems/'+t.sid+'/requirement-runs/'+t.skillRun.runId+'/'+action,
    {sessionId:t.skillRun.sessionId,...extra})
  async function authorize(t) {
    check(!t.cancelled, '会话已结束')
    if (t.conflict) throw Error(t.conflict)
    if (desktopSessions)
      check(
        currentOrigin() === t.origin && [...desktopSessions.values()].includes(t.cookie),
        '登录已切换，请从 Vibe 重新进入',
      )
    const { user, systems, analysisEnabled } = await call(t, 'me')
    check(!t.cancelled, '会话已结束')
    const system = systems.find((s) => s.id === t.sid)
    const role = t.testing ? 'test' : t.development ? 'dev' : t.design ? 'design' : 'req'
    if (t.started && (user.id !== t.uid || !system?.enabled || !system.roles.includes(role))) {
      release(t)
      throw Error('当前账号的业务授权已变化，请重新打开')
    }
    if (t.started && (t.testing || t.development || t.design)) {
      const mode = stageMode(t,system)
      check(!t.cancelled && t.started + 12 * 3600_000 > Date.now(), '会话已过期，请重新打开')
      check(mode.enabled === !!t.stageRun && mode.split === t.split, '阶段接入方式已变化，请重新打开')
    }
    if (t.started) check((system?.knowledgeRevision ?? null) === (t.system?.knowledgeRevision ?? null), '知识库配置已变化，请重新打开会话')
    if (t.testing) {
      check(!t.started || t.started + 12 * 3600_000 > Date.now(), '测试会话已过期，请重新打开')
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
      check(t.started + 12 * 3600_000 > Date.now() && !t.cancelled, '需求会话已过期，请重新打开')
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
      t.opening = [initialPrompt(t), !t.trial && skillPrompt(knowledgeStage(t))].filter(Boolean).join('\n')
      return { id, root: t.sessionRoot, prompt: t.opening }
    } catch (error) {
      await cancel(t).catch(() => {})
      throw error
    }
  }
  async function bind(t, id) {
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
      await prepareSkills(t, knowledgeStage(t), home, call)
    }
    if (!t.design && !t.development && !t.testing)
      t.skillRun = await resolveRequirement(t, id, call)
    else await bindStage(t,id,call)
    check(!tasks.has(id), '会话已绑定')
    prune()
    t.started = Date.now()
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
      t.skillRun ? await readRequirement(ctx, agent, t, call) : { skill: legacySkill() }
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
  const boundTool = task => task.testing ? 'vibe_test' : task.development ? 'vibe_dev' : task.design ? 'vibe_design' : 'vibe_requirement'
  const knowledgeStage = t => t.testing || t.design || t.development ? stageMode(t, t.system).key : 'req'
  const guardKnowledge = installKnowledgeAccess(ctx, tasks, knowledgeStage, authorize)
  // Keep the isolated administrator trial separate from business sessions.
  const maskedTrials = new WeakSet()
  const syncTools = ({ agent }) => {
    const task = tasks.get(agent.session?.id)
    if (task && !task.trial) {
      const restored = task.boundAgent && task.boundAgent.deref() !== agent
      task.boundAgent = new WeakRef(agent)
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
  ctx.on?.('agent/created', syncTools)
  ctx.on?.('agent/inbox/claimed', syncTools)
  ctx.tools.guard((exec) => {
    const session = exec.agent?.session
    const task = tasks.get(session?.id)
    const trial = task?.trial || session?.header?.cwd === trialRoot
    const knowledge = knowledgeTools.includes(exec.name)
    if (handoff.blocked(session)) return '任务已转交，请在新会话继续。'
    if (!trial && !knowledge && !exec.name?.startsWith('vibe_')) return
    if (closed.has(session?.id)) return 'Vibe 会话已结束，请重新进入'
    if (task?.boundAgent && task.boundAgent.deref() !== exec.agent) return '当前会话已恢复，请使用最新会话'
    if (task && session.header?.cwd && session.header.cwd !== task.sessionRoot) return 'Vibe 工作区已变化，请重新进入'
    if (trial) return task?.trial && exec.name === boundTool(task) ? undefined : '试用仅允许模拟需求访谈'
    if (task && knowledge) return guardKnowledge(task, exec)
    if (task && exec.name !== boundTool(task)) return '请使用当前阶段绑定的 Vibe 工具'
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
  registerTesting(ctx, { tasks, authorize, refreshDocument, commit, call, messagesOf, utterance, home })
  if (desktopSessions) registerDev(ctx, { tasks, authorize, refreshDocument, call, commit, home, messagesOf, utterance })
  function initialPrompt(t) {
    const { testing, development, coding, design, num } = t
    if (t.trial) {
      const prompt = 'Vibe · '+t.system.code+' · 需求分析试用。请先调用 vibe_requirement 的 context，按返回的规则模拟需求访谈。仅在对话内演示，禁止查询业务、检索知识或提交。'
      return prompt
    }
    const stage = testing ? '系统测试' : coding ? '编码与自测' : development ? '开发设计' : design ? '方案' : '需求'
    const goal = t.direct ? '执行下方用户本次任务。' :
      t.planOnly ? '仅编写测试用例并回填，不能执行或提交。' :
      coding ? '本轮仅调用一次 vibe_dev context，简述所选开发设计后立即结束，等待本人说明任务。不要查找仓库、读取其他文件、执行命令或开始开发。' :
      testing ? '根据开发记录准备测试。自主选择测试环境并如实记录结果，正式提交需用户明确指定结论。' :
      t.record || t.form ? '仅打开编辑器。简述当前版本，等待用户说明修改目标，不提前调查或成稿。' :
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
      t.opening = target.prompt + '\n用户本次任务：' + prompt
      await bridge.open({ ...target, cookie: t.cookie, origin: t.origin, uid: t.uid, sourceId: session.id,
        prompt: t.opening }, () => cancel(t))
      return '已打开独立 Vibe 业务会话，任务已交由新会话执行。仅告知用户已转交，立即结束本轮。禁止继续调用工具、轮询任务或读取其他会话日志。'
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
        '在普通对话里连接 Vibe、查询我的需求或进入需求会话。用户明确提到 Vibe 或明确指定需求编号并要求开发成果登记时可调用。新建或修改需求使用 new/edit。做方案或编辑方案使用 design，按编号读取实际父需求，按需使用授权仓库，尊重仅按需求的指令；查询我提交的方案用 designs。开发设计、编码自测或开发成果登记用 develop，测试用 test，创建类操作均打开独立业务会话，查询我的开发记录用 developments。成功转交后立即结束原对话本轮，不再调用工具。',
      parameters: {
        type: 'object',
        required: ['action'],
        properties: {
          action: {
            type: 'string',
            enum: ['connect', 'mine', 'new', 'edit', 'design', 'designs', 'develop', 'developments', 'test'],
          },
          developmentStage: {type:'string',enum:['design','coding'],description:'develop 时选择。编写或修订开发设计用 design；依据已有设计实施、编码、自测或登记实际提交用 coding。'},
          withoutGit: {type:'boolean',description:'用户只要业务资料、无需代码时设为 true，不加载本机仓库。'},
          before: { type: 'integer', minimum: 1, description: 'mine 每页最多5条，用户要求继续时传 nextBefore' },
          code: { type: 'string', description: '系统代码，如 EAM' },
          version: { type: 'integer', description: '仅用户明确指定依据需求 V 几时填写' },
          num: { type: 'integer', description: '需求序号，如 2' },
        },
      },
      output: { schema: str, render: (_, text) => [{ type: 'text', text }] },
      async execute({ action, code, num, version, before, developmentStage, withoutGit }, exec) {
        const session = exec.agent?.session
        const message = session && messagesOf(session).at(-1)
        const rpcId = message?.source.rpcId
        const prompt = utterance(message)
        const registration = action === 'develop' && /登记/.test(prompt) && /[A-Z0-9_-]+-\d{4,}/i.test(prompt)
        check(prompt && (/vibe/i.test(prompt) || registration), '请本人明确说明 Vibe 操作')
        const origin = currentOrigin()
        check(origin, '请先在 Vibe 工作台配置服务地址')
        check(desktopSessions.size === 1, '请先在 Vibe 工作台登录唯一账号')
        const cookie = desktopSessions.values().next().value
        const { user, systems } = await requestVibe(origin, cookie, '', 'me')
        const available = systems.filter((s) => s.enabled && (!code || s.code === code))
        if (action === 'connect' || available.length !== 1)
          return JSON.stringify({
            systems: systems.filter((s) => s.enabled).map(({ name, code, roles, knowledgeName }) => ({ name, code, roles, knowledgeName })),
          })
        const system = available[0]
        check(
          systems.length === 1 || prompt.includes(system.code) || prompt.includes(system.name),
          '请指定系统名称或代码',
        )
        const t = { origin, cookie, uid: user.id, sid: system.id, base: 0, direct: true }
        t.withoutGit = withoutGit === true || /仅按需求|不查(?:代码|源码|仓库| Git)|不使用(?:代码|源码|仓库)|仅整理记录/i.test(prompt)
        if (action === 'test') {
          const number = system.code + '-' + String(num).padStart(4, '0')
          check(system.roles.includes('test') && Number.isSafeInteger(num) && num > 0 && /测试|复测/.test(prompt) &&
            prompt.toUpperCase().match(/[A-Z0-9_-]+-\d+/g)?.includes(number), '请明确指定 Vibe 测试及需求编号')
          const { records } = await call(t, 'systems/' + t.sid + '/board/requirements/' + num)
          const dev = records.find(row => row.kind === 'dev')
          check(dev, '没有可用的开发记录')
          const last = /复测/.test(prompt) && records.find(row => row.kind === 'test')
          if (/复测/.test(prompt)) check(last, '没有可用的复测报告')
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
          check(
            Number.isSafeInteger(num) &&
              num > 0 &&
              /开发|详细设计|编码|自测|登记/.test(prompt) &&
              prompt
                .toUpperCase()
                .match(/[A-Z0-9_-]+-\d+/g)
                ?.includes(system.code + '-' + String(num).padStart(4, '0')),
            '请明确指定 Vibe 开发和需求编号',
          )
          Object.assign(t, { development: true, num, coding: developmentStage ? developmentStage === 'coding' : /编码|自测|登记|开发成果/.test(prompt) })
          return openBusiness(t, session, prompt, rpcId)
        }
        if (action === 'designs') {
          const { records } = await call(t, 'systems/' + t.sid + '/design-session/mine')
          return JSON.stringify({ system: system.code, 我的方案: records })
        }
        if (action === 'design') {
          check(
            Number.isSafeInteger(num) &&
              num > 0 &&
              /方案/.test(prompt) &&
              prompt
                .toUpperCase()
                .match(/[A-Z0-9_-]+-\d+/g)
                ?.includes(system.code + '-' + String(num).padStart(4, '0')),
            '请指定 Vibe 方案的需求编号',
          )
          const selected = [...prompt.matchAll(/需求\s*V\s*(\d+)/gi)]
          if (selected.length === 1 && /(?:按|依据|采用|基于)\s*需求\s*V/i.test(prompt))
            version ??= Number(selected[0][1])
          if (version !== undefined)
            check(
              version > 0 && new RegExp('需求\\s*V\\s*' + version + '(?![0-9])', 'i').test(prompt),
              '请明确指定需求版本',
            )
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
          check(
            Number.isSafeInteger(num) &&
              num > 0 &&
              /编辑|修改|修订/.test(prompt) &&
              prompt
                .toUpperCase()
                .match(/[A-Z0-9_-]+-\d+/g)
                ?.includes(system.code + '-' + String(num).padStart(4, '0')),
            '请明确说“Vibe 编辑需求 系统代码-编号”',
          )
          t.num = num
          const { records } = await call(t, 'systems/' + t.sid + '/board/requirements/' + num)
          t.record = records.find((row) => row.kind === 'req')?.id
        } else check(action === 'new' && /新建|新增|提一个需求/.test(prompt), '请明确说“Vibe 新建需求”')
        return openBusiness(t, session, prompt, rpcId)
      },
    })
  for (const design of [false, true])
    ctx.tools.register({
      name: design ? 'vibe_design' : 'vibe_requirement',
      description: design
        ? 'Vibe 方案设计。context 加载需求、知识库、现有方案与仓库路径，使用 DSH 原生工具调查代码，draft 新建草稿，edit 用 edits 定位或 doc 整稿修订，restore 恢复最后有效稿，submit 按用户明确指令提交当前完整方案，可与修改同轮。'
        : '仅供 Vibe 需求专用会话使用。context 读取系统和需求概览，lookup 查历史版本，draft 新建草稿，edit 用 edits 定位或 doc 整稿修订，restore 恢复最后有效稿，preview 按新依据重新预览已有正文，submit 按用户明确指令提交当前完整稿，可与修改同轮。',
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
        const t = tasks.get(session?.id)
        check(
          t && !t.development && !t.testing && !!t.design === design && t.cookie && !t.busy,
          '请从 Vibe 重新进入，或等待本次请求完成',
        )
        t.busy = true
        try {
          const messages = messagesOf(session)
          const last = messages.at(-1)
          const user = utterance(last)
          if (args.action === 'submit' && !t.conflict && !t.editFailed && !t.draft && t.alreadyCurrent === messages.length) {
            await authorize(t)
            return '当前稿与正式版本相同，未生成重复版本。'
          }
          if (args.action === 'submit' && (t.editFailed || t.multipart)) {
            await authorize(t)
            return JSON.stringify({status:'incomplete',message:'本次修改未完成，未提交。继续修订，或由用户指定恢复上一稿。'})
          }
          if (args.action === 'submit') requireIntent(user,design ? 'design' : 'req',!t.editFailed && t.draftTurn === messages.length,t)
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
            check(messages.length > 1 || t.direct || (design && !t.record && !t.form),
              '尚未收到用户修改要求，请询问用户并结束本轮。收到回复前无需再次调用工具。')
            check(!t.pending,
              '请先说明具体需求，或重试提交原稿')
            if (args.action === 'preview' && t.editFailed)
              return JSON.stringify({status:'incomplete',message:'修订未完成，可继续修改或按本人要求恢复上一稿。'})
            if (args.action === 'restore') {
              check(t.content && t.editFailed && /恢复|上一稿|上一个版本|回到|还原/.test(user || ''),'请明确选择恢复上一稿')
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
            t.draftTurn = messages.length
            return '草稿 revision=' + t.editRevision + '，未提交，完整预览如下：\n' + display +
              (knowledge ? '\n知识参考\n' + knowledge.citations.map(c => [c.title,c.location,c.usage].filter(Boolean).join(' · ')).join('\n') : '')
          }
          if (!t.draft && t.saved) return savedReceipt(t,call)
          if (!t.draft && t.official && !t.form) return '当前为已保存版本 V'+t.base+'，没有新修改。'
          check(!t.multipart && t.draft, '请先准备完整草稿')
          t.recovering = !!t.pending
          t.pending = true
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
        const task = tasks.get(input.id)
        check(task?.testing && task.sid === input.sid && task.record === input.record &&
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
