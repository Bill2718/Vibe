import { policy } from './policies.ts'
import type { Router } from 'express'
import type { PoolClient } from 'pg'
import { readFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { authorize, check, id, Problem, transaction } from './core.ts'
import { audit } from './administration.ts'

const alias = z.string().trim().min(1).max(80)
const sourceSchema = z
  .object({
    source: alias,
    origin: z.string().url(),
    tenant: z.string().regex(/^\d+$/),
    kb: z.string().regex(/^[\w-]{1,100}$/),
    key: z.string().min(16),
    systems: z.array(z.number().int().positive()).min(1),
    shared: z.literal(true),
    model: z.boolean().default(false),
  })
  .strict()
type Source = z.infer<typeof sourceSchema> & { email?: string; password?: string }
const connectionInput = z.object({
  origin: z.string().url().max(500), email: z.string().trim().min(1).max(254),
  password: z.string().max(4096), revision: z.number().int().nonnegative(),
})
const library = z.object({
  id: z.string().regex(/^[\w-]{1,100}$/), name: z.string().max(500),
  tenant_id: z.coerce.string().regex(/^\d+$/),
})
function normalizeOrigin(value: string) {
  const url = new URL(value)
  check(['http:', 'https:'].includes(url.protocol) && !url.username && !url.password &&
    !url.search && !url.hash && url.pathname === '/', '请填写 WeKnora 服务地址（含 http 或 https）', 400)
  return url.origin
}
async function connection(c: PoolClient, sid: number) {
  return (await c.query('SELECT * FROM knowledge_connections WHERE sid=$1', [sid])).rows[0]
}
type Credentials = { origin: string; email: string; password: string }
const tokens = new Map<string, { token: string; expires: number }>()
function tokenKey(x: Credentials) {
  return createHash('sha256').update(JSON.stringify([x.origin, x.email, x.password])).digest('hex')
}
async function responseJSON(r: Response) {
  if (!r.body) throw Error()
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of r.body) {
    size += chunk.length
    if (size > 1024 * 1024) throw Error()
    chunks.push(Buffer.from(chunk))
  }
  return JSON.parse(Buffer.concat(chunks).toString())
}
async function login(x: Credentials, signal: AbortSignal, force = false) {
  const key = tokenKey(x)
  const cached = tokens.get(key)
  if (!force && cached && cached.expires > Date.now()) return cached.token
  try {
    if (force) tokens.delete(key)
    const response = await fetch(x.origin + '/api/v1/auth/login', {
      signal, redirect: 'error', method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: x.email, password: x.password }),
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new Problem(502, response.status === 429 ? 'WeKnora 登录请求过于频繁，请稍后重试'
        : response.status >= 500 ? 'WeKnora 登录服务异常，请稍后重试'
        : response.status === 404 ? '未找到 WeKnora 登录接口，请检查服务器地址'
        : 'WeKnora 登录失败，请检查登录用户和密码')
    }
    const json = await responseJSON(response)
    check(json.success === true && typeof json.token === 'string' && !!json.token,
      'WeKnora 登录响应无效', 502)
    if (tokens.size >= 128) tokens.delete(tokens.keys().next().value!)
    tokens.set(key, { token: json.token, expires: Date.now() + 5 * 60_000 })
    return json.token
  } catch (err) {
    if (err instanceof Problem) throw err
    throw new Problem(signal.aborted ? 504 : 502, signal.aborted ? 'WeKnora 登录超时，请检查服务连通性' : '无法登录 WeKnora，请检查服务地址')
  }
}
async function authenticatedFetch(x: Credentials, url: string, init: RequestInit & { signal: AbortSignal }) {
  let token = await login(x, init.signal)
  let response = await fetch(url, { ...init, headers: { ...init.headers, Authorization: 'Bearer ' + token } })
  if (response.status === 401) {
    await response.body?.cancel()
    token = await login(x, init.signal, true)
    response = await fetch(url, { ...init, headers: { ...init.headers, Authorization: 'Bearer ' + token } })
  }
  return response
}
async function listLibraries(x: Credentials, signal: AbortSignal) {
  // A still-valid bearer does not prove the submitted password still works.
  await login(x, signal, true)
  const response = await authenticatedFetch(x, x.origin + '/api/v1/knowledge-bases', {
    signal, redirect: 'error',
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Problem(502, '无法获取 WeKnora 知识库列表')
  }
  const json = await responseJSON(response)
  check(json.success === true, '无法获取 WeKnora 知识库列表', 502)
  return z.array(library).parse(json.data ?? []).map(({ id, name, tenant_id }) => ({ kb: id, name, tenant: tenant_id }))
}
async function configuredSource(sid: number, row: Awaited<ReturnType<typeof current>>) {
  const config = await transaction(c => connection(c, sid))
  if (config && config.source === row.source && config.origin === row.origin) {
    return { source: row.source, origin: row.origin, kb: row.kb, tenant: row.tenant, model: true,
      email: config.email, password: config.password, key: '', systems: [sid], shared: true as const }
  }
  return (await sources(sid)).find(x =>
    x.source === row.source && x.origin === row.origin && x.kb === row.kb && x.tenant === row.tenant)
}
async function sources(sid: number) {
  const path = process.env.VIBE_WEKNORA_FILE
  if (!path) return []
  try {
    const all = z.array(sourceSchema).parse(JSON.parse(await readFile(path, 'utf8')))
    if (new Set(all.map((x) => x.source)).size !== all.length) throw Error()
    for (const x of all) {
      const u = new URL(x.origin)
      if (
        u.origin !== x.origin ||
        !(u.protocol === 'https:' || (u.protocol === 'http:' && u.hostname === '127.0.0.1'))
      )
        throw Error()
    }
    return all.filter((x) => x.systems.includes(sid))
  } catch {
    throw new Problem(503, '请联系运维检查 WeKnora 配置文件和实例地址')
  }
}

const retrievalLimit = 5
const excerptLimit = 600
async function remote(x: Source, search: boolean, signal: AbortSignal, query?: string, resource?: string, limit = retrievalLimit) {
  const url = x.origin + '/api/v1/' + (resource ?? 'knowledge-bases/' + x.kb)
  const init: RequestInit & { signal: AbortSignal } = {
    signal,
    redirect: 'error' as const,
    method: search ? 'POST' : 'GET',
    headers: x.email ? { 'Content-Type': 'application/json' } : { 'X-API-Key': x.key, 'Content-Type': 'application/json' },
    body: search
      ? JSON.stringify({ query_text: query ?? '知识库连接验证', match_count: query ? limit : 1 })
      : undefined,
  }
  const target = url + (search ? '/hybrid-search' : '')
  const r = x.email && x.password
    ? await authenticatedFetch({ origin: x.origin, email: x.email, password: x.password }, target, init)
    : await fetch(target, init)
  if (!r.ok || !r.body) {
    await r.body?.cancel()
    throw new Problem(
      502,
      [401, 403, 404].includes(r.status) ? '知识库不存在或当前账号无权访问' : 'WeKnora 服务异常，请稍后重试',
    )
  }
  const json = await responseJSON(r)
  if (json.success !== true) throw Error()
  // WeKnora serializes an empty search result as null on some versions.
  return search && json.data === null ? [] : json.data
}

async function verify(x: Source) {
  const signal = AbortSignal.timeout(10000)
  try {
    const info = await remote(x, false, signal)
    check(info.id === x.kb && String(info.tenant_id) === x.tenant, '知识库或租户与所选配置不一致', 502)
    const name = z.string().trim().min(1).max(500).parse(info.name)
    const hits = await remote(x, true, signal)
    if (
      !Array.isArray(hits) ||
      hits.some((h) => h.knowledge_base_id !== x.kb || typeof h.content !== 'string')
    )
      throw Error()
    return { name, hits: hits.length, verified: new Date() }
  } catch (err) {
    if (err instanceof Problem) throw err
    throw new Problem(
      signal.aborted ? 504 : 502,
      signal.aborted ? 'WeKnora 验证超时，请重试' : '无法连接 WeKnora 或响应格式不匹配',
    )
  }
}

async function refreshVerification(c: PoolClient, sid: number, revision: number, result: Awaited<ReturnType<typeof verify>>) {
  await c.query('UPDATE knowledge_bindings SET verified=$3, name=$4 WHERE sid=$1 AND revision=$2',
    [sid, revision, result.verified, result.name])
}

export async function current(c: PoolClient, sid: number) {
  return (
    (await c.query('SELECT * FROM knowledge_bindings WHERE sid=$1 ORDER BY revision DESC LIMIT 1', [sid]))
      .rows[0] ?? { revision: 0, state: 'unbound' }
  )
}
const basis = z.object({ revision: z.number().int().nonnegative() })
const target = basis.extend({ source: alias }).strict()
const confirm = target.extend({ preview: z.string().length(64) }).strict()
const base = '/systems/:sid/'
export function installKnowledge(api: Router) {
  api.get(base + 'knowledge', async (req, res) => {
    const sid = id.parse(req.params.sid)
    const { admin, row } = await transaction(async (c) => {
      const s = await authorize(c, res.locals.user.id, sid)
      return { admin: s.roles.includes('admin'), row: await current(c, sid) }
    })
    const { state, revision, name, verified, source, kb, tenant } = row
    const config = admin ? await transaction(c => connection(c, sid)) : null
    const list = admin ? await sources(sid).catch(() => null) : null
    const available = await configuredSource(sid, row).catch(() => undefined)
    res.json({
      state,
      revision,
      ...(state !== 'unbound' && {
        available: !!available,
        verified,
        ...(available && { name, model: available.model }),
        ...(admin && { source, kb, tenant }),
      }),
      ...(admin && { options: list?.map(({ source, kb, tenant }) => ({ source, kb, tenant })) ?? null,
        connection: config ? { origin: config.origin, email: config.email, hasPassword: true } : null }),
    })
  })

  api.post(base + 'knowledge/ask', async (req, res) => {
    const sid = id.parse(req.params.sid), uid = res.locals.user.id
    const body = basis.extend({ policyRevision: z.int().nonnegative().optional(), query: z.string().trim().min(2).max(256) }).strict().parse(req.body)
    const read = async (c: PoolClient) => {
      const system = await authorize(c, uid, sid)
      check(system.enabled, '系统已停用', 409)
      const row = await current(c, sid)
      check(row.state === 'active' && row.revision === body.revision, '企业知识库未配置或连接已变更', 409)
      const qa = await policy(c, sid, 'qa')
      check(qa.config.allowModel, '系统已暂停知识问答', 403)
      check(body.policyRevision === undefined ? !qa.custom : qa.revision === body.policyRevision,
        '问答配置已变化，请升级插件并重新打开', 409)
      return { row, qa }
    }
    const { row, qa } = await transaction(read)
    const hits = await retrieve(sid, row, body.query, true, qa.config)
    check((await transaction(read)).qa.revision === qa.revision, '问答配置已变化，请重新打开', 409)
    res.json({ hits })
  })

  for (const action of ['connect', 'save']) {
    api.post(base + 'manage/knowledge-' + action, async (req, res) => {
      const sid = id.parse(req.params.sid), uid = res.locals.user.id
      const body = connectionInput.extend({
        kb: z.string().regex(/^[\w-]{1,100}$/).optional(),
      }).strict().parse(req.body)
      const origin = normalizeOrigin(body.origin), email = body.email
      const config = await transaction(async c => {
        const system = await authorize(c, uid, sid, 'admin')
        check(system.enabled, '请先启用系统', 409)
        check((await current(c, sid)).revision === body.revision, '知识库配置已更新，请刷新后重试', 409)
        return connection(c, sid)
      })
      const password = body.password || (config?.origin === origin && config?.email === email ? config.password : '')
      check(password, '请输入 WeKnora 登录密码', 400)
      const credentials = { origin, email, password }
      const signal = AbortSignal.timeout(10000)
      let options: Awaited<ReturnType<typeof listLibraries>>
      try {
        options = await listLibraries(credentials, signal)
      } catch (err) {
        if (err instanceof Problem) throw err
        throw new Problem(signal.aborted ? 504 : 502, '无法读取 WeKnora 知识库列表')
      }
      if (action === 'connect') {
        await transaction(async c => {
          const system = await authorize(c, uid, sid, 'admin')
          check(system.enabled && (await current(c, sid)).revision === body.revision, '系统或知识库配置已更新，请刷新后重试', 409)
        })
        return res.json({ origin, email, options })
      }
      const selected = options.find(x => x.kb === body.kb)
      check(selected, '请选择当前账号有权访问的知识库', 403)
      const previous = await transaction(c => current(c, sid))
      const source = config && config.origin === origin && config.email === email &&
        previous.kb === selected.kb && previous.tenant === selected.tenant ? config.source : randomUUID()
      const result = await verify({ ...credentials, ...selected, source, model: true, key: '', systems: [sid], shared: true })
      res.json(await transaction(async c => {
        const system = await authorize(c, uid, sid, 'admin', true)
        check(system.enabled, '请先启用系统', 409)
        check((await current(c, sid)).revision === body.revision, '知识库配置已更新，请刷新后重试', 409)
        if (previous.state === 'active' && source === previous.source && config?.password === password) {
          await refreshVerification(c, sid, body.revision, result)
          return { state: 'active', revision: body.revision, ...result }
        }
        const revision = body.revision + 1
        await c.query(`INSERT INTO knowledge_connections(sid,source,origin,email,password)
          VALUES($1,$2,$3,$4,$5) ON CONFLICT(sid) DO UPDATE SET
          source=excluded.source,origin=excluded.origin,email=excluded.email,password=excluded.password`,
          [sid,source,origin,email,password])
        await c.query(`INSERT INTO knowledge_bindings(sid,revision,state,source,origin,tenant,kb,name,actor,verified)
          VALUES($1,$2,'active',$3,$4,$5,$6,$7,$8,$9)`,
          [sid,revision,source,origin,selected.tenant,selected.kb,result.name,uid,result.verified])
        await audit(c, uid, sid, 'knowledge.bind', { revision,source,state:'active' })
        return { state: 'active', revision, ...result }
      }))
    })
  }

  for (const action of ['verify', 'bind', 'disable', 'unbind', 'check']) {
    const path = action === 'check' ? 'knowledge/check' : 'manage/knowledge-' + action
    api.post(base + path, async (req, res) => {
      const sid = id.parse(req.params.sid),
        uid = res.locals.user.id
      const selecting = action === 'verify' || action === 'bind'
      const body = (action === 'bind' ? confirm : selecting ? target : basis.strict()).parse(req.body)
      async function read(c: PoolClient, lock = false) {
        const s = await authorize(c, uid, sid, action === 'check' ? undefined : 'admin', lock)
        check(s.enabled, '请先启用系统', 409)
        const row = await current(c, sid)
        check(row.revision === body.revision, '知识库配置已更新，请刷新后重试', 409)
        if (!selecting)
          check(
            row.state === 'active' || (action === 'unbind' && row.state === 'disabled'),
            '当前知识库状态不允许此操作',
            409,
          )
        return row
      }
      const old = await transaction((c) => read(c))
      let result: (Awaited<ReturnType<typeof verify>> & { preview?: string }) | undefined
      let binding = old
      if (selecting || action === 'check') {
        const selected = 'source' in body ? body.source : old.source
        const x = selecting ? (await sources(sid)).find(item => item.source === selected) : await configuredSource(sid, old)
        check(
          x && (selecting || (x.kb === old.kb && x.tenant === old.tenant && x.origin === old.origin)),
          '知识库不在当前系统授权范围内，请联系运维',
          403,
        )
        result = await verify(x)
        const { source, origin, tenant, kb, model } = x
        binding = { source, origin, tenant, kb, ...result }
        const preview = createHash('sha256')
          .update(JSON.stringify([sid, uid, old.revision, source, origin, tenant, kb, model, result.name]))
          .digest('hex')
        if (action === 'bind')
          check('preview' in body && body.preview === preview, '连接目标已变更，请重新验证并预览', 409)
        if (action === 'verify') Object.assign(result, { preview, tenant, kb, model })
      }
      res.json(
        await transaction(async (c) => {
          await read(c, true)
          if (action === 'check' && result) {
            await refreshVerification(c, sid, old.revision, result)
            return result
          }
          if (action === 'verify') return result
          const state = action === 'bind' ? 'active' : action === 'disable' ? 'disabled' : 'unbound'
          const revision = old.revision + 1
          const { source, origin, tenant, kb, name, verified } = binding
          if (action === 'unbind' || action === 'bind')
            await c.query('DELETE FROM knowledge_connections WHERE sid=$1', [sid])
          await c.query(
            `INSERT INTO knowledge_bindings
          (sid,revision,state,source,origin,tenant,kb,name,actor,verified)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
            [sid, revision, state, source, origin, tenant, kb, name, uid, verified],
          )
          await audit(c, uid, sid, 'knowledge.' + action, { revision, source, state })
          return { revision, state, ...result }
        }),
      )
    })
  }
}

export async function retrieve(
  sid: number,
  row: Awaited<ReturnType<typeof current>>,
  query: string,
  model: boolean,
  limits: { allowModel: boolean },
) {
  check(!model || limits.allowModel, '此阶段仅允许人工检索知识，请在编辑器中核对', 403)
  const x = await configuredSource(sid, row)
  check(x, '当前知识库连接不可用，请联系管理员', 503)
  check(!model || x.model, '此库仅允许人工查阅，请在编辑器中核对后提交', 403)
  const signal = AbortSignal.timeout(10000)
  try {
    const info = await remote(x, false, signal)
    if (info.id !== x.kb || String(info.tenant_id) !== x.tenant) throw Error()
    const hits = z
      .array(
        z.object({
          knowledge_base_id: z.literal(x.kb),
          id: z.string().min(1).max(150),
          knowledge_id: z.string().min(1).max(150),
          content: z.string(),
          knowledge_title: z.string().nullish(),
          chunk_index: z.number().int().nullish(),
        }),
      )
      .parse(await remote(x, true, signal, query, undefined, retrievalLimit))
    const unique = new Map(hits.filter((h) => h.content.trim()).map((h) => [h.id, h]))
    return [...unique.values()].slice(0, retrievalLimit).map((h, i) => ({
      ref: 'K' + (i + 1),
      document: h.knowledge_id,
      chunk: h.id,
      position: h.chunk_index,
      title: h.knowledge_title?.slice(0, 180) || '知识文档',
      excerpt: h.content.slice(0, excerptLimit).replace(/[\ud800-\udbff]$/, ''),
      digest: createHash('sha256').update(h.content).digest('hex'),
    }))
  } catch (err) {
    if (err instanceof Problem) throw err
    throw new Problem(signal.aborted ? 504 : 502, '知识库检索失败，请重试')
  }
}

export async function sourceExcerpt(
  sid: number,
  row: Awaited<ReturnType<typeof current>>,
  ref: { document: string; chunk: string; digest: string },
) {
  const x = await configuredSource(sid, row)
  check(x && [ref.chunk, ref.document].every((s) => /^[\w-]{1,150}$/.test(s)), '来源不可用', 403)
  const signal = AbortSignal.timeout(10000)
  try {
    const [doc, part] = await Promise.all(
      ['knowledge/' + ref.document, 'chunks/by-id/' + ref.chunk].map((path) =>
        remote(x, false, signal, undefined, path),
      ),
    )
    check(
      [doc, part].every((d) => d.knowledge_base_id === x.kb && String(d.tenant_id) === x.tenant) &&
        doc.id === ref.document &&
        part.id === ref.chunk &&
        part.knowledge_id === doc.id &&
        part.is_enabled === true &&
        doc.enable_status === 'enabled',
      '来源不可用',
      403,
    )
    return {
      title: String(doc.title).slice(0, 180),
      excerpt: part.content.slice(0, excerptLimit),
      changed: createHash('sha256').update(part.content).digest('hex') !== ref.digest,
    }
  } catch {
    throw new Problem(403, '来源不可用或已失去访问权限')
  }
}
