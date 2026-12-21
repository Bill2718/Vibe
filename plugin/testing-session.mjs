import {methodActions,methodFields,methodAction,requireMethodsReady,methodGaps} from './skill-runtime.mjs'
import { mcpFields, queryMcp } from './skill-runtime.mjs'
import { enterStage,prepareStage } from './skill-runtime.mjs'
import { executeTesting } from './testing-execution.mjs'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { template } from '../editor/templates.js'

const skill = readFileSync(new URL('./skills/vibe-testing/session.md', import.meta.url), 'utf8')
const ensure = (condition, message) => {
  if (!condition) throw Error(message)
}
const text = (value, max = 4000) => typeof value === 'string' && value.length <= max && !value.includes('\0')
const fields = (kind, content) =>
  kind === 'dev'
    ? [content.changes, content.self, content.notes]
        .filter((value) => typeof value === 'string')
        .join('\n')
        .slice(0, 18000)
    : template(kind, content)
        .flatMap(({ type, content }) =>
          type === 'table'
            ? (content?.rows ?? []).map(({ cells }) =>
                cells.map((cell) => inline(cell.content ?? cell)).join(' | '),
              )
            : [inline(content)],
        )
        .filter(Boolean)
        .join('\n')
        .slice(0, 18000)
const inline = (content) =>
  Array.isArray(content)
    ? content
        .map((value) => (typeof value === 'string' ? value : (value?.text ?? inline(value?.content))))
        .join('')
    : typeof content === 'string'
      ? content
      : ''

export async function loadTesting(t, call) {
  const path = 'systems/' + t.sid + '/board/'
  const { records } = await call(t, path + 'requirements/' + t.num)
  t.base = records.find(r=>r.kind==='test')?.version ?? 0
  if (t.retest && t.system.skillStages?.test) {
    ensure(records.some(r=>r.kind==='test' && r.id===t.retest),'历史测试报告不匹配')
    const {content}=await call(t,path+'records/'+t.retest)
    t.history=fields('test',content)
  }
  const dev = records.find((row) => row.kind === 'dev' && row.id === t.record)
  const upstream = (row, kind) =>
    records.find((candidate) => candidate.id === row?.parent && candidate.kind === kind)
  const detail = upstream(dev, 'devDesign')
  const design = upstream(detail ?? dev, 'design')
  const requirement = upstream(design, 'req')
  ensure(dev?.content.git?.sha && design && requirement, '没有可核对的开发提交或上游版本')
  const sources = await Promise.all(
    [requirement, design, detail, dev].filter(Boolean).map(async (row) => {
      const { content } = await call(t, path + 'records/' + row.id)
      return { kind: row.kind, version: row.version, text: fields(row.kind, content) }
    }),
  )
  t.sha = dev.content.git.sha
  t.sources = sources
}

const planOnly = { status: 'plan_only', blocked: true, guidance: 'Web 仅支持用例设计，请用 plan 保存。' }
const pending = { status: 'pending', blocked: true, guidance: '开发代码尚未交付测试。只设计用例，用 plan 保存，说明需开发人员交付。不要调用核验、列文件或执行，也不要换工具。交付后重新调用 context。' }
const unverified = { status: 'unverified', blocked: false, guidance: '请先调用 verify_delivery 核对本会话的交付提交，成功后才能列出或执行测试。' }
async function deliveryState(t, call) {
  if (t.planOnly) return planOnly
  const info = await call(t, 'systems/' + t.sid + '/delivery/' + t.record)
  if (info.status === 'rebound') return { status: 'rebound', blocked: true, guidance: '仓库绑定已变化，仅设计用例。请管理员核对仓库后重新打开。' }
  ensure(info.canVerify && info.sha === t.sha, '请检查测试权限和登记提交')
  if (info.status === 'pending') return pending
  ensure(['pushed','verified'].includes(info.status), '交付状态无效')
  return t.checkout && t.verified ? { status: 'verified', guidance: '使用 list_tests 列出文件，等待用户单独确认运行。' } : unverified
}

