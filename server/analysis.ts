import { homedir } from 'node:os'
import { request } from 'node:http'
import { join } from 'node:path'
import { z } from 'zod'
import { check, id, Problem } from './core.ts'
import { inspectRepository } from './evidence.ts'

const string = z.string().max(40000)
const input = z.object({
  knowledge: z.strictObject({ ticket: z.uuid(), requestId: z.uuid() }).optional(),
  engine: z.literal('deepseek').optional(),
  num: id.optional(),
  base: z.int().nonnegative(),
  mode: z.enum(['create', 'revise', 'review']),
  session: z.uuid().optional(),
  messages: z.array(string).min(1).max(12),
  targets: z
    .array(
      z.object({
        id: z.string().regex(/^(title|(?:background|goal|detail)(?:-\d+)?|case-\d+)$/),
        kind: z.enum(['title', 'background', 'goal', 'detail', 'case']),
        value: z.union([string, z.tuple([string, string])]),
      }),
    )
    .max(600),
})
export const output = z.object({
  questions: z.array(string),
  warnings: z.array(string),
  coverage: z.array(string),
  suggestions: z.array(z.object({ target: string, value: string, expected: string })).max(510),
})
type Evidence = Awaited<ReturnType<typeof inspectRepository>>['evidence']
export function invoke(stage: string, payload: unknown, signal: AbortSignal) {
  return new Promise<{ engine: string; data: unknown }>((resolve, reject) => {
    const socketPath = join(homedir(), '.dsh/profiles/desktop/.vibe/req.sock')
    const fail = () =>
      reject(new Problem(502, 'DeepSeek 分析失败，请检查桌面 DSH、Vibe 插件和模型配置。正文已保留。'))
    const call = request({ method: 'POST', socketPath, signal }, (response) => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', (chunk) => (body += chunk))
      response.on('error', fail)
      response.on('end', () => {
        try {
          if (response.statusCode !== 200) return fail()
          resolve(JSON.parse(body))
        } catch {
          fail()
        }
      })
    })
    call.on('error', fail)
    call.end(JSON.stringify({ stage, payload }))
  })
}

const commands = z
  .array(
    z.discriminatedUnion('name', [
      z.object({
        name: z.literal('search_git'),
        args: z
          .object({
            terms: z
              .array(
                z
                  .string()
                  .trim()
                  .min(1)
                  .max(64)
                  .regex(/^[^\x00-\x1f]+$/),
              )
              .min(1)
              .max(8),
          })
          .strict(),
      }),
      z.object({
        name: z.literal('read_git'),
        args: z.object({ path: z.string().min(1).max(400), from: z.int().positive().max(200000) }).strict(),
      }),
    ]),
  )
  .min(1)
  .max(3)

export async function investigate(
  repo: Parameters<typeof inspectRepository>[0],
  dirs: string[],
  query: string,
  signal: AbortSignal,
  recheck: () => Promise<void>,
  design = false,
) {
  const report = await inspectRepository(repo, null, dirs, signal)
  const evidence: Evidence = []
  const results: { tool: string; snippets: Evidence }[] = []
  let remaining = 48000
  let facts: ReturnType<typeof project> = []
  for (let step = 0; step <= 5; step++) {
    const final = step === 5 || remaining < 1000
    await recheck()
    const { data } = await invoke(design ? 'design-facts' : 'facts', { query, files: report.files, results, final }, signal)
    const action = z.object({ calls: commands }).safeParse(data)
    if (!action.success || final) {
      facts = project(data, evidence, design)
      break
    }
    for (const call of action.data.calls) {
      if (remaining < 1000) break
      await recheck()
      const found = await inspectRepository(repo, call.args, dirs, signal)
      const snippets: Evidence = []
      for (const row of found.evidence) {
        if (
          row.content.length > remaining ||
          evidence.some((e) => e.path === row.path && e.from === row.from && e.to === row.to)
        )
          continue
        remaining -= row.content.length
        row.id = 'E' + (evidence.length + 1)
        evidence.push(row)
        snippets.push(row)
      }
      results.push({ tool: call.name, snippets })
    }
  }
  await inspectRepository(repo, null, dirs, signal)
  return {
    ...report,
    evidence,
    facts,
    steps: results.map((r) => ({ tool: r.tool, ids: r.snippets.map((e) => e.id) })),
    status: facts.length ? 'partial' : 'unverified',
    summary: facts.length ? '已查阅本地提交的相关代码，未运行程序。' : '未取得足够的代码依据，现状待核实。',
  }
}

