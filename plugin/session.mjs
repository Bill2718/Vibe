import { loadTesting, registerTesting } from './testing-session.mjs'
import { commitTrace } from './design-session.mjs'
import { authorizeDev, loadDev, registerDev } from './development-session.mjs'
import {
  checkDesignProvider,
  authorizeDesign,
  loadDesign,
  designContext,
  designDraft,
  designFields,
} from './design-session.mjs'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { readFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { requestVibe } from './vibe-record.mjs'
import { template } from '../editor/templates.js'

const skill = readFileSync(new URL('./skills/vibe-requirement/session.md', import.meta.url), 'utf8')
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
const preview = (content) =>
  [
    content.title,
    ...content.doc.blocks.map((block) =>
      block.type === 'table'
        ? block.content.rows
            .map((row) =>
              row.cells
                .map((cell) =>
                  runs(cell)
                    .map((t) => t.text)
                    .join(''),
                )
                .join(' ｜ '),
            )
            .join('\n')
        : ['file', 'image'].includes(block.type)
          ? '附件（保留）'
          : runs(block)
              .map((t) => t.text)
              .join(''),
    ),
  ].join('\n')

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
  check(input.action === 'edit', '已有正文，请局部编辑')
  const copy = structuredClone(content)
  if (nonempty(title)) copy.title = title
  for (const { from, to } of changes) {
    check(nonempty(from) && nonempty(to), '替换内容不能为空')
    const hits = runs(copy.doc.blocks).filter((run) => run.text.includes(from))
    if (from === content.title && (!title || title === to) && !hits.length) {
      copy.title = to
      continue
    }
    check(
      hits.length === 1 && hits[0].text.split(from).length === 2,
      '原文未唯一匹配，请刷新上下文或在工作台编辑',
    )
    hits[0].text = hits[0].text.replace(from, () => to)
  }
  if (cases.length) {
    const additions = template('req', { cases })
    const blocks = copy.doc.blocks
    const tables = blocks.filter(
      (b) =>
        b.type === 'table' &&
        runs(b.content.rows[0])
          .map((t) => t.text)
          .join('') === '验收场景预期结果',
    )
    if (tables.length === 1) {
      check(
        tables[0].content.rows.every(
          (row) =>
            row.cells.length === 2 &&
            row.cells.every((cell) => (cell.props?.rowspan ?? 1) === 1 && (cell.props?.colspan ?? 1) === 1),
        ),
        '复杂表格请在工作台编辑',
      )
      tables[0].content.rows.push(...additions.at(-1).content.rows.slice(1))
    } else {
      check(!blocks.some((b) => b.type === 'table'), '验收表无法唯一定位，请在工作台编辑')
      blocks.push(...additions)
    }
  }
  check(JSON.stringify(copy) !== JSON.stringify(content), '正文无变化')
  return copy
}

