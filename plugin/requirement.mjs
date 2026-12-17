import { executionRules } from './development.mjs'
import { deepseek } from './deepseek.mjs'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'

const name = 'vibe-requirement'
const designName = 'vibe-design'
const provider = 'vibe-workbench'
const resource = (path, skill = name) =>
  readFileSync(new URL('./skills/' + skill + '/' + path, import.meta.url), 'utf8')
function bundledSkill(skill) {
  const [, metadata, content] = resource('SKILL.md', skill).split(/^---$/m)
  return {
    content: skill === 'vibe-development' ? content + '\n' + executionRules : content,
    definition: {
      name: skill,
      provider,
      source: 'bundled',
      description: metadata.match(/description: (.+)/)[1],
      invocation: { userInvocable: true, modelInvocable: false },
      rank: 100,
      locator: skill,
    },
  }
}
const requirement = bundledSkill(name)
const design = bundledSkill(designName)
const skills = [requirement, design, bundledSkill('vibe-development'), bundledSkill('vibe-testing')]
const text = { type: 'string' }
const array = (items) => ({ type: 'array', items })
const object = (properties) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
})
const result = (payload) => {
  const targets = payload.targets.map((t) => t.id)
  if (payload.targets.some((t) => t.kind === 'case')) targets.push('case+')
  const generate =
    payload.mode !== 'review' && /直接成稿|直接生成|直接给|先出稿|只修改/.test(payload.messages.at(-1))
  return object({
    questions: array(text),
    warnings: array(text),
    coverage: array(text),
    suggestions: {
      ...array(
        object({
          target: targets.length ? { type: 'string', enum: targets } : text,
          value: text,
          expected: text,
        }),
      ),
      ...(generate && targets.length ? { minItems: 1 } : {}),
    },
  })
}
const oneField = object({ value: text, warnings: array(text) })
const fullDraft = object({
  title: text,
  background: text,
  goal: text,
  detail: text,
  cases: array(object({ scene: text, expected: text })),
  warnings: array(text),
  coverage: array(text),
})
function templateResponse(data) {
  return {
    questions: [],
    warnings: data.warnings,
    coverage: data.coverage,
    suggestions: [
      ...['title', 'background', 'goal', 'detail'].map((target) => ({
        target,
        value: data[target],
        expected: '',
      })),
      ...data.cases.map(({ scene, expected }, index) => ({
        target: index ? 'case+' : 'case-1',
        value: scene,
        expected,
      })),
    ],
  }
}
const facts = object({ facts: array(object({ id: text, summary: text })) })

