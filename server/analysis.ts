import { homedir } from 'node:os'
import type { Router } from 'express'
import type { PoolClient } from 'pg'
import { request } from 'node:http'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import { authorize, check, id, Problem, transaction } from './core.ts'
import { inspectRepository } from './evidence.ts'

const string = z.string().max(40000)
const input = z.object({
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
type Basis = { uid: number; sid: number; token: string; num?: number; base: number }
type Evidence = Awaited<ReturnType<typeof inspectRepository>>['evidence']
type Task = { basis: Basis; key: string; history: string[]; expires: number; running: boolean }
type Ticket = { task: Task; evidence: unknown; expires: number }
const sessions = new Map<string, Task>()
const tickets = new Map<string, Ticket>()
const expiration = () => Date.now() + 3600000
setInterval(() => {
  for (const cache of [sessions, tickets])
    for (const [key, item] of cache) if (item.expires < Date.now()) cache.delete(key)
}, 60000).unref()

async function context(c: PoolClient, b: Basis) {
  const system = await authorize(c, b.uid, b.sid, 'req')
  check(
    (await c.query('SELECT 1 FROM sessions WHERE token=$1 AND uid=$2 AND expires>now()', [b.token, b.uid]))
      .rowCount,
    '请重新登录',
    401,
  )
  if (b.num) {
    const {
      rows: [last],
    } = await c.query(
      `SELECT q.maintainer,r.version FROM records r JOIN requirements q USING (sid,num)
       WHERE r.sid=$1 AND r.num=$2 AND r.kind='req' ORDER BY r.version DESC LIMIT 1`,
      [b.sid, b.num],
    )
    check(last && (system.root || last.maintainer === b.uid), '仅需求维护人可编辑需求')
    check(last.version === b.base, '需求版本已更新，请保留修改后重新打开', 409)
  } else check(b.base === 0, '新建需求版本无效', 400)
  const {
    rows: [membership],
  } = await c.query(`SELECT CASE WHEN u.root THEN 'root:' || u.xmin::text ELSE m.xmin::text END AS revision
    FROM users u LEFT JOIN members m ON m.uid=u.id AND m.sid=$1
    WHERE u.id=$2 AND u.enabled AND (u.root OR m.uid IS NOT NULL)`, [b.sid, b.uid])
  check(membership)
  const key = JSON.stringify([
    membership.revision,
    b.uid,
    b.token,
    b.sid,
    b.num,
    b.base,
    system.repo?.dir,
    system.repo?.sha,
    system.repo?.branch,
    system.analysis_dirs,
    system.analysis_cloud,
  ])
  return { system, key }
}
function valid(task: Task | undefined, key: string) {
  check(task && task.expires > Date.now() && task.key === key, '会话或仓库依据已变更，请重新分析', 409)
}
export async function verifyAnalysis(c: PoolClient, b: Basis, ticket: string) {
  const entry = tickets.get(ticket)
  check(entry && entry.expires > Date.now(), '采用凭据已过期，请重新生成', 409)
  const { key } = await context(c, b)
  valid(entry.task, key)
  return entry.evidence
}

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

export function installAnalysis(api: Router) {
  api.post('/systems/:sid/analysis/verify', async (req, res) => {
    const ticket = z.uuid().parse(req.body.ticket)
    const entry = tickets.get(ticket)
    check(entry, '建议已失效，请重新生成', 409)
    await transaction((c) =>
      verifyAnalysis(
        c,
        {
          ...entry.task.basis,
          token: res.locals.token,
          uid: res.locals.user.id,
          sid: id.parse(req.params.sid),
        },
        ticket,
      ),
    )
    res.json({ ok: true })
  })
  api.get('/systems/:sid/analysis/evidence/:record', async (req, res) => {
    const sid = id.parse(req.params.sid)
    res.json(
      await transaction(async (c) => {
        await authorize(c, res.locals.user.id, sid, 'admin')
        const { rows } = await c.query(
          'SELECT a.evidence FROM requirement_evidence a JOIN records r ON a.record=r.id WHERE r.sid=$1 AND r.id=$2',
          [sid, id.parse(req.params.record)],
        )
        return rows[0]?.evidence ?? null
      }),
    )
  })
  api.post('/systems/:sid/analysis', async (req, res) => {
    const v = input.parse(req.body)
    const b = {
      uid: res.locals.user.id,
      token: res.locals.token,
      sid: id.parse(req.params.sid),
      num: v.num,
      base: v.base,
    }
    const { system, key } = await transaction((c) => context(c, b))
    const session = v.session ?? randomUUID()
    const task: Task | undefined = v.session
      ? sessions.get(session)
      : { basis: b, key, history: [], expires: expiration(), running: false }
    check(task, '请重新打开分析面板', 409)
    valid(task, key)
    check(!task.running, '上一轮仍在进行', 409)
    check(sessions.size < 500 && tickets.size < 2000, '分析任务过多，请稍后再试', 429)
    task.running = true
    sessions.set(session, task)
    const abort = new AbortController()
    res.on('close', () => abort.abort())
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(175000)])
    const recheck = async () => valid(task, (await transaction((c) => context(c, b))).key)
    try {
      const query = [
        v.targets
          .map((t) => t.value)
          .flat()
          .join(' ')
          .slice(0, 10000),
        ...v.messages,
      ]
        .join(' ')
        .slice(-50000)
      const dirs = system.analysis_cloud ? (system.analysis_dirs as string[]) : []
      const report =
        system.repo && dirs.length ? await investigate(system.repo, dirs, query, signal, recheck) : null
      const evidence = report?.evidence ?? []
      const facts = report?.facts ?? []
      const summary =
        report?.summary ??
        (system.repo
          ? '管理员未授权 DeepSeek 读取代码，仅按业务描述整理。'
          : '尚未绑定 Git，仅按业务描述整理。')
      await recheck()
      const findings = [...facts.map((f) => f.summary), summary]
      const draft = {
        system: system.name,
        description: system.description,
        mode: v.mode,
        messages: v.messages,
        history: task.history,
        targets: v.targets,
        findings,
      }
      const response = await invoke('draft', draft, signal)
      const engine = response.engine
      let validated = output.safeParse(response.data)
      let reviewed = false
      if (report && validated.success && v.mode !== 'review') {
        const allowed = new Set(
          numbers(JSON.stringify([v.messages, v.targets.map((t) => t.value), findings])),
        )
        const unsupported = (items: z.infer<typeof output>['suggestions']) =>
          items.some(
            (item) =>
              (item.target.startsWith('background') || !reviewed) &&
              numbers([item.value, item.expected].join('\n').replace(/^\s*\d+[.、)](?!\d)/gm, '')).some(
                (n) => !allowed.has(n),
              ),
          )
        for (let pass = 0; pass < 3; pass++) {
          if (!validated.success || !validated.data.suggestions.length) break
          const corrections: string[] = []
          if (facts.length && v.mode === 'create') {
            await recheck()
            const review = await invoke(
              'verify',
              { ...draft, suggestions: validated.data.suggestions },
              signal,
            )
            const result = z.object({ corrections: z.array(string) }).safeParse(review.data)
            check(result.success, '核对结果格式异常，请重试。', 502)
            reviewed = true
            corrections.push(...result.data.corrections.filter((s) => s.trim()).slice(0, 4))
          }
          if (unsupported(validated.data.suggestions))
            corrections.push(
              '出现无依据的现状数字。只使用输入和现状摘要已列出的数字，缺失数值写待核实。不要给条目编号。',
            )
          if (!corrections.length) break
          if (pass === 2) {
            validated.data.suggestions = []
            validated.data.warnings.push('草稿与依据仍有冲突，已停止回填，请核实现状或细化需求。')
            break
          }
          await recheck()
          const retry = await invoke(
            'draft',
            { ...draft, previousDraft: validated.data.suggestions, correction: corrections },
            signal,
          )
          validated = output.safeParse(retry.data)
        }
      }
      check(validated.success, '模型回复格式异常，请重试。正文已保留。', 502)
      const parsed = validated.data
      parsed.questions = parsed.questions.slice(0, 1)
      const changes = suggestions(parsed, v)
      if (v.mode !== 'review' && !changes.length && !parsed.questions.length)
        parsed.warnings.push('没有可直接采用的修改。请检查模板位置或补充需要修改的内容。')
      if (
        changes.some((x) => x.target.startsWith('detail')) &&
        !changes.some((x) => x.target.startsWith('case')) &&
        v.targets.some((t) => t.kind === 'case' && Array.isArray(t.value) && t.value.some(Boolean))
      )
        parsed.warnings.push('验收表保持原样，请确认是否需要同步调整。')
      await recheck()
      const ticket = randomUUID()
      const trace = {
        engine,
        session,
        skill: 'vibe-requirement',
        reviewed,
        status: report?.status ?? 'unverified',
        sha: report?.sha,
        branch: report?.branch,
        repoId: report ? system.repo.dir : undefined,
        steps: report?.steps,
        references: evidence.map(({ content, ...rest }) => rest),
        facts,
      }
      if (changes.length) tickets.set(ticket, { task, evidence: trace, expires: expiration() })
      if (v.mode !== 'review') task.history = [...task.history, ...parsed.questions].slice(-10)
      task.expires = expiration()
      res.json({
        ...parsed,
        suggestions: changes,
        session,
        ticket,
        engine,
        status: trace.status,
        findings,
        audit: system.roles.includes('admin') ? { ...trace, session: undefined } : undefined,
      })
    } finally {
      task.running = false
    }
  })
}
