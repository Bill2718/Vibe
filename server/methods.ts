import express, { type Router } from 'express'
import type { PoolClient } from 'pg'
import { createHash } from 'node:crypto'
import { crc32 } from 'node:zlib'
import { buffer } from 'node:stream/consumers'
import { posix } from 'node:path'
import { parseDocument } from 'yaml'
import { fromBufferPromise } from 'yauzl'
import { ZipFile } from 'yazl'
import { z } from 'zod'
import { authorize, check, id, Problem, transaction } from './core.ts'
import { audit } from './administration.ts'
import { stages, type Stage, type Files } from './skill-pack.ts'

const MB = 1024 * 1024
const keySchema = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/)
const revision = z.number().int().nonnegative()
const change = z.object({ revision, defaultRevision: revision })
const item = z.object({ key: keySchema, required: z.boolean() }).strict()
type Item = z.infer<typeof item>
type Scope = { sid: number | null; uid: number; admin: boolean }
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
function requireValid(ok: unknown, message: string): asserts ok {
  check(ok, message, 400)
}

// Optional metadata for adapted packages. Unmodified Skills need no Vibe manifest.
const constraints = z.strictObject({
  stages: z.array(stages).min(1).optional(),
  requires: z.array(keySchema).max(19).default([]),
  capabilities: z.array(z.enum(['conversation', 'vibe-context'])).default([]),
})
export function methodContent(files: Files) {
  const ordered = Object.keys(files)
    .sort()
    .filter((k) => /\.(md|txt|yaml|yml|json|toml)$/i.test(k))
  return JSON.stringify({ files: Object.fromEntries(ordered.map((k) => [k, files[k]])) })
}
function limits(files: Files) {
  const front = files['SKILL.md'].match(/^\uFEFF?---\r?\n([\s\S]+?)\r?\n---\r?\n/)
  const header = parseDocument(front![1]).toJS({ maxAliasCount: 0 })
  const limits = constraints.safeParse(header?.metadata?.vibe ?? {})
  check(limits.success, 'metadata.vibe 声明了不支持的阶段、依赖或能力', 422)
  return limits.data
}
async function validateItems(c: PoolClient, stage: Stage, items: (Item & { version: number })[]) {
  const required = new Set<string>()
  for (const item of items) {
    const { files } = await readMethodVersion(c, item.version)
    const rules = limits(files)
    const label = stage + ' / ' + item.key
    check(!rules.stages || rules.stages.includes(stage), label + ' 不支持该阶段', 422)
    for (const key of rules.requires)
      check(required.has(key), label + ' 需要将 ' + key + ' 设为必选并排在前面', 422)
    check(
      Buffer.byteLength(methodContent(files)) <= 65536,
      label + ' 方法正文超过 64 KiB，请精简后再配置',
      422,
    )
    if (item.required) required.add(item.key)
  }
}
// The caller holds the catalog write lock. Also check inherited combinations
// in systems with local files, before committing the new head.
async function validateAffected(c: PoolClient, sid: number | null, changedStage?: Stage) {
  const targets: (number | null)[] = [sid]
  if (sid === null)
    targets.push(
      ...(
        await c.query(
          'SELECT sid FROM method_heads WHERE sid IS NOT NULL UNION SELECT sid FROM stage_compositions WHERE sid IS NOT NULL',
        )
      ).rows.map((r) => r.sid),
    )
  for (const target of targets) {
    for (const stage of changedStage ? [changedStage] : stages.options) {
      const { items } = await resolveComposition(c, target, stage)
      await validateItems(c, stage, items)
    }
  }
}