const numbers = (value: string): string[] => value.match(/\d+(?:\.\d+)?/g) ?? []
export function project(raw: unknown, evidence: Evidence, design = false) {
  const parsed = z
    .object({ facts: z.array(z.object({ id: string, summary: string })).max(32) })
    .safeParse(raw)
  check(parsed.success, 'DeepSeek 调查结果格式异常，未采用该结果。', 502)
  const safe = parsed.data.facts.filter(({ id, summary }) => {
    const row = evidence.find((row) => row.id === id)
    if (
      !row ||
      row.kind === 'test' ||
      numbers(summary).some((n) => !numbers(row.content).includes(n)) ||
      summary.length > 240 ||
      !/[\u4e00-\u9fff]/.test(summary)
    )
      return false
    if (design) return !/[{}<>`\n]/.test(summary)
    if (
      /[A-Za-z_]{3,}|[\\/`{}<>$=]|[a-f0-9]{12}/i.test(
        summary.replace(
          /\b(?:Shift|Ctrl|Control|Alt|Esc|Tab|Enter|Space|WASD|WebGL|CapsLock|Backspace|Delete)\b/gi,
          '',
        ),
      )
    )
      return false
    return !evidence.some(
      (row) =>
        summary.includes(row.path) ||
        row.content.split('\n').some((line) => line.trim().length >= 12 && summary.includes(line.trim())),
    )
  })
  return safe.slice(0, design ? 8 : 6)
}
function businessText(value: string) {
  return value
    .trim()
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
}
export function suggestions(data: z.infer<typeof output>, v: z.infer<typeof input>) {
  if (v.mode === 'review') return []
  const items: { target: string; after: string | string[] }[] = []
  const used = new Set()
  const prompt = v.messages.at(-1)!
  const only = /只(?:修改|改|调整|更新)(?:一下)?(详细需求|正文|需求背景|需求目标|标题|验收标准)/.exec(
    prompt,
  )?.[1]
  const limit =
    only &&
    (
      {
        详细需求: 'detail',
        正文: 'detail',
        需求背景: 'background',
        需求目标: 'goal',
        标题: 'title',
        验收标准: 'case',
      } as Record<string, string>
    )[only]
  for (const item of data.suggestions) {
    let target = item.target
    if (
      v.mode === 'create' &&
      /^case-\d+$/.test(target) &&
      (used.has(target) || !v.targets.some((t) => t.id === target))
    )
      target = 'case+'
    const current = v.targets.find((t) => t.id === target)
    const isCase = target === 'case+' || current?.kind === 'case'
    if (!current && !(isCase && v.targets.some((t) => t.kind === 'case'))) continue
    if (limit && (isCase ? 'case' : current?.kind) !== limit) continue
    if (isCase && /(?:保留|不改|不动|不修改)验收/.test(prompt)) continue
    let value = businessText(item.value)
    const replacement = prompt.match(/将[「“]([^」”]+)[」”]替换为[「“]([^」”]+)[」”]/)
    if (replacement && typeof current?.value === 'string' && current.value.includes(replacement[1])) {
      if (current.value.split(replacement[1]).length !== 2) continue
      value = current.value.replace(replacement[1], () => replacement[2])
    }
    if (items.some((i) => i.target === target && Array.isArray(i.after) && i.after[0] === value)) continue
    if (!value || (isCase && !item.expected.trim()) || (target === 'title' && value.length > 180)) continue
    const after = isCase ? [value, businessText(item.expected)] : value
    if (/```|^\s*\|.*\|\s*$|<\/?[a-z][^>]*>/im.test(String(after))) continue
    if (JSON.stringify(current?.value) === JSON.stringify(after)) continue
    if (used.has(target) && target !== 'case+') continue
    used.add(target)
    items.push({ target, after })
  }
  return items
}
