import { randomUUID } from 'node:crypto'
import type express from 'express'
import { mkdir, open, rm, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { authorize, check, db, id, transaction, home } from './core.ts'
import type { AttachmentRef } from './blocknote.ts'

const directory = join(home, 'attachments')
const limit = 100 * 1024 * 1024
const stage = z.enum(['req', 'design', 'devDesign', 'test'])
const filename = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine(
    (name) => !/[\\/\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(name) && name !== '.' && name !== '..',
  )
const binary = 'application/octet-stream'
// Only these raster formats are displayed inline. Never trust the client's
// extension or content type to serve active content on the workbench origin.
function imageType(b: Buffer) {
  if (
    b.length >= 33 &&
    b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
    b.toString('latin1', 12, 16) === 'IHDR'
  )
    return 'image/png'
  if (b.length >= 12 && b[0] === 255 && b[1] === 216 && b[2] === 255) return 'image/jpeg'
  if (b.length >= 13 && ['GIF87a', 'GIF89a'].includes(b.toString('latin1', 0, 6))) return 'image/gif'
  if (b.length >= 20 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP')
    return 'image/webp'
  return binary
}
const fresh = "created > now() - interval '24 hours'"
async function removeFiles(rows: { id: string }[]) {
  for (const row of rows) await rm(join(directory, row.id), { force: true })
}

export async function purgeUploads(startup = false) {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const { rows } = await db.query(
    'DELETE FROM attachments WHERE first_record IS NULL AND NOT (' + fresh + ') RETURNING id',
  )
  await removeFiles(rows)
  // A process interrupted during streaming can leave a partial file with no row.
  if (startup) {
    const stored = new Set((await db.query('SELECT id FROM attachments')).rows.map((r) => r.id))
    for (const key of await readdir(directory)) {
      if (!z.uuid().safeParse(key).success || stored.has(key)) continue
      const file = join(directory, key)
      if ((await stat(file)).mtimeMs < Date.now() - 86400000) await rm(file, { force: true })
    }
  }
}

async function receive(req: express.Request, path: string) {
  const file = await open(path, 'wx', 0o600)
  const header = Buffer.alloc(33)
  let size = 0
  try {
    // The host proxies chunked uploads. Count the bytes actually received.
    for await (const chunk of req) {
      if (size < header.length) chunk.copy(header, size)
      size += chunk.length
      check(size <= limit, '单个文件不能超过 100 MB', 413)
      await file.writeFile(chunk)
    }
    check(size > 0, '不能上传空文件', 400)
    return { size, mime: imageType(header.subarray(0, size)) }
  } finally {
    await file.close()
  }
}

export function installAttachments(api: express.Router) {
  api.post('/systems/:sid/uploads/:kind', async (req, res) => {
    const sid = id.parse(req.params.sid),
      kind = stage.parse(req.params.kind),
      uid = res.locals.user.id
    check(req.is(binary), '请上传文件', 400)
    const name = filename.parse(req.query.name)
    const role = kind === 'devDesign' ? 'dev' : kind
    await transaction((c) => authorize(c, uid, sid, role))
    const key = randomUUID(),
      path = join(directory, key)
    let mime: string
    try {
      const received = await receive(req, path)
      mime = received.mime
      await transaction(async (c) => {
        await authorize(c, uid, sid, role, true)
        await c.query(
          'INSERT INTO attachments(id,sid,uid,kind,name,mime,size) VALUES($1,$2,$3,$4,$5,$6,$7)',
          [key, sid, uid, kind, name, mime, received.size],
        )
      })
    } catch (err) {
      await rm(path, { force: true })
      throw err
    }
    res.json({
      id: key,
      name,
      type: mime === binary ? 'file' : 'image',
      url: '/vibe/api/systems/' + sid + '/files/' + key,
    })
  })
  api.post('/systems/:sid/discard', async (req, res) => {
    const ids = z.array(z.uuid()).max(1000).parse(req.body.ids)
    const { rows } = await db.query(
      'DELETE FROM attachments WHERE sid=$1 AND uid=$2 AND id=ANY($3::uuid[]) AND first_record IS NULL RETURNING id',
      [id.parse(req.params.sid), res.locals.user.id, ids],
    )
    await removeFiles(rows)
    res.json({ ok: true })
  })
  api.get('/systems/:sid/files/:key', async (req, res) => {
    const sid = id.parse(req.params.sid),
      uid = res.locals.user.id
    const row = await transaction(async (c) => {
      await authorize(c, uid, sid)
      const {
        rows: [file],
      } = await c.query(
        `SELECT id,name,mime FROM attachments WHERE sid=$1 AND id=$2
          AND (first_record IS NOT NULL OR (uid=$3 AND ${fresh}))`,
        [sid, z.uuid().parse(req.params.key), uid],
      )
      check(file, '文件不存在或已过期', 404)
      return file
    })
    res.set('Content-Security-Policy', "default-src 'none'; sandbox")
    res.set('Cross-Origin-Resource-Policy', 'same-origin')
    if (row.mime === binary || req.query.download === '1') res.attachment(row.name)
    res.type(row.mime).sendFile(row.id, { root: directory, cacheControl: false, acceptRanges: false })
  })
}

// Called inside the same transaction as the new revision. A pending upload
// cannot be claimed by a different author or from another system or stage.
export async function publishFiles(
  c: PoolClient,
  sid: number,
  uid: number,
  kind: string,
  record: number,
  refs: AttachmentRef[],
) {
  if (!refs.length) return
  const ids = [...new Set(refs.map((r) => r.id))]
  const { rows } = await c.query(
    `SELECT id,mime FROM attachments WHERE sid=$1 AND id=ANY($2::uuid[])
     AND (first_record IS NOT NULL OR (uid=$3 AND kind=$4 AND ${fresh})) ORDER BY id FOR UPDATE`,
    [sid, ids, uid, kind],
  )
  const files = new Map(rows.map((f) => [f.id, f.mime]))
  for (const ref of refs) {
    check(
      ref.sid === sid && files.has(ref.id) && (ref.type === 'file' || files.get(ref.id) !== binary),
      '图片或附件不可用，请重新上传',
      400,
    )
  }
  await c.query(
    'INSERT INTO record_attachments(sid,record,attachment) SELECT $1,$2,unnest($3::uuid[])',
    [sid, record, ids],
  )
  await c.query('UPDATE attachments SET first_record=$1 WHERE id=ANY($2::uuid[]) AND first_record IS NULL', [
    record,
    ids,
  ])
}