export function validateTestingDraft(t, args) {
  const report = args.action === 'report'
  ensure(
    Array.isArray(args.cases) && args.cases.length > 0 && args.cases.length <= 99,
    '请提供 1 至 99 条用例',
  )
  const cases = args.cases.map((row) => {
    ensure(
      Array.isArray(row) &&
        row.length === (report ? 6 : 3) &&
        row.every((value) => text(value)) &&
        row.slice(0, 3).every((value) => value.trim()),
      '用例需要名称、步骤和预期',
    )
    if (report) {
      const [, , , actual, result, evidence] = row
      ensure(
        ['通过', '未通过', '阻塞', '未执行'].includes(result) && evidence.trim(),
        '实测报告需要证据或原因',
      )
      if (['通过', '未通过'].includes(result))
        ensure(t.verified && actual.trim(), '先核对交付提交，并提供实际观测')
      if (result === '未执行') ensure(!actual.trim(), '未执行用例不得填写实际结果')
    }
    return row
  })
  const draft = { devId: t.record, sha: t.sha, cases }
  if (report) {
    ensure(
      text(args.environment) && args.environment.trim() && text(args.issues) && args.issues.trim(),
      '请填写测试环境和问题备注',
    )
    Object.assign(draft, { environment: args.environment, issues: args.issues })
  }
  if (t.round) {
    const ids = new Set()
    ensure(Array.isArray(args.refs) && args.refs.length === cases.length, '请逐条提供本轮引用或空数组')
    for (const [index, row] of cases.entries()) {
      const id = /^TC-\d{1,6}\b/.exec(row[0])?.[0]
      const refs = args.refs[index]
      ensure(
        id &&
          !ids.has(id) &&
          Array.isArray(refs) &&
          new Set(refs).size === refs.length &&
          refs.every((ref) => t.round.hits.some((hit) => hit.ref === ref)),
        '用例编号或知识引用无效',
      )
      ids.add(id)
    }
    Object.assign(draft, { round: t.round.id, refs: args.refs })
  } else ensure(args.refs === undefined, '当前没有知识核对轮次')
  ensure(JSON.stringify(draft).length <= 200000, '报告超过回填限制，请精简证据')
  return draft
}