export async function unpackMethod(zipBytes: Buffer) {
  requireValid(Buffer.isBuffer(zipBytes) && zipBytes.length <= 5 * MB, 'ZIP 不得超过 5 MB')
  const entries: Files = Object.create(null)
  const seen = new Set<string>()
  let total = 0
  try {
    const zip = await fromBufferPromise(zipBytes, {
      strictFileNames: true,
      validateEntrySizes: true,
    })
    requireValid(zip.entryCount <= 250, 'ZIP 条目过多')
    for await (const e of zip.eachEntry()) {
      const directory = e.fileName.endsWith('/')
      const path = directory ? e.fileName.slice(0, -1) : e.fileName
      const kind = (e.externalFileAttributes >>> 16) & 0xf000
      requireValid(
        path.length <= 210 &&
          path === path.normalize('NFC') &&
          path
            .split('/')
            .every(
              (p) =>
                /^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*$/u.test(p) &&
                !/[. ]$/.test(p) &&
                !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p),
            ),
        '不支持的路径',
      )
      requireValid(
        !e.isEncrypted() && (!kind || kind === (directory ? 0x4000 : 0x8000)),
        '拒绝加密、链接和特殊文件',
      )
      requireValid(!seen.has(path.toLowerCase()), '重复路径')
      seen.add(path.toLowerCase())
      if (directory) {
        requireValid(!e.uncompressedSize, '目录不能包含数据')
        continue
      }
      total += e.uncompressedSize
      requireValid(total <= 20 * MB && Object.keys(entries).length < 200, '文件数量或解压大小超限')
      requireValid(
        /\.(md|txt|json|ya?ml|toml|csv|xml|html|css|js|mjs|cjs|ts|py|sh|ps1|rb|sql)$/i.test(path) ||
          /(?:^|\/)(LICENSE|NOTICE)$/i.test(path),
        '不支持的文件格式',
      )
      const data = await buffer(await zip.openReadStreamPromise(e))
      requireValid(data.length === e.uncompressedSize && crc32(data) === e.crc32, '文件内容损坏')
      const content = new TextDecoder('utf-8', {
        fatal: true,
        ignoreBOM: true,
      }).decode(data)
      requireValid(!content.includes('\0'), '仅支持文本文件')
      entries[path] = content
    }
  } catch (err) {
    if (err instanceof Problem) throw err
    throw new Problem(400, 'ZIP 损坏或文件格式不合法')
  }
  const roots = Object.keys(entries).filter((p) => /^(?:[^/]+\/)?SKILL\.md$/.test(p))
  requireValid(roots.length === 1, '请上传含一个 SKILL.md 的单个 Skill')
  const prefix = roots[0].slice(0, -'SKILL.md'.length)
  requireValid(
    Object.keys(entries).every((p) => p.startsWith(prefix)),
    'ZIP 包含 Skill 目录外文件',
  )
  const files = Object.fromEntries(
    Object.keys(entries)
      .sort()
      .map((p) => [p.slice(prefix.length), entries[p]]),
  )
  const front = files['SKILL.md'].match(/^\uFEFF?---\r?\n([\s\S]+?)\r?\n---\r?\n([\s\S]+)$/)
  requireValid(front?.[2].trim() && Buffer.byteLength(front[1]) <= 64 * 1024, 'SKILL.md 缺少完整元数据及正文')
  const doc = parseDocument(front![1])
  requireValid(!doc.errors.length && !doc.warnings.length, 'SKILL.md 元数据无效')
  let header
  try {
    header = doc.toJS({ maxAliasCount: 0 })
  } catch {
    throw new Problem(400, 'SKILL.md 元数据无效')
  }
  const key = keySchema.parse(header?.name)
  requireValid(!key.startsWith('vibe-') && key !== 'new', '该名称为系统保留标识')
  const description = z.string().trim().min(1).max(1024).parse(header?.description)
  requireValid(
    !Object.keys(files).some((p) => p !== 'SKILL.md' && /(?:^|\/)SKILL\.md$/i.test(p)),
    '不允许包含其他 Skill',
  )
  // Check explicit links to bundled documents. Other mentions in prose may be
  // optional capabilities and cannot establish tool access.
  for (const [path, content] of Object.entries(files)) {
    if (!path.endsWith('.md')) continue
    for (const match of content.matchAll(/\]\(([^\s()#]+)(?:#[^\s()]*)?\)/g)) {
      const target = match[1]
      if (!/^(?:\.\.?\/|references\/|scripts\/|assets\/)/.test(target)) continue
      const location = posix.normalize(posix.join(posix.dirname(path), target))
      requireValid(Object.hasOwn(files, location), '缺少本地引用文件：' + location)
    }
  }
  limits(files)
  return { key, description, files, digest: sha(JSON.stringify(files)) }
}

async function access(c: PoolClient, uid: number, sid: number | null, write: boolean): Promise<Scope> {
  if (sid !== null) {
    const system = await authorize(c, uid, sid, write ? 'admin' : undefined, write)
    check(system.enabled, '系统已停用', 403)
    return { sid, uid, admin: system.roles.includes('admin') }
  }
  const user = (await c.query('SELECT root FROM users WHERE id=$1 AND enabled FOR SHARE', [uid])).rows[0]
  check(user && (!write || user.root), '无权维护平台 Skill', 403)
  return { sid, uid, admin: user.root }
}

export async function readMethodVersion(c: PoolClient, version: number) {
  const row = (await c.query('SELECT files,digest FROM method_versions WHERE id=$1', [version])).rows[0]
  check(row, 'Skill 版本不可用', 404)
  const sorted = Object.fromEntries(
    Object.keys(row.files)
      .sort()
      .map((key) => [key, row.files[key]]),
  )
  check(sha(JSON.stringify(sorted)) === row.digest, '专业 Skill 版本校验失败', 409)
  return row as { files: Files; digest: string }
}
export function methodBody(files: Files) {
  return Object.keys(files)
    .filter((path) => /\.(md|txt|yaml|yml|json|toml)$/i.test(path))
    .sort()
    .map((path) => '## ' + path + '\n' + files[path])
    .join('\n\n')
}

async function methods(c: PoolClient, sid: number | null) {
  const rows = (
    await c.query(
      `SELECT h.sid,h.skill_key key,h.revision,h.version,v.description,v.digest
    FROM method_heads h LEFT JOIN method_versions v ON v.id=h.version WHERE h.sid IS NULL OR h.sid=$1`,
      [sid],
    )
  ).rows
  return [...new Set<string>(rows.map((r) => r.key))].sort().flatMap((key) => {
    const base = rows.find((r) => r.key === key && r.sid === null)
    const own = sid === null ? base : rows.find((r) => r.key === key && r.sid === sid)
    const selected = own?.version ? own : base
    if (!selected?.version) return []
    return [
      {
        key,
        description: selected.description as string,
        digest: selected.digest as string,
        version: selected.version as number,
        revision: Number(own?.revision ?? 0),
        defaultRevision: Number(base?.revision ?? 0),
        source: selected.sid === null ? 'platform' : 'system',
      },
    ]
  })
}

export async function resolveComposition(c: PoolClient, sid: number | null, stage: Stage) {
  await c.query('SELECT pg_advisory_xact_lock_shared(868604)')
  const rows = (
    await c.query('SELECT * FROM stage_compositions WHERE stage=$1 AND (sid IS NULL OR sid=$2)', [stage, sid])
  ).rows
  const base = rows.find((r) => r.sid === null)
  const own = sid === null ? base : rows.find((r) => r.sid === sid)
  const selected = own?.items != null ? own : base
  const available = await methods(c, sid)
  const items = ((selected?.items ?? []) as Item[]).map((x) => {
    const file = available.find((f) => f.key === x.key)
    check(file, '组合中的 Skill 不可用：' + x.key, 409)
    return { ...file, required: x.required }
  })
  return {
    revision: Number(own?.revision ?? 0),
    defaultRevision: Number(base?.revision ?? 0),
    source: selected?.sid != null ? 'system' : 'platform',
    items,
  }
}

export function installMethods(api: Router) {
  const router = express.Router({ mergeParams: true })
  api.use('/systems/:sid', router)
  api.use(router)
  type Handler = (c: PoolClient, scope: Scope, req: express.Request) => Promise<unknown>
  const handle =
    (write: boolean, fn: Handler): express.RequestHandler =>
    async (req, res) => {
      const sid = req.params.sid == null ? null : id.parse(req.params.sid)
      const result = await transaction(async (c) => {
        const scope = await access(c, res.locals.user.id, sid, write)
        if (write) await c.query('SELECT pg_advisory_xact_lock(868604)')
        return fn(c, scope, req)
      })
      if (Buffer.isBuffer(result))
        res
          .attachment(String(req.params.key) + '.zip')
          .type('application/zip')
          .send(result)
      else res.json(result)
    }
  const locate = async (c: PoolClient, sid: number | null, key: string) => {
    const entry = (await methods(c, sid)).find((x) => x.key === key)
    check(entry, 'Skill 不存在或不可见', 404)
    return entry
  }
  router.get(
    '/methods',
    handle(false, async (c, s) => ({
      executionEnabled: process.env.VIBE_COMPOSITIONS === '1',
      items: await methods(c, s.sid),
      admin: s.admin,
    })),
  )
  router.get(
    '/methods/:key',
    handle(false, async (c, s, req) => {
      const entry = await locate(c, s.sid, keySchema.parse(req.params.key))
      return { ...entry, ...(await readMethodVersion(c, entry.version)) }
    }),
  )
  router.get(
    '/methods/:key/export',
    handle(false, async (c, s, req) => {
      const entry = await locate(c, s.sid, keySchema.parse(req.params.key))
      const { files } = await readMethodVersion(c, entry.version)
      const zip = new ZipFile()
      const result = buffer(zip.outputStream as NodeJS.ReadableStream)
      for (const path of Object.keys(files).sort())
        zip.addBuffer(Buffer.from(files[path]), entry.key + '/' + path, {
          mtime: new Date(2000, 0, 1),
          mode: 0o100644,
        })
      zip.end()
      return result
    }),
  )
  async function writeHead(c: PoolClient, s: Scope, key: string, rev: number, version: number | null) {
    await c.query(
      `INSERT INTO method_heads(sid,skill_key,version,revision,actor) VALUES($1,$2,$3,$4,$5)
       ON CONFLICT(sid,skill_key) DO UPDATE SET version=excluded.version,revision=excluded.revision,actor=excluded.actor`,
      [s.sid, key, version, rev + 1, s.uid],
    )
    await validateAffected(c, s.sid)
    await audit(c, s.uid, s.sid, 'method.select', {
      key,
      version,
      revision: rev + 1,
    })
  }
  router.post(
    '/methods/:key/upload',
    express.raw({
      type: 'application/octet-stream',
      limit: '5mb',
      inflate: false,
    }),
    handle(true, async (c, s, req) => {
      const pack = await unpackMethod(req.body)
      const key = keySchema.parse(req.params.key)
      check(key === 'new' || key === pack.key, '名称与上传目标不符', 400)
      const expected = z.string().regex(/^\d+$/).transform(Number)
      const rev = expected.parse(req.query.revision),
        base = expected.parse(req.query.defaultRevision)
      const current = (await methods(c, s.sid)).find((x) => x.key === pack.key)
      check(
        (current?.revision ?? 0) === rev && (current?.defaultRevision ?? 0) === base,
        '版本已变化，请刷新',
        409,
      )
      await c.query(
        `INSERT INTO method_versions(sid,skill_key,description,digest,files,author) VALUES($1,$2,$3,$4,$5,$6)
      ON CONFLICT DO NOTHING`,
        [s.sid, pack.key, pack.description, pack.digest, pack.files, s.uid],
      )
      const version = (
        await c.query(
          'SELECT id FROM method_versions WHERE sid IS NOT DISTINCT FROM $1 AND skill_key=$2 AND digest=$3',
          [s.sid, pack.key, pack.digest],
        )
      ).rows[0].id
      await writeHead(c, s, pack.key, rev, version)
      return locate(c, s.sid, pack.key)
    }),
  )
  router.post(
    '/methods/:key/inherit',
    handle(true, async (c, s, req) => {
      const key = keySchema.parse(req.params.key),
        expected = change.parse(req.body)
      const current = await locate(c, s.sid, key)
      check(
        s.sid !== null && current.source === 'system' && current.defaultRevision > 0,
        '没有可继承的平台文件',
        409,
      )
      check(
        current.revision === expected.revision && current.defaultRevision === expected.defaultRevision,
        '版本已变化，请刷新',
        409,
      )
      await writeHead(c, s, key, current.revision, null)
      return locate(c, s.sid, key)
    }),
  )
  router.get(
    '/compositions/:stage',
    handle(false, async (c, s, req) => ({
      ...(await resolveComposition(c, s.sid, stages.parse(req.params.stage))),
      admin: s.admin,
    })),
  )
  const saveComposition = (inherit: boolean) =>
    handle(true, async (c, s, req) => {
      const stage = stages.parse(req.params.stage),
        expected = change.parse(req.body)
      const current = await resolveComposition(c, s.sid, stage)
      check(
        current.revision === expected.revision && current.defaultRevision === expected.defaultRevision,
        '配置已变化，请刷新',
        409,
      )
      check(!inherit || s.sid !== null, '平台不能恢复继承', 400)
      const items = inherit ? null : z.array(item).max(20).parse(req.body.items)
      if (items) {
        check(new Set(items.map((x) => x.key)).size === items.length, 'Skill 重复', 400)
        const available = await methods(c, s.sid)
        check(
          items.every((x) => available.some((f) => f.key === x.key)),
          '存在不可用或未授权 Skill',
          400,
        )
      }
      await c.query(
        `INSERT INTO stage_compositions(sid,stage,items,revision,actor) VALUES($1,$2,$3,$4,$5)
       ON CONFLICT(sid,stage) DO UPDATE SET items=excluded.items,revision=excluded.revision,actor=excluded.actor`,
        [s.sid, stage, items === null ? null : JSON.stringify(items), expected.revision + 1, s.uid],
      )
      await validateAffected(c, s.sid, stage)
      await audit(c, s.uid, s.sid, 'composition.select', {
        stage,
        items,
        revision: expected.revision + 1,
      })
      return { ...(await resolveComposition(c, s.sid, stage)), admin: s.admin }
    })
  router.post('/compositions/:stage', saveComposition(false))
  router.post('/compositions/:stage/inherit', saveComposition(true))
}
