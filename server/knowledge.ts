import type { Router } from 'express'
import type { PoolClient } from 'pg'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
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
type Source = z.infer<typeof sourceSchema>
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

async function remote(x: Source, search: boolean, signal: AbortSignal, query?: string, resource?: string) {
  const url = x.origin + '/api/v1/' + (resource ?? 'knowledge-bases/' + x.kb)
  const r = await fetch(url + (search ? '/hybrid-search' : ''), {
    signal,
    redirect: 'error',
    method: search ? 'POST' : 'GET',
    headers: { 'X-API-Key': x.key, 'Content-Type': 'application/json' },
    body: search
      ? JSON.stringify({ query_text: query ?? '知识库连接验证', match_count: query ? 5 : 1 })
      : undefined,
  })
  if (!r.ok || !r.body) {
    await r.body?.cancel()
    throw new Problem(
      502,
      [401, 403, 404].includes(r.status) ? '知识库不存在或只读密钥无权访问' : 'WeKnora 服务异常，请稍后重试',
    )
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of r.body) {
    size += chunk.length
    if (size > 1024 * 1024) throw Error()
    chunks.push(Buffer.from(chunk))
  }
  const json = JSON.parse(Buffer.concat(chunks).toString())
  if (json.success !== true) throw Error()
  // WeKnora serializes an empty search result as null on some versions.
  return search && json.data === null ? [] : json.data
}

async function verify(x: Source) {
  const signal = AbortSignal.timeout(10000)
  try {
    const info = await remote(x, false, signal)
    check(info.id === x.kb && String(info.tenant_id) === x.tenant, '知识库或租户与预置配置不一致', 502)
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
    const list = await sources(sid).catch(() => null)
    const available = list?.find(
      (x) => x.source === source && x.kb === kb && x.tenant === tenant && x.origin === row.origin,
    )
    res.json({
      state,
      revision,
      ...(state !== 'unbound' && {
        available: !!available,
        verified,
        ...(available && { name, model: available.model }),
        ...(admin && { source, kb, tenant }),
      }),
      ...(admin && { options: list?.map(({ source, kb, tenant }) => ({ source, kb, tenant })) ?? null }),
    })
  })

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
        const x = (await sources(sid)).find((item) => item.source === selected)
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
          if (action === 'verify' || action === 'check') return result
          const state = action === 'bind' ? 'active' : action === 'disable' ? 'disabled' : 'unbound'
          const revision = old.revision + 1
          const { source, origin, tenant, kb, name, verified } = binding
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
) {
  const x = (await sources(sid)).find(
    (item) =>
      item.source === row.source &&
      item.kb === row.kb &&
      item.tenant === row.tenant &&
      item.origin === row.origin,
  )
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
      .parse(await remote(x, true, signal, query))
    const unique = new Map(hits.filter((h) => h.content.trim()).map((h) => [h.id, h]))
    return [...unique.values()].slice(0, 5).map((h, i) => ({
      ref: 'K' + (i + 1),
      document: h.knowledge_id,
      chunk: h.id,
      position: h.chunk_index,
      title: h.knowledge_title?.slice(0, 180) || '知识文档',
      excerpt: h.content.slice(0, 600),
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
  const x = (await sources(sid)).find(
    (item) =>
      item.source === row.source &&
      item.kb === row.kb &&
      item.tenant === row.tenant &&
      item.origin === row.origin,
  )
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
      excerpt: part.content.slice(0, 600),
      changed: createHash('sha256').update(part.content).digest('hex') !== ref.digest,
    }
  } catch {
    throw new Problem(403, '来源不可用或已失去访问权限')
  }
}