const str = { type: 'string' }
export function registerTesting(ctx, { tasks, authorize, call, verifyDelivery, messagesOf, utterance }) {
  ctx.tools.register({
    name: 'vibe_test',
    description: '读取绑定的系统测试依据，核对已交付的目标提交，预览并回填用例或实测报告。报告逐项写实际观测和对应证据，区分本次工具执行与测试人提供的外部实测。合计次数只能在 issues 中汇总一次，不得作为单项执行次数。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
          ...mcpFields,
          ...methodFields,
        action: {
          type: 'string',
          enum: [...methodActions, 'context', 'mcp', 'verify_delivery', 'list_tests', 'run_tests', 'plan', 'report'],
        },
        cases: { type: 'array', items: { type: 'array', items: str } },
        environment: str,
        issues: str,
        files: { type: 'array', items: str },
        refs: { type: 'array', items: { type: 'array', items: str } },
      },
    },
    output: { schema: str, render: (_, output) => [{ type: 'text', text: output }] },
    async execute(args, exec) {
      const t = tasks.get(exec.agent?.session?.id)
      ensure(t?.testing && !t.busy, '请从 Vibe 系统测试工作台打开会话')
      t.busy = true
      try {
        await authorize(t)
        ensure(!t.planOnly || ['context','plan','mcp',...methodActions].includes(args.action),'Web 只支持用例设计，请从原生桌面核验和执行')
        await enterStage(ctx,exec,t,call,args.action==='context')
        if(methodActions.includes(args.action))return await methodAction(t,args,call)
        if(['plan','report'].includes(args.action))await requireMethodsReady(t,call)
        if (args.action === 'mcp') return await queryMcp(t,args,call)
        if (args.action === 'context')
          return JSON.stringify({
            delivery: await deliveryState(t, call),
            execution: '只用 vibe_test。先遵循 delivery 的指导。未交付仅做计划。工具返回的总数不证明具体用例通过，自动化汇总只写 issues，逐项结论须有独立的实际观测。',
            ...(t.stageContext ?? {skill}),
            history:t.history,
            planOnly:t.planOnly,
            system: t.system.name,
            sha: t.sha,
            basis: t.sources,
            knowledgeRequired: !!t.round,
            knowledge: t.round?.hits ?? [],
          })
        if (args.action === 'verify_delivery') {
          t.checkout = undefined
          t.verified = false
          t.execution = undefined
          const state = await deliveryState(t, call)
          if (state.status !== 'unverified') return JSON.stringify(state)
          const result = await verifyDelivery(t, call, exec)
          await authorize(t)
          t.verified = result.sha === t.sha
          ensure(t.verified, '测试端未核对到指定提交')
          t.checkout = result.path
          return JSON.stringify({
            sha: result.sha,
            branch: result.branch,
            scope: '已核对 Git 提交。如项目交付可直接使用的文件，先测试未经构建覆盖的原件，再独立验证构建结果。分项记录，缺少实测时说明未执行。',
          })
        }
        if (['list_tests', 'run_tests'].includes(args.action)) {
          if (!t.checkout || !t.verified) return JSON.stringify({ ...await deliveryState(t, call), blocked: true })
          if (args.action === 'run_tests') {
            ensure(args.files?.length, '请选择用例文件')
            ensure(
              ['确认运行测试', '开始执行测试'].includes(utterance(messagesOf(exec.agent.session).at(-1))),
              '请先展示拟执行的测试文件，等待用户单独回复“确认运行测试”',
            )
          }
          const result = await executeTesting(t.checkout, t.sha,
            args.action === 'run_tests' ? args.files : undefined, exec.signal)
          if (args.action === 'list_tests') return JSON.stringify(result)
          t.execution = result
          return JSON.stringify({ ...result, guidance: '只记录自动化汇总。计数不能映射到具体业务用例。无用户逐项实测证据时填未执行、实际结果留空。步骤已结束请直接更新报告。' })
        }
        ensure(['plan', 'report'].includes(args.action), '无效测试操作')
        const draft = validateTestingDraft(t, args)
        if (args.action === 'report') {
          const observations = messagesOf(exec.agent.session).map(utterance).filter(Boolean)
          const unproven = draft.cases.filter(([, , , actual, status, evidence]) =>
            ['通过', '未通过'].includes(status) &&
            ![actual, evidence].every(value => observations.some(text => text.includes(value.trim()))))
          if (unproven.length) return JSON.stringify({
            blocked: true, saved: false, cases: unproven.map(row => row[0]),
            guidance: '未保存。自动化计数不能认定单项业务结果。无测试人员提供的实际观测与证据原文时标未执行，实际结果留空。保留自动化统计，直接修订 report。'
          })
          if (t.execution) {
            const { exit, counts } = t.execution
            const summary = '本会话最近一次自动化执行（仅文件级） exit ' + exit + ' · ' + JSON.stringify(counts)
            if (!draft.issues.includes(summary)) draft.issues += '\n' + summary
          }
        }
        if(args.action==='report' && methodGaps(t))draft.issues += '\n'+methodGaps(t)
        ensure(JSON.stringify(draft).length <= 200000, '报告超过回填限制，请精简证据')
        const proof=t.stageRun ? await prepareStage(t,call) : undefined
        t.report = { draft, revision: randomUUID(), ...(proof && {stageProof:proof}) }
        return JSON.stringify({
          draft,
          ...(methodGaps(t)&&{专业方法缺口:methodGaps(t)}),
          status: '已保存到当前编辑器的会话回填区。请展示报告并返回 Vibe 工作台预览。',
        })
      } finally {
        t.busy = false
      }
    },
  })
}
