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
  // The legacy local analysis bridge uses a Unix-domain socket. Native
  // desktop sessions above remain available on Windows.
  if (!desktopDir || process.platform === 'win32') return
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
      res.writeHead(404).end()
    } catch {
      res.writeHead(502).end()
    }
  })
  server.listen(path)
  ctx.effect(() => () => server.close())
}