const tools = [
  {
    name: 'search_git',
    description: '在已授权的 Git 提交中搜索一组字面量（任意匹配），返回片段与行号。',
    parameters: object({ terms: { ...array(text), minItems: 1, maxItems: 8 } }),
  },
  {
    name: 'read_git',
    description: '读取上轮发现或目录中的某个文件，从指定行起最多 60 行。',
    parameters: object({ path: text, from: { type: 'integer', minimum: 1 } }),
  },
]
async function designResponse(ctx, skill, stage, payload, signal) {
  const inspect = stage === 'design-facts'
  const verify = stage === 'design-verify'
  const reference = inspect ? 'code-evidence' : verify ? 'verify' : 'composition'
  const targets =
    inspect || verify || payload.mode === 'review'
      ? []
      : payload.targets.filter((target) => payload.scope.includes(target.id)).map((target) => target.id)
  const schema = inspect
    ? facts
    : verify
      ? object({ corrections: array(text), advisories: array(text) })
      : object({
          questions: { ...array(text), maxItems: 1 },
          warnings: array(text),
          coverage: array(text),
          suggestions: {
            ...array(
              object({
                target: targets.length ? { ...text, enum: targets } : text,
                value: text,
              }),
            ),
            maxItems: targets.length,
          },
        })
  return deepseek(
    ctx.llm,
    [
      {
        role: 'system',
        content: skill.content + '\n' + resource('references/' + reference + '.md', designName),
      },
      { role: 'user', content: JSON.stringify(payload) },
    ],
    schema,
    AbortSignal.any([signal, AbortSignal.timeout(verify ? 45000 : 120000)]),
    inspect && !payload.final ? tools : [],
  )
}
export function installRequirement(ctx, desktopDir) {
  ctx.skills.registerProvider(() => ({
    name: provider,
    list: async () => skills.map((entry) => entry.definition),
    get: async ({ locator: key }) => {
      const entry = skills.find((skill) => skill.definition.locator === key)
      return entry ? { ...entry.definition, content: entry.content } : undefined
    },
  }))
  if (!desktopDir) return
  mkdirSync(desktopDir, { recursive: true, mode: 0o700 })
  const path = join(desktopDir, 'req.sock')
  rmSync(path, { force: true })
  const server = createServer(async (req, res) => {
    const cancel = new AbortController()
    res.on('close', () => cancel.abort())
    try {
      let body = ''
      req.setEncoding('utf8')
      for await (const part of req) {
        body += part
        if (body.length > 600000) throw Error()
      }
      const { stage, payload } = JSON.parse(body)
      if (['design-facts', 'design-draft', 'design-verify'].includes(stage)) {
        if (stage !== 'design-facts' && ('evidence' in payload || 'results' in payload)) throw Error()
        const skill = await ctx.skills.get(designName)
        if (skill?.provider !== provider || skill.content !== design.content) throw Error()
        const { model, parsed } = await designResponse(ctx, skill, stage, payload, cancel.signal)
        res.end(JSON.stringify({ engine: 'DSH · ' + model, data: parsed }))
        return
      }
      if (!['facts', 'draft', 'verify'].includes(stage)) throw Error()
      if (stage !== 'facts' && ('evidence' in payload || 'results' in payload)) throw Error()
      const skill = await ctx.skills.get(name)
      if (skill?.provider !== provider || skill.content !== requirement.content) throw Error()
      if (stage === 'verify') {
        const { model, parsed } = await deepseek(
          ctx.llm,
          [
            { role: 'system', content: skill.content + '\n' + resource('references/verify.md') },
            { role: 'user', content: JSON.stringify(payload) },
          ],
          object({ corrections: array(text) }),
          AbortSignal.any([cancel.signal, AbortSignal.timeout(45000)]),
        )
        res.end(JSON.stringify({ engine: 'DSH · ' + model, data: parsed }))
        return
      }
      const inspect = stage === 'facts'
      const refs = inspect ? ['code-evidence'] : ['interview', 'scenarios', 'composition']
      const instructions = [skill.content, ...refs.map((r) => resource('references/' + r + '.md'))]
      const full =
        !inspect &&
        payload.mode === 'create' &&
        ['title', 'background', 'goal', 'detail', 'case-1'].every((id) =>
          payload.targets.some((t) => t.id === id),
        ) &&
        payload.targets.every((t) => !String(t.value).replaceAll(',', '').trim()) &&
        /直接成稿|完整需求|整理成稿|生成四章节/.test(payload.messages.at(-1))
      const direct =
        !inspect &&
        payload.mode !== 'review' &&
        /直接成稿|直接生成|直接给|先出稿|只修改/.test(payload.messages.at(-1))
      const selected =
        direct &&
        payload.targets.filter(
          (t) =>
            t.kind !== 'case' &&
            (payload.targets.length === 1 ||
              (t.kind === 'detail' && /只修改详细需求/.test(payload.messages.at(-1)))),
        )
      const single = selected && selected.length === 1 && !full && selected[0]
      if (single)
        instructions.push(
          '本次只返回一个目标的完整业务文字 value 和提示 warnings。目标为 ' +
            single.id +
            '。若是替换词语，保留除此之外的全部原文，不能将依据解释写入正文。',
        )
      if (full)
        instructions.push(
          '生成完整需求说明书，title 为简短标题，background 需求背景，goal 需求目标，detail 详细需求，cases 每个用户验收用例各一行，scene 仅描述操作，expected 只写可观察的结果。用户给定的用例逐条保留，不合并。',
        )
      const latest = !inspect && payload.messages.at(-1)
      const consult =
        latest &&
        payload.mode !== 'review' &&
        !direct &&
        /无法决定|给.{0,6}负责人确认|帮我明确|怎么确定/.test(latest)
      if (!inspect && !full && !single && !consult)
        instructions.push(
          '只输出JSON。mode 为 review 时 suggestions 必须为空。target 必须使用 targets 中的 id，新增验收行可重复使用 case+。对 case 类型，value 是验收场景，expected 是预期结果，二者均不可空。其他类型 value 为正文，expected 为空字符串。不要为已有的空行重复添加相同内容。messages 是用户逐轮输入，history 为已问过的问题。',
        )
      if (!single && !full && direct)
        instructions.push(
          '本轮为直接成稿。questions 必须是空数组，只写已知的建议，未确认的内容留在 warnings，不能因为其他问题而停止输出已知内容。',
        )
      if (consult)
        instructions.push(
          '本轮只提出一个问题。仅就最新输入中尚未确定的事项举业务实例，请决策者选择。历史内容里已经得到回答的事项不得再问。',
        )
      if (single) {
        instructions.splice(1, refs.length)
        instructions.push(
          '你只编辑当前字段。value 必须为该字段的纯文本正文，不能出现标题、其他章节、验收表、分析、背景或解释。新建时不超过两句。只写用户要求的业务变化，任何其他已发现的实现都不转换为需求。',
        )
      }
      const conversation = [{ role: 'system', content: instructions.join('\n') }]
      conversation.push({ role: 'user', content: JSON.stringify(payload) })
      const schema = inspect
        ? facts
        : consult
          ? object({ question: text })
          : full
            ? fullDraft
            : single
              ? oneField
              : result(payload)
      const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(120000)])
      const { model, parsed } = await deepseek(
        ctx.llm,
        conversation,
        schema,
        signal,
        inspect && !payload.final ? tools : [],
      )
      res.end(
        JSON.stringify({
          engine: 'DSH · ' + model,
          data: consult
            ? { questions: [parsed.question], warnings: [], coverage: [], suggestions: [] }
            : full
              ? templateResponse(parsed)
              : single
                ? {
                    suggestions: [{ target: single.id, value: parsed.value, expected: '' }],
                    warnings: parsed.warnings,
                    coverage: [],
                    questions: [],
                  }
                : parsed,
        }),
      )
    } catch {
      res.writeHead(502).end()
    }
  })
  server.listen(path)
  ctx.effect(() => () => server.close())
}
