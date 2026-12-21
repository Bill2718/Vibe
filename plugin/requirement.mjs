import { hostModel } from './host-model.mjs'
import { design, designName, provider, resource } from './skill-provider.mjs'
import { deepseek } from './deepseek.mjs'
import { mkdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'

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
  const selection = hostModel(ctx)
  if (selection.provider !== 'deepseek-official') throw Error('代码授权仅适用于官方 DeepSeek，请切换模型后重试')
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
    selection,
  )
}
export function installAnalysisBridge(ctx, desktopDir) {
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
  // A long profile path can exceed the OS Unix socket limit. This optional
  // local form bridge must not terminate the native workbench or its sessions.
  server.on('error', error => {
    console.warn('Vibe 同机方案助手无法监听本地套接字，请检查配置目录的长度与权限。', error.code)
  })
  server.listen(path)
  ctx.effect(() => () => { if (server.listening) server.close() })
}