function commit(task) {
  const { origin, cookie, uid, sid, draft: request } = task
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('./vibe-record.mjs', import.meta.url))], {
      env: { ELECTRON_RUN_AS_NODE: '1', NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS },
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 50000,
    })
    let result = ''
    child.stdout.setEncoding('utf8').on('data', (chunk) => (result += chunk))
    child.on('error', reject)
    child.stdin.on('error', reject)
    child.on('close', () => {
      try {
        resolve(JSON.parse(result))
      } catch {
        reject(Error('提交回执未知，请在原会话重试'))
      }
    })
    child.stdin.end(JSON.stringify({ origin, cookie, uid, sid, request }))
  })
}
const graphActions = Object.freeze({
  search_business: 'search',
  get_workflow: 'workflow',
  get_business_rules: 'rules',
  get_related_features: 'related',
})
const str = { type: 'string' }
const pairs = (a, b) => ({
  type: 'array',
  items: { type: 'object', required: [a, b], properties: { [a]: str, [b]: str } },
})
// Desktop v0.2 exposes a sequence reader. Web v0.1 exposes the event array.
function messagesOf(session) {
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

export function installSessions(ctx, endpoint, home, desktopSessions) {
  const currentOrigin = typeof endpoint === 'function' ? endpoint : () => endpoint
  const tasks = new Map()
  function prune() {
    const expiry = Date.now() - 12 * 3600_000
    for (const [id, t] of tasks) if (!t.busy && t.started < expiry) tasks.delete(id)
  }
  const testingRoot = join(home, 'testing')
  mkdirSync(testingRoot, { recursive: true, mode: 0o700 })
  const root = join(home, 'requirements')
  const devRoot = join(home, 'development')
  mkdirSync(devRoot, { recursive: true, mode: 0o700 })
  const designRoot = join(home, 'designs')
  mkdirSync(designRoot, { recursive: true, mode: 0o700 })
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const call = (t, path, body) => requestVibe(t.origin, t.cookie, t.uid, path, body)
  async function authorize(t) {
    if (desktopSessions)
      check(
        currentOrigin() === t.origin && [...desktopSessions.values()].includes(t.cookie),
        '登录已切换，请从 Vibe 重新进入',
      )
    const { user, systems } = await call(t, 'me')
    const system = systems.find((s) => s.id === t.sid)
    if (t.testing) {
      check(!t.started || t.started + 12 * 3600_000 > Date.now(), '测试会话已过期，请重新打开')
      check(user.id === t.uid && system?.enabled && system.roles.includes('test') && system.sourceAccess, '需要测试角色及源码授权')
      check((system.knowledgeRevision ?? null) === (t.knowledgeRevision ?? null), '制度库已变化，请重新开始测试')
      t.system = system
      return
    }
    if (t.development) {
      check(user.id === t.uid && system?.enabled && system.roles.includes('dev'), '当前账号无开发权限')
      if (t.proposal && !t.pending)
        check((t.review?.revision ?? null) === (system.knowledgeRevision ?? null), '知识库已变更，请重新进入开发设计会话')
      t.system = system
      return authorizeDev(t, call, home)
    }
    if (t.design) {
      if (t.knowledge && !t.pending)
        check(t.knowledge.revision === system?.knowledgeRevision, '知识库已变更，请重新进入方案会话')
      check(user.id === t.uid && system?.enabled && system.roles.includes('design'), '当前账号无方案设计权限')
      t.system = system
      return authorizeDesign(t, call, home)
    }
    check(user.id === t.uid && system?.enabled && system.roles.includes('req'), '当前账号无需求权限')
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
    if (t.knowledge && !t.pending)
      check(t.knowledge.revision === system.knowledgeRevision, '知识库已变更，请重新进入需求会话')
    t.system = system
  }
  async function bind(t, id) {
    check(!tasks.has(id), '会话已有绑定，请另开一个会话')
    await authorize(t)
    if (t.testing) await loadTesting(t, call)
    else if (t.development) await loadDev(t, call, preview)
    else if (t.design) await loadDesign(t, call, preview)
    else if (t.num) {
      const { content } = await call(t, 'systems/' + t.sid + '/board/records/' + t.record)
      t.content = {
        title: content.title,
        doc: { type: 'blocknote', version: 1, blocks: template('req', content) },
      }
    }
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
  const context = async (t) =>
    JSON.stringify({
      skill,
      code: t.system.code,
      system: t.system.name,
      businessScope:
        t.system.description?.match(/(?:^|[；;。\n])\s*业务范围[：:]\s*([^\n]+)/u)?.[1]?.trim() || null,
      viewer: t.viewer,
      requirements: await lookup(t),
      knowledgeRequired: !!t.system.knowledgeRevision,
      graphVersion: t.system.graphVersion ?? null,
      description: t.system.description,
      requirement: label(t),
      version: t.base,
      status: t.draft ? '未提交修改' : t.base ? '已提交正式版本 V' + t.base : '尚未新建',
      title: t.content?.title,
      content: t.content && preview(t.content),
    })
  ctx.tools.guard((exec) => {
    const session = exec.agent?.session
    const task = tasks.get(session?.id)
    if (task)
      return exec.name === (task.testing ? 'vibe_test' : task.development ? 'vibe_dev' : task.design ? 'vibe_design' : 'vibe_requirement')
        ? undefined
        : '当前会话仅允许绑定的 Vibe 工具'
    if ([root, designRoot, devRoot, testingRoot].includes(session?.header?.cwd) && exec.name !== 'vibe_connect')
      return '请先连接 Vibe'
  })
  if (desktopSessions) registerTesting(ctx, { tasks, authorize, call, messagesOf, utterance, verifyDelivery: async (t) => {
    const { prepareDelivery } = await import('./delivery.mjs')
    const { sha, branch, path } = await prepareDelivery({target: new URL(t.origin), session: t.cookie, user: t.uid,
      sid: t.sid, recordId: t.record, action: 'verify', home})
    return { sha, branch, path }
  } })
  if (desktopSessions) registerDev(ctx, { tasks, authorize, call, commit, home, messagesOf, utterance })
  // Only the personal desktop owns a unique authenticated browser bridge.
  if (desktopSessions)
    ctx.tools.register({
      name: 'vibe_connect',
      description:
        '在普通对话里连接 Vibe、查询我的需求或进入需求会话。用户明确提到 Vibe 方可调用。进入 new/edit 后用 vibe_requirement。做方案或编辑方案使用 design，按编号读取实际父需求和授权 Git；查询我提交的方案用 designs。开发设计或编码自测用 develop 绑定后调用 vibe_dev，查询我的开发记录用 developments。',
      parameters: {
        type: 'object',
        required: ['action'],
        properties: {
          action: {
            type: 'string',
            enum: ['connect', 'mine', 'new', 'edit', 'design', 'designs', 'develop', 'developments'],
          },
          before: { type: 'integer', minimum: 1, description: 'mine 每页最多5条，用户要求继续时传 nextBefore' },
          code: { type: 'string', description: '系统代码，如 EAM' },
          version: { type: 'integer', description: '仅用户明确指定依据需求 V 几时填写' },
          num: { type: 'integer', description: '需求序号，如 2' },
        },
      },
      output: { schema: str, render: (_, text) => [{ type: 'text', text }] },
      async execute({ action, code, num, version, before }, exec) {
        const session = exec.agent?.session
        const prompt = session && utterance(messagesOf(session).at(-1))
        check(prompt && /vibe/i.test(prompt), '请本人明确说明 Vibe 操作')
        const origin = currentOrigin()
        check(origin, '请先在 Vibe 工作台配置服务地址')
        check(desktopSessions.size === 1, '请先在 Vibe 工作台登录唯一账号')
        const cookie = desktopSessions.values().next().value
        const { user, systems } = await requestVibe(origin, cookie, '', 'me')
        const available = systems.filter((s) => s.enabled && (!code || s.code === code))
        if (action === 'connect' || available.length !== 1)
          return JSON.stringify({
            systems: systems.filter((s) => s.enabled).map(({ name, code, roles }) => ({ name, code, roles })),
          })
        const system = available[0]
        check(
          systems.length === 1 || prompt.includes(system.code) || prompt.includes(system.name),
          '请指定系统名称或代码',
        )
        const t = { origin, cookie, uid: user.id, sid: system.id, base: 0, direct: true }
        if (/开发|编码|自测/.test(prompt) && ['new', 'edit', 'design', 'mine'].includes(action))
          action = action === 'mine' ? 'developments' : 'develop'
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
        if (action === 'develop') {
          check(
            Number.isSafeInteger(num) &&
              num > 0 &&
              /开发|编码|自测/.test(prompt) &&
              prompt
                .toUpperCase()
                .match(/[A-Z0-9_-]+-\d+/g)
                ?.includes(system.code + '-' + String(num).padStart(4, '0')),
            '请明确指定 Vibe 开发和需求编号',
          )
          Object.assign(t, { development: true, num, coding: /编码|自测/.test(prompt) })
          await bind(t, session.id)
          return '已绑定 ' + label(t) + '，请调用 vibe_dev 的 context 获取实际需求、方案、代码和开发设计。'
        }
        if (/方案/.test(prompt) && action === 'mine') action = 'designs'
        if (/方案/.test(prompt) && ['new', 'edit'].includes(action)) action = 'design'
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
            withoutGit: /仅按需求|不查代码|不查 Git/i.test(prompt),
          })
          await bind(t, session.id)
          checkDesignProvider(t, exec)
          return designContext(t, { action: 'context' }, exec, call, preview, label)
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
        await bind(t, session.id)
        return await context(t)
      },
    })
  for (const design of [false, true])
    ctx.tools.register({
      name: design ? 'vibe_design' : 'vibe_requirement',
      description: design
        ? 'Vibe 方案设计。context 加载需求、知识库、现有方案与授权代码，knowledge 补查制度，investigate 检索代码，draft 新建五章，edit 局部编辑，submit 提交已展示方案。'
        : '仅供 Vibe 需求专用会话使用。context 读取系统和需求概览，lookup 查历史版本，search_business 搜索业务图谱，get_workflow 展开流程，get_business_rules 查看规则，get_related_features 查关联，knowledge 查制度库，draft 新建草稿，edit 局部修改，submit 提交已展示稿。',
      parameters: {
        type: 'object',
        required: ['action'],
        additionalProperties: false,
        properties: {
          action: {
            type: 'string',
            enum: ['context', 'draft', 'edit', 'submit', 'knowledge', ...(design ? ['investigate'] : ['lookup', ...Object.keys(graphActions)])],
          },
          decisions: { type: 'array', items: { type: 'object', required: ['ref','target','note'],
                  properties: { ref: str, target: { type: 'string', enum: [...(design ? ['业务设计','技术设计','界面说明','实施任务','测试建议'] : ['需求背景','需求目标','详细需求','验收标准']),'不适用','冲突已处理'] }, note: str } } },
                reason: str,
                keyword: { type: 'string', maxLength: 64, description: 'lookup 标题关键词或 knowledge 业务检索词' },
          ...(design
            ? designFields
            : {
                query: { type: 'string', maxLength: 128, description: '图谱搜索传业务关键词，其余图谱操作传上轮结果的业务节点 ID' },
                num: { type: 'integer', minimum: 1, description: 'lookup 历史版本，传编号数字部分' },
                before: { type: 'integer', minimum: 1, description: 'lookup 下一页使用上次的 nextBefore' },
                title: { type: 'string', description: '新建或修改标题直接填写新标题，不用 changes' },
                background: str,
                goal: str,
                detail: str,
                cases: pairs('scene', 'expected'),
              }),
          changes: pairs('from', 'to'),
        },
      },
      output: { schema: str, render: (_, text) => [{ type: 'text', text }] },
      async execute(args, exec) {
        const session = exec.agent?.session
        const t = tasks.get(session?.id)
        check(
          t && !t.development && !!t.design === design && t.cookie && !t.busy,
          '请从 Vibe 重新进入，或等待本次请求完成',
        )
        t.busy = true
        try {
          await authorize(t)
          const messages = messagesOf(session)
          const last = messages.at(-1)
          const submit = design
            ? /^(请)?提交(这版)?(方案|设计方案|到系统|到Vibe)?[。！!]?$/i.test(utterance(last))
            : /^(请)?提交(这版)?(需求|到系统|到Vibe)?[。！!]?$/i.test(utterance(last))
          if (design) checkDesignProvider(t, exec)
          if (design && ['context', 'investigate'].includes(args.action))
            return designContext(t, args, exec, call, preview, label)
          if (args.action === 'context') return await context(t)
          if (!design && args.action === 'lookup') return JSON.stringify(await lookup(t, args))
          if (!design && Object.hasOwn(graphActions, args.action)) {
            check(!t.pending && !submit, '当前无法查询业务图谱')
            const version = t.system.graphVersion
            check(version, '系统知识库尚未发布，请联系知识库管理员完成建库')
            check(nonempty(args.query) && args.query.length <= 128, '请输入业务关键词或节点编号')
            if (t.graph?.version !== version || t.graph.turn !== messages.length)
              t.graph = { version, turn: messages.length, tickets: [], searched: false, calls: 0, depth: new Map(), remaining: 16000 }
            const { graph } = t
            const action = graphActions[args.action]
            const query = args.query.trim()
            check(graph.calls < 8, '本轮已达到业务图谱查询上限，请说明尚未覆盖的情况')
            const depth = action === 'search' ? 0 : graph.depth.get(query)
            check(depth !== undefined, '请使用本轮图谱返回的节点编号')
            check(action !== 'related' || depth < 3, '关联调查已达到三跳上限，请说明尚未覆盖的范围')
            check(graph.remaining > 0, '本轮图谱上下文已满，请说明尚未覆盖的情况')
            graph.calls++
            const result = await call(t, 'systems/' + t.sid + '/graph/' + action, {
              query, version, num: t.num, base: t.base,
            })
            const hits = []
            for (const hit of result.hits) {
              const length = JSON.stringify(hit).length
              if (length > graph.remaining) break
              graph.remaining -= length
              const next = depth + (action === 'search' || hit.id === query ? 0 : 1)
              graph.depth.set(hit.id, Math.min(graph.depth.get(hit.id) ?? next, next))
              hits.push(hit)
            }
            graph.tickets.push(result.ticket)
            if (action === 'search') graph.searched = true
            const warnings = [...result.warnings]
            if (hits.length < result.hits.length) warnings.push('图谱上下文已满，已省略部分结果。')
            return JSON.stringify({ version: result.version, hits, warnings })
          }
          if (args.action === 'knowledge') {
            check(!t.pending && !submit && t.system.knowledgeRevision, '当前无法检索知识库')
            const requestId = randomUUID()
            const revision = t.system.knowledgeRevision
            const { ticket, hits, status, prior } = await requestVibe(t.origin, t.cookie, t.uid,
              'systems/' + t.sid + '/knowledge/search',
              { requestId, revision, num: t.num, base: t.base, ...(design && { stage: 'design', parent:t.parent }), query: args.keyword, model: true })
            t.knowledge = { requestId, revision, ticket, hits, status, prior, turn: messages.length }
            t.draft = null
            return JSON.stringify({ status, hits, prior })
          }
          if (design) check(t.loaded, '请先调用 context 读取方案依据')
          if (args.action !== 'submit') {
            check(
              !submit && !t.pending && (messages.length > 1 || t.direct || (design && !t.record)),
              '请先说明具体需求，或重试提交原稿',
            )
            if (!design) {
              check(t.system.graphVersion, '系统知识库尚未发布，请联系知识库管理员完成建库')
              check(t.graph?.version === t.system.graphVersion &&
                t.graph.turn === messages.length && t.graph.searched,
                '请先用 search_business 调查本轮需求及当前图谱版本')
            }
            const kb = t.system.knowledgeRevision ? t.knowledge : null
            let knowledge
            if (t.system.knowledgeRevision) {
              check(kb && (design || kb.turn === messages.length), '请先用 knowledge 和本轮业务关键词查阅知识库')
              const decisions = args.decisions ?? []
              check(Array.isArray(decisions) && decisions.length === kb.hits.length &&
                kb.hits.every(h => decisions.some(d => d.ref === h.ref && nonempty(d.note) && nonempty(d.target))) &&
                (decisions.length || nonempty(args.reason)), '请逐项说明引用位置和处理意见，未命中时说明原因')
              knowledge = { ticket: kb.ticket, decisions, ...(decisions.length ? {} : { reason: args.reason }) }
            }
            if (design && kb) {
              check(kb.parent === undefined || kb.parent === t.parent, '方案依据已变化，请重新检索')
              const checked = await call(t, 'systems/' + t.sid + '/knowledge/verify', {
                ticket: kb.ticket, requestId: kb.requestId, base:t.base, num:t.num, parent:t.parent,
              })
              check(checked.ok, '知识参考已变化，请重新检索')
            }
            const content = design ? designDraft(t, args, makeDraft) : makeDraft(t.content, args)
            check(
              (design || content.title.trim().length <= 180) &&
                Buffer.byteLength(JSON.stringify(content)) < 510 * 1024,
              '标题或正文过长，请缩短',
            )
            t.content = content
            t.draft = {
              requestId: kb?.requestId || randomUUID(),
              ...(knowledge && { knowledge }),
              ...(!design && { graph: { version: t.graph.version, tickets: [...t.graph.tickets] } }),
              kind: design ? 'design' : 'req',
              num: t.num,
              base: t.base,
              content,
              ...(design
                ? {
                    parent: t.parent,
                    designSession: {
                      scope: t.scope.scope,
                      sha: t.copy?.sha,
                      commits: commitTrace(t),
                      references: structuredClone(t.references),
                    },
                  }
                : {}),
            }
            t.draftTurn = messages.length
            return '未提交，完整预览如下：\n' + preview(content) +
              (knowledge ? '\n知识参考\n' + (knowledge.reason ? '未命中 · ' + knowledge.reason :
                knowledge.decisions.map(d => d.ref + ' ' + kb.hits.find(h => h.ref === d.ref).title +
                  ' · ' + d.target + ' · ' + d.note).join('\n')) : '')
          }
          check(submit, design ? '请由本人单独回复“提交方案”' : '请由本人单独回复“提交需求”')
          if (!t.draft && t.saved) return t.saved
          check(t.draft && messages.length > t.draftTurn, '请先生成并查看草稿')
          t.pending = true
          const result = await commit(t)
          if (result.error) {
            if (result.status < 500) t.pending = false
            throw Error(result.error)
          }
          t.num = result.num
          t.record = result.id
          if (design) t.previous = undefined
          t.base = result.version
          t.pending = false
          t.draft = null
          t.knowledge = null
          t.graph = null
          t.saved = design
            ? '已提交 ' + label(t) + ' 方案 V' + result.version + '，依据需求 V' + t.reqVersion
            : '已提交 ' + label(t) + ' ' + result.title + ' V' + result.version
          return t.saved
        } finally {
          t.busy = false
        }
      },
    })
  return async (req, res, cookie) => {
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.setHeader('cache-control', 'no-store')
    try {
      const origin = currentOrigin()
      check(origin && cookie && req.method === 'POST' && req.headers['x-vibe'] === '1', '请登录 Vibe')
      let raw = ''
      for await (const chunk of req) {
        raw += chunk
        check(raw.length < (req.url === '/vibe/api/testing-session' ? 24000 : 2048), '请求过长')
      }
      const input = JSON.parse(raw)
      if (req.url === '/vibe/api/testing-session/report') {
        const task = tasks.get(input.id)
        check(task?.testing && task.sid === input.sid && task.record === input.record &&
          task.cookie === cookie && task.origin === origin && task.uid === Number(req.headers['x-vibe-user']),
          '测试会话已结束，请重新打开')
        await authorize(task)
        res.end(JSON.stringify({ report: task.report ?? null, round: task.round ?? null }))
        return
      }
      const { sid, num, record, parent, withoutGit, coding } = input
      const testing = req.url === '/vibe/api/testing-session'
      if (testing) {
        check(Number.isSafeInteger(num) && num > 0 && Number.isSafeInteger(record) && record > 0, '请选择开发记录')
        check(!input.round || (typeof input.round.id === 'string' && Array.isArray(input.round.hits) &&
          input.round.hits.length <= 10 && input.round.hits.every(hit => hit && ['ref','title','excerpt'].every(
            key => typeof hit[key] === 'string' && hit[key].length <= 2000))), '无效的测试知识参考')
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
        testing,
        round: testing ? input.round : undefined,
        knowledgeRevision: testing ? input.knowledgeRevision : undefined,
        design,
        development,
        coding,
        parent,
        prepareCopy: !!desktopSessions && (design || development) && input.prepareCopy === true,
        withoutGit: withoutGit === true,
        origin,
        cookie,
        uid: Number(req.headers['x-vibe-user']),
        sid,
        num: num || undefined,
        record,
        base: 0,
      }
      check(Number.isSafeInteger(sid) && sid > 0, '无效的需求')
      const sessionId = 'session-' + randomUUID()
      await bind(t, sessionId)
      const prompt = testing
        ? '请用 vibe_test 的 context 加载所选开发记录的测试依据，先核对交付再整理用例。'
        : development
        ? 'Vibe ' +
          t.number +
          ' 需求 V' +
          t.reqRow.version +
          ' · 方案 V' +
          t.designRow.version +
          '。只用 vibe_dev 工具，先 context，' +
          (coding && t.ready
            ? '这是编码与自测会话。仅展示 context 返回的已提交开发设计 V' + t.base + ' 和本轮知识依据，禁止调用 design 或 save，等待本人单独回复“确认开发设计，开始编码和自测”。'
            : t.record
              ? '询问我需要怎样修订开发设计。'
              : '立即调用 design 做开发设计和独立评审，展示完整结果和全部知识参考处理意见（含 K 编号、来源、位置），通过评审后提示我回复“提交开发设计”。')
        : design
          ? 'Vibe · ' +
            label(t) +
            ' · ' +
            (t.base ? '编辑方案 V' + t.base : '新建方案') +
            ' · 依据需求 V' +
            t.reqVersion +
            '。调用 vibe_design 的 context 自动加载所选需求、方案技能和授权代码，按技能开始。' +
            (t.base ? '先询问修改点。' : '请直接生成五章草稿。')
          : 'Vibe · ' +
            t.system.code +
            ' · ' +
            (num ? label(t) + ' 编辑需求 V' + t.base : '新建需求') +
            '。请调用 vibe_requirement 的 context 加载需求技能与任务，按技能开始，不要输出工具细节。'
      res.end(
        JSON.stringify({ root: testing ? testingRoot : development ? devRoot : design ? designRoot : root, id: sessionId, prompt }),
      )
    } catch (error) {
      res.writeHead(400).end(JSON.stringify({ error: error.message }))
    }
  }
}
