import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { template } from '../editor/templates.js'
import { inspectSnapshot } from '../server/snapshot.mjs'
import { localCopy, checkDesignProvider } from './design-session.mjs'
import { runDevelopment } from './development.mjs'
import { check, allowed, workspace, edit, test, seal } from './dev-workspace.mjs'
const skill = readFileSync(new URL('./skills/vibe-development/SKILL.md', import.meta.url), 'utf8')
const path = (t) => 'systems/' + t.sid + '/'
const unique = (values) => [...new Set(values)]
export async function authorizeDev(t, call, home) {
  const { records } = await call(t, path(t) + 'board/requirements/' + t.num)
  const latest = (k) => records.find((r) => r.kind === k)
  const td = latest('devDesign')
  if (t.plan && !t.local && !t.pending)
    check((latest('dev')?.version ?? 0) === t.devBase, '已有新的开发记录，请核对后再继续')
  if (t.record === undefined) t.record = td?.id ?? null
  if (!t.pending) check(t.record === (td?.id ?? null), '开发设计已更新，请重新进入')
  t.parent ??= td?.parent ?? latest('design')?.id
  const design = records.find((r) => r.kind === 'design' && r.id === t.parent)
  const req = records.find((r) => r.kind === 'req' && r.id === design?.parent)
  check(design && req, '请先提交对应方案')
  const scope = await call(t, path(t) + 'development-session')
  check(
    scope.directories.length && scope.bindingId === t.system.repo?.bindingId,
    '请管理员在 Git 设置授权代码开发目录',
  )
  check(!t.scope || scope.scope === t.scope.scope, '开发授权已变化')
  const copy = await localCopy(t, home)
  check(copy && (!t.copy || copy.sha === t.copy.sha), '请先下载个人副本，基线变化后需重新进入')
  if (!t.scope) {
    Object.assign(t, {
      scope,
      copy,
      oldParent: td?.parent,
      designRow: design,
      reqRow: req,
      number: t.system.code + '-' + String(t.num).padStart(4, '0'),
      base: td?.version ?? 0,
      devBase: latest('dev')?.version ?? 0,
      latestReq: latest('req').version,
      latestDesign: latest('design').version,
    })
  }
}
export async function loadDev(t, call, preview) {
  async function load(id, kind) {
    const { content } = await call(t, path(t) + 'board/records/' + id)
    return { content, text: preview({ title: content.title, doc: { blocks: template(kind, content) } }) }
  }
  const req = await load(t.reqRow.id, 'req')
  const design = await load(t.parent, 'design')
  const td = t.record && (await load(t.record, 'devDesign'))
  t.title = req.content.title
  t.trace = { scope: t.scope.scope, sha: t.copy.sha }
  t.document = td?.text
  t.ready = !!(
    td &&
    td.content.developmentSession?.sha === t.trace.sha &&
    td.content.developmentSession.scope === t.trace.scope &&
    t.oldParent === t.parent
  )
  t.info = {
    编号: t.number,
    系统: t.system.name,
    需求版本: t.reqRow.version,
    最新需求: t.latestReq,
    需求: req.text,
    方案版本: t.designRow.version,
    最新方案: t.latestDesign,
    方案: design.text,
    分支: t.copy.branch,
    提交: t.copy.sha,
    授权目录: t.scope.directories,
  }
}
// Preserve the reviewed text. Only convert structurally unambiguous Markdown blocks.
export function developmentDocument(text) {
  const lines = text.split('\n'),
    blocks = []
  const inline = (text) => (text ? [{ type: 'text', text, styles: {} }] : [])
  const cells = (line) =>
    line
      .trim()
      .slice(1, -1)
      .split('|')
      .map((x) => x.trim())
  const row = (line) => /^\s*\|.*\|\s*$/.test(line)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line.trim()) continue
    if (/^\x60{3}[\w+-]*$/.test(line)) {
      const end = lines.indexOf('\x60\x60\x60', i + 1)
      if (end > i) {
        blocks.push({
          type: 'codeBlock',
          props: { language: line.slice(3) || 'text' },
          content: inline(lines.slice(i + 1, end).join('\n')),
        })
        i = end
        continue
      }
    }
    if (row(line) && row(lines[i + 1]) && cells(lines[i + 1]).every((x) => /^:?-{2,}:?$/.test(x))) {
      let end = i + 2
      while (row(lines[end])) end++
      const rows = [cells(line), ...lines.slice(i + 2, end).map(cells)]
      if (
        rows.length >= 2 &&
        rows.length <= 500 &&
        rows[0].length <= 40 &&
        rows.every((r) => r.length === rows[0].length)
      ) {
        blocks.push({
          type: 'table',
          content: {
            type: 'tableContent',
            headerRows: 1,
            rows: rows.map((r) => ({
              cells: r.map((v) => ({ type: 'tableCell', props: {}, content: inline(v) })),
            })),
          },
        })
        i = end - 1
        continue
      }
    }
    const heading = /^#{1,6} /.test(line)
    blocks.push({
      type: heading ? 'heading' : 'paragraph',
      ...(heading ? { props: { level: 2 } } : {}),
      content: inline(line.replace(/^#{1,6} /, '')),
    })
  }
  return { doc: { type: 'blocknote', version: 1, blocks } }
}
export function registerDev(ctx, { tasks, authorize, commit, home, messagesOf, utterance }) {
  const str = { type: 'string' }
  ctx.tools.register({
    name: 'vibe_dev',
    timeoutMs: 600000,
    description:
      'Vibe 开发专用会话。context 读取，可附 path 查找授权代码，design 生成与独立评审，save 提交开发设计，plan 确认后计划，read 读取，edit 原文替换或新建，test 运行自测与独立审查，submit 本地提交并登记。仅使用本工具。',
    parameters: {
      type: 'object',
      required: ['action'],
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['context', 'design', 'save', 'plan', 'read', 'edit', 'test', 'submit'],
        },
        files: {
          type: 'array',
          items: str,
          description: 'plan 必填，设计中所有拟修改及新增文件的相对路径，含测试',
        },
        path: str,
        from: str,
        to: str,
      },
    },
    output: { schema: str, render: (_, text) => [{ type: 'text', text }] },
    async execute(args, exec) {
      const session = exec.agent.session,
        t = tasks.get(session.id)
      check(t?.development && !t.busy, '请先进入 Vibe 开发会话或等待当前任务')
      t.busy = true
      try {
        const messages = messagesOf(session),
          user = utterance(messages.at(-1)),
          n = messages.length
        const { action } = args
        await authorize(t)
        checkDesignProvider(t, exec)
        const signal = AbortSignal.any([exec.signal, AbortSignal.timeout(570000)])
        const model = (args) => runDevelopment(ctx.llm, args, signal)
        if (!t.source) {
          const terms = unique([
            t.title.slice(0, 20),
            ...(t.info.方案.match(/[a-zA-Z_][a-zA-Z_0-9]{3,}/g) ?? []),
          ]).slice(0, 16)
          const source = await inspectSnapshot(t.copy.path, t.copy, { terms }, t.scope.directories, signal)
          // Paths named by the selected scheme may not contain its Chinese search terms.
          for (const path of source.files
            .filter((f) => t.info.方案.includes(f) && !source.evidence.some((e) => e.path === f))
            .slice(0, 3)) {
            const extra = await inspectSnapshot(
              t.copy.path,
              t.copy,
              { path, from: 1 },
              t.scope.directories,
              signal,
            )
            if (JSON.stringify([...source.evidence, ...extra.evidence]).length <= 48000)
              source.evidence.push(...extra.evidence)
          }
          t.source = source
          await authorize(t)
        }
        const basis = () => JSON.stringify({ ...t.info, 代码: t.source.evidence })
        if (action === 'context' && args.path) {
          check(allowed(t, args.path), '超出开发目录')
          const detail = await inspectSnapshot(
            t.copy.path,
            t.copy,
            { path: args.path, from: 1 },
            t.scope.directories,
            signal,
          )
          await authorize(t)
          if (
            detail.evidence.length &&
            !t.source.evidence.some((e) => e.path === args.path && e.from === 1)
          ) {
            check(JSON.stringify(t.source.evidence).length < 48000, '已达调查上限')
            t.source.evidence.push(...detail.evidence)
          }
          return JSON.stringify(detail.evidence)
        }
        if (action === 'context')
          return JSON.stringify({
            ...t.info,
            代码: t.source,
            开发设计: t.document,
            版本: t.base,
            技能: skill,
            说明:
              '本会话仅调用 vibe_dev，内部已集成设计、计划和独立评审。' +
              (t.coding && t.ready
                ? '展示现有设计，等待本人单独回复“确认开发设计，开始编码和自测”。'
                : '调用 design 生成七节设计。完成后展示并提示本人单独回复“提交开发设计”。'),
          })
        async function save(kind, parent, base, content) {
          t.draft ??= {
            requestId: randomUUID(),
            kind,
            num: t.num,
            parent,
            base,
            content,
            developmentSession: t.trace,
          }
          check(t.draft.kind === kind, '请先完成待提交操作')
          t.pending = true
          const result = await commit(t)
          if (result.error) {
            if (result.status < 500) {
              t.pending = false
              t.draft = null
            }
            throw Error(
              (t.local ? '本地提交 ' + t.local.sha + ' 已保留在 ' + t.cwd + '，登记未确认。' : '') +
                result.error,
            )
          }
          t.pending = false
          t.draft = null
          return result
        }
        if (action === 'save') {
          check(/^提交开发设计[。！!]*$/.test(user), '请本人单独回复“提交开发设计”')
          if (!t.proposal && t.ready) return '已提交开发设计 V' + t.base
          check(t.proposal && n > t.proposedAt, '需要先展示评审通过的设计')
          const row = await save('devDesign', t.parent, t.base, developmentDocument(t.proposal))
          t.record = row.id
          t.base = row.version
          t.ready = true
          t.document = t.proposal
          t.proposal = null
          return (
            t.number +
            ' 已提交开发设计 V' +
            t.base +
            '，请本人单独回复“确认开发设计，开始编码和自测”。将在独立副本中修改文件并运行测试，不推送。'
          )
        }
        if (action === 'submit') {
          check(/^提交代码并登记开发[。！!]*$/.test(user), '请本人单独回复“提交代码并登记开发”')
          if (t.receipt) return t.receipt
          check(t.tested && n > t.testTurn, '请先通过自测和独立评审并查看差异')
          t.local ??= await seal(t)
          const row = await save('dev', t.record, t.devBase, {
            ...t.local,
            bindingId: t.scope.bindingId,
            ...t.report,
          })
          t.receipt =
            t.number +
            ' 已登记第 ' +
            row.version +
            ' 次开发，开发设计 V' +
            t.base +
            '，本地提交 ' +
            t.local.sha +
            '，未推送。独立副本 ' +
            t.cwd
          return t.receipt
        }
        check(!t.pending && !t.local, '请重试原提交或打开新会话')
        if (action === 'design') {
          check(
            (t.attemptTurn === n ? ++t.designAttempts : ((t.attemptTurn = n), (t.designAttempts = 1))) <= 2,
            '本轮评审未完成，请告知用户，不再自动重试',
          )
          check(
            t.source.evidence.length,
            '请先用 context 和 path 调查相关实现，未找到代码时请提示核对授权与分支',
          )
          check(!t.plan && !/^提交/.test(user), '请先说明修订要求')
          t.ready = false
          const previous = t.feedback ?? t.proposal ?? t.document
          t.proposal = null
          const result = await model({
            stage: 'design',
            basis:
              basis() +
              '\n原开发设计 ' +
              (previous ?? '无') +
              '\n本次说明 ' +
              user +
              '\n按七节简明编写，列出完整相对路径，采用 Node 内置 node:test 和 assert，自测文件用 .test.js 或 .test.mjs，执行 node --test --test-isolation=none 加文件名。',
          })
          await authorize(t)
          if (result.status === 'awaiting-design-confirmation') {
            t.proposal = result.design
            t.proposedAt = n
            t.feedback = null
          } else
            t.feedback =
              result.design + '\n需解决上次评审问题 ' + JSON.stringify(result.reviews.at(-1).corrections)
          return JSON.stringify(result)
        }
        if (action === 'plan') {
          check(
            t.ready && !t.proposal && /^确认开发设计[，, ]*开始编码和自测[。！!]*$/.test(user),
            '请先提交设计并由本人回复“确认开发设计，开始编码和自测”',
          )
          if (!t.plan) {
            const version = '开发设计 V' + t.base
            const b = JSON.stringify(t.info) + '\n' + version + '\n' + t.document
            const files = unique(args.files ?? [])
            check(
              files.length &&
                files.every(
                  (f) =>
                    allowed(t, f) &&
                    t.document
                      .match(/[\p{L}\p{N}_./-]+/gu)
                      ?.some((token) => token.replace(/^\.\//, '').replace(/\.$/, '') === f),
                ),
              '请仅指定已确认设计内且已授权的文件',
            )
            const ids = (pattern, fallback) => unique(b.match(pattern) ?? [fallback])
            const scope = {
              version,
              files,
              sha: t.copy.sha,
              acceptance: ids(/\bAC-\d+\b/g, t.number),
              tasks: ids(/\b(?:D|T)-\d+\b/g, version),
            }
            check(
              files.some((f) => /\.(test|spec)\.[cm]?js$/.test(f)),
              '请同时列出计划中的测试文件',
            )
            check(
              (t.planAttempts = (t.planAttempts ?? 0) + 1) <= 3,
              '计划校验失败，请停止自动重试并重新核对设计',
            )
            const plan = await model({ stage: 'plan', basis: b, scope, fixedStep: files.length <= 4 })
            await authorize(t)
            t.cwd = await workspace(t, home)
            Object.assign(t, { plan, confirmed: b, rounds: 0 })
          }
          t.workTurn = n
          return JSON.stringify({
            plan: t.plan,
            提示: '立即调用 read 和 edit 编码，新增文件 from 为空字符串，to 为全文。随后必须调用 test。不要再询问。',
          })
        }
        check(t.plan, '请先确认开发设计并调用 plan')
        if (action === 'read') return edit(t, { path: args.path })
        check(t.workTurn === n || /^继续编码和自测[。！!]*$/.test(user), '请由本人回复“继续编码和自测”')
        check(t.rounds < 3, '独立审查仍未通过，请重新评估开发设计')
        if (action === 'edit') {
          check(typeof args.to === 'string', '缺少替换内容')
          return edit(t, args)
        }
        check(action === 'test', '未知操作')
        t.tested = null
        const result = await test(t, signal)
        await authorize(t)
        const finalFiles = Object.fromEntries(
          await Promise.all(t.plan.scope.files.map(async (path) => [path, await edit(t, { path })])),
        )
        const review = await model({
          stage: 'code-review',
          basis: t.confirmed,
          artifact: result.artifact,
          finalFiles,
        })
        await authorize(t)
        t.rounds++
        if (review.status !== 'reviewed') return JSON.stringify(review)
        t.tested = { ...result, review }
        t.testTurn = n
        t.report = {
          changes:
            t.plan.steps.map((s) => s.id + ' ' + s.change).join('\n') + '\n' + t.plan.scope.files.join('、'),
          self: result.command + '\n' + result.observed,
          notes: '独立审查通过。基线 ' + t.copy.sha + '。' + review.reviews[0].advisories.join('\n'),
        }
        return JSON.stringify({
          ...t.report,
          差异: JSON.parse(result.artifact).tracked + JSON.parse(result.artifact).added,
          提示: '展示实测和变更，等待本人单独回复“提交代码并登记开发”。',
        })
      } finally {
        t.busy = false
      }
    },
  })
}
