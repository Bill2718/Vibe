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
        action: {
          type: 'string',
          enum: ['context', 'mcp', 'verify_delivery', 'list_tests', 'run_tests', 'plan', 'report'],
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
        ensure(!t.planOnly || ['context','plan','mcp'].includes(args.action),'Web 只支持用例设计，请从原生桌面核验和执行')
        await enterStage(ctx,exec,t,call,args.action==='context')
        if (args.action === 'mcp') return await queryMcp(t,args,call)
        if (args.action === 'context')
          return JSON.stringify({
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
          ensure(t.checkout, '请先核对交付提交')
          if (args.action === 'run_tests') {
            ensure(args.files?.length, '请选择用例文件')
            ensure(
              ['确认运行测试', '开始执行测试'].includes(utterance(messagesOf(exec.agent.session).at(-1))),
              '请先展示拟执行的测试文件，等待用户单独回复“确认运行测试”',
            )
          }
          return JSON.stringify(
            await executeTesting(
              t.checkout,
              t.sha,
              args.action === 'run_tests' ? args.files : undefined,
              exec.signal,
            ),
          )
        }
        ensure(['plan', 'report'].includes(args.action), '无效测试操作')
        const draft = validateTestingDraft(t, args)
        const proof=t.stageRun ? await prepareStage(t,call) : undefined
        t.report = { draft, revision: randomUUID(), ...(proof && {stageProof:proof}) }
        return JSON.stringify({
          draft,
          status: '已保存到当前编辑器的会话回填区。请展示报告并返回 Vibe 工作台预览。',
        })
      } finally {
        t.busy = false
      }
    },
  })
}
