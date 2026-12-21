import express, { type Router } from 'express'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { audit } from './administration.ts'
import { authorize, check, id, transaction } from './core.ts'
import {
  archive,
  defaults,
  inspectPack,
  previewPack,
  stageSnapshot,
  spec,
  stages,
  unpack,
  type Files,
  type Stage,
} from './skill-pack.ts'

export const stagePilot = process.env.VIBE_STAGE_PILOT === '1'
export const pilot = process.env.VIBE_REQUIREMENT_PILOT === '1'

type Scope = { sid: number | null; uid: number; admin: boolean }
type Pack = { stage: Stage; files: Files; digest: string }
const revision = z.number().int().nonnegative()
const conflict = '版本已变化，请刷新后比较差异'

async function saveVersion(c: PoolClient, sid: number | null, actor: number | null, pack: Pack) {
  const { stage, files, digest } = pack
  const { rows } = await c.query(
    'INSERT INTO skill_versions(sid,stage,author,files,digest) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id',
    [sid, stage, actor, files, digest],
  )
  if (rows.length) return rows[0].id as number
  const prior = await c.query(
    'SELECT id FROM skill_versions WHERE sid IS NOT DISTINCT FROM $1 AND stage=$2 AND digest=$3',
    [sid, stage, digest],
  )
  return prior.rows[0].id as number
}

// Called under the existing migration lock. An upgrade may add candidates, never change a selection.
export async function seedSkills(c: PoolClient, fresh: boolean) {
  for (const pack of await defaults()) {
    const version = await saveVersion(c, null, null, pack)
    if (fresh)
      await c.query(
        'INSERT INTO skill_selections(stage,revision,version) VALUES($1,1,$2) ON CONFLICT DO NOTHING',
        [pack.stage, version],
      )
  }
}

async function access(c: PoolClient, uid: number, sid: number | null, write: boolean): Promise<Scope> {
  if (sid !== null) {
    const system = await authorize(c, uid, sid, write ? 'admin' : undefined, write)
    check(system.enabled, '系统已停用')
    return { sid, uid, admin: system.roles.includes('admin') }
  }
  const {
    rows: [user],
  } = await c.query('SELECT root FROM users WHERE id=$1 AND enabled FOR SHARE', [uid])
  check(user && (!write || user.root))
  return { sid, uid, admin: user.root }
}

export async function catalog(c: PoolClient, scope: Scope) {
  const { sid, admin } = scope
  const { rows } = await c.query(
    `SELECT DISTINCT ON (stage,sid) stage,sid,version,revision FROM skill_selections
     WHERE sid IS NULL OR sid=$1 ORDER BY stage,sid,revision DESC`,
    [sid],
  )
  const config =
    sid === null ? null : (await c.query('SELECT managed_req,req_epoch FROM systems WHERE id=$1', [sid])).rows[0]
  const settings =
    sid === null
      ? []
      : (await c.query('SELECT stage,enabled,revision FROM skill_stage_settings WHERE sid=$1', [sid])).rows
  const items = stages.options.map((stage) => {
    const configStage = settings.find((i) => i.stage === stage)
    const base = rows.find((r) => r.stage === stage && r.sid === null)
    const selected = rows.find((r) => r.stage === stage && r.sid === sid)
    return {
      stage,
      name: spec[stage][0],
      defaultVersion: base?.version ?? null,
      defaultRevision: base?.revision ?? 0,
      version: selected?.version ?? base?.version ?? null,
      revision: selected?.revision ?? 0,
      custom: sid !== null && selected?.version != null,
      runtimeEnabled: stage === 'req' ? pilot && !!config?.managed_req : stagePilot && !!configStage?.enabled,
      ...(stage !== 'req' && config
        ? { runtimeAvailable: stagePilot, runtimeRevision: configStage?.revision ?? 0 }
        : {}),
      ...(stage === 'req' && config ? { runtimeAvailable: pilot, runtimeRevision: config.req_epoch } : {}),
    }
  })
  if (!admin) return { items, admin }
  const versions = await c.query(
    `SELECT id,stage,digest,created,author FROM skill_versions WHERE sid IS NOT DISTINCT FROM $1 ORDER BY id DESC`,
    [sid],
  )
  const drafts = await c.query(
    `SELECT id,stage,base,revision,updated,editor FROM skill_drafts
     WHERE sid IS NOT DISTINCT FROM $1 AND published IS NULL ORDER BY updated DESC`,
    [sid],
  )
  const history = await c.query(
    `SELECT stage,revision,version,actor,created FROM skill_selections
     WHERE sid IS NOT DISTINCT FROM $1 ORDER BY created DESC`,
    [sid],
  )
  return { items, admin, versions: versions.rows, drafts: drafts.rows, history: history.rows }
}

export async function version(c: PoolClient, scope: Scope, key: number) {
  const {
    rows: [row],
  } = await c.query(
    'SELECT id,sid,stage,files,digest FROM skill_versions WHERE id=$1 AND (sid IS NULL OR sid=$2)',
    [key, scope.sid],
  )
  check(row, '版本不存在或无权查看', 404)
  if (!scope.admin || row.sid !== scope.sid) {
    const { items } = await catalog(c, scope)
    check(
      items.some((item) => item.version === key || item.defaultVersion === key),
      '版本不存在或无权查看',
      404,
    )
  }
  return row as Pack & { id: number; sid: number | null }
}

// Keep saved drafts exportable even after repeated edits or a highly compressed external ZIP.
async function checkExport(stage: Stage, files: Files) {
  const bytes = await archive([{ stage, files }])
  check(bytes.length <= 5 * 1024 * 1024, '重新打包后超过 5 MB，请缩小文件', 400)
}

async function createDraft(c: PoolClient, scope: Scope, pack: Pack, base: number | null) {
  const { sid, uid } = scope
  await checkExport(pack.stage, pack.files)
  const {
    rows: [row],
  } = await c.query(
    'INSERT INTO skill_drafts(sid,stage,files,base,editor) VALUES($1,$2,$3,$4,$5) RETURNING id,revision,base',
    [sid, pack.stage, pack.files, base, uid],
  )
  await audit(c, uid, sid, 'skill.draft', { ...row, stage: pack.stage, digest: pack.digest })
  return { ...row, ...inspectPack(pack.stage, pack.files) }
}

export async function draft(c: PoolClient, scope: Scope, key: number, expected?: number) {
  check(scope.admin)
  const {
    rows: [row],
  } = await c.query(
    `SELECT id,stage,files,revision,base,published FROM skill_drafts WHERE id=$1 AND sid IS NOT DISTINCT FROM $2
     ${expected === undefined ? '' : 'FOR UPDATE'}`,
    [key, scope.sid],
  )
  check(row, '草稿不存在', 404)
  if (expected !== undefined) check(row.revision === expected && !row.published, conflict, 409)
  return row
}

export async function runtimeReady(c: PoolClient, key: number) {
  const {
    rows: [pack],
  } = await c.query("SELECT files FROM skill_versions WHERE id=$1 AND stage='req'", [key])
  check(
    pack && ['new', 'edit'].every((a) => previewPack('req', pack.files, a).trialSizeOk),
    '新建或编辑正文超过 64 KiB，无法启用',
    409,
  )
}

async function selectVersions(c: PoolClient, scope: Scope, input: unknown) {
  const changes = z
    .array(
      z.strictObject({ stage: stages, version: id.nullable(), revision, defaultRevision: revision.optional() }),
    )
    .min(1)
    .max(5)
    .parse(input)
  check(new Set(changes.map((x) => x.stage)).size === changes.length, '阶段重复', 400)
  const { sid, uid } = scope
  // Serialize a batch including "no prior row" and default restoration.
  await c.query('SELECT pg_advisory_xact_lock(868603)')
  const { items } = await catalog(c, scope)
  for (const change of changes) {
    const { stage, version: key } = change
    const current = items.find((i) => i.stage === stage)!
    check(current.revision === change.revision, conflict, 409)
    if (key === null) {
      check(sid !== null && current.defaultVersion, '平台默认版不可用', 409)
      check(current.defaultRevision === change.defaultRevision, '平台默认版已变化，请刷新后重新确认', 409)
    } else {
      const pack = await version(c, scope, key)
      check(pack.sid === sid && pack.stage === stage, '所选版本与系统或阶段不符', 400)
    }
    if (stage !== 'req' && (current.runtimeEnabled || (sid === null && stagePilot))) {
      const pack = (
        await c.query('SELECT files FROM skill_versions WHERE id=$1 AND stage=$2', [
          key ?? current.defaultVersion,
          stage,
        ])
      ).rows[0]
      check(pack, '版本不可用', 409)
      stageSnapshot(stage, pack.files)
      if (stage === 'test') stageSnapshot(stage, pack.files, true)
    }
    if (stage === 'req' && (current.runtimeEnabled || (sid === null && pilot)))
      await runtimeReady(c, key ?? current.defaultVersion)
    await c.query('INSERT INTO skill_selections(sid,stage,revision,version,actor) VALUES($1,$2,$3,$4,$5)', [
      sid,
      stage,
      current.revision + 1,
      key,
      uid,
    ])
    await audit(c, uid, sid, 'skill.select', {
      stage,
      before: current.version,
      selected: key,
      revision: current.revision + 1,
    })
  }
  return catalog(c, scope)
}

export function installSkills(api: Router) {
  // Explicit scope in the path. A client-supplied file or ZIP name never establishes ownership.
  const router = express.Router({ mergeParams: true })
  api.use(['/skills', '/systems/:sid/skills'], router)
  router.use((req, res, next) => {
    const params = req.params as Record<string, string>
    const sid = params.sid === undefined ? null : id.parse(params.sid)
    const uid = res.locals.user.id
    res.locals.scope = { sid, uid }
    next()
  })
  type Handler = (c: PoolClient, scope: Scope, req: express.Request) => Promise<unknown>
  const handle =
    (write: boolean, fn: Handler): express.RequestHandler =>
    async (req, res) => {
      const { sid, uid } = res.locals.scope
      const value = await transaction(async (c) => fn(c, await access(c, uid, sid, write), req))
      if (Buffer.isBuffer(value)) res.attachment('Vibe-Skills.zip').type('application/zip').send(value)
      else res.json(value)
    }
  router.get('/', handle(false, catalog))
  router.get(
    '/export',
    handle(false, async (c, s) => {
      const { items } = await catalog(c, s)
      const packs: Pack[] = []
      for (const item of items) {
        check(item.version, '请先选择全部五个阶段的版本', 409)
        packs.push(await version(c, s, item.version))
      }
      return archive(packs)
    }),
  )
  for (const kind of ['versions', 'drafts']) {
    router.get(
      ['/' + kind + '/:key', '/' + kind + '/:key/export', '/' + kind + '/:key/preview'],
      handle(false, async (c, s, req) => {
        const key = id.parse(req.params.key)
        const row = kind === 'versions' ? await version(c, s, key) : await draft(c, s, key)
        if (/\/export\/?$/.test(req.path)) return archive([row])
        if (/\/preview\/?$/.test(req.path)) {
          const runtime =
            row.stage === 'req' ? [] : row.stage === 'test' ? ['runtime', 'runtime-retest'] : ['runtime']
          const mode = req.query.action
          const result = previewPack(row.stage, row.files, runtime.includes(String(mode)) ? undefined : mode)
          const chosen = typeof mode === 'string' && runtime.includes(mode) ? mode : null
          return {
            id: row.id,
            revision: row.revision,
            ...result,
            ...(chosen && row.stage !== 'req'
              ? { ...stageSnapshot(row.stage, row.files, chosen === 'runtime-retest'), action: chosen }
              : {}),
            actions: [...result.actions, ...runtime],
          }
        }
        const summary = inspectPack(row.stage, row.files)
        const base = row.base
          ? (await c.query('SELECT files FROM skill_versions WHERE id=$1', [row.base])).rows[0].files
          : {}
        const changed =
          kind === 'versions'
            ? []
            : [...new Set([...Object.keys(base), ...Object.keys(row.files)])]
                .filter((p) => base[p] !== row.files[p])
                .sort()
        return { ...row, ...summary, changed }
      }),
    )
  }
  router.post(
    '/drafts',
    handle(true, async (c, s, req) => {
      const pack = await version(c, s, id.parse(req.body?.version))
      return createDraft(c, s, pack, pack.id)
    }),
  )
  router.post(
    '/upload/:stage',
    express.raw({ type: 'application/octet-stream', limit: '5mb', inflate: false }),
    handle(true, async (c, s, req) => {
      const stage = stages.parse(req.params.stage)
      const expected = z.string().regex(/^\d+$/).transform(Number)
      const rev = expected.parse(req.query.revision)
      const base = expected.parse(req.query.defaultRevision)
      const [pack] = await unpack(req.body, stage)
      check(!pack.issues.length, pack.issues.join('，'), 400)
      await c.query('SELECT pg_advisory_xact_lock(868603)')
      const current = (await catalog(c, s)).items.find(item => item.stage === stage)!
      check(current.revision === rev && (current.custom || current.defaultRevision === base), conflict, 409)
      const version = await saveVersion(c, s.sid, s.uid, pack)
      if (version !== current.version) {
        await selectVersions(c, s, [{ stage, version, revision: rev }])
        await audit(c, s.uid, s.sid, 'skill.publish', { stage, version, digest: pack.digest })
      }
      return { stage, version }
    }),
  )
  router.post(
    ['/import', '/import/:stage'],
    express.raw({ type: 'application/octet-stream', limit: '25mb', inflate: false }),
    handle(true, async (c, s, req) => {
      const target = stages.optional().parse(req.params.stage)
      const packs = await unpack(req.body, target)
      const { items } = await catalog(c, s)
      const drafts = []
      for (const pack of packs)
        drafts.push(await createDraft(c, s, pack, items.find((i) => i.stage === pack.stage)!.version))
      return { drafts }
    }),
  )
  router.post(
    '/drafts/:key/edit',
    handle(true, async (c, s, req) => {
      const input = z
        .strictObject({ revision, changes: z.record(z.string(), z.string().nullable()) })
        .parse(req.body)
      const row = await draft(c, s, id.parse(req.params.key), input.revision)
      const files: Files = Object.assign(Object.create(null), row.files)
      for (const [path, value] of Object.entries(input.changes)) {
        if (value === null) delete files[path]
        else files[path] = value
      }
      const summary = inspectPack(row.stage, files)
      await checkExport(row.stage, files)
      const {
        rows: [saved],
      } = await c.query(
        'UPDATE skill_drafts SET files=$1,revision=revision+1,editor=$2,updated=now() WHERE id=$3 RETURNING id,revision',
        [files, s.uid, row.id],
      )
      await audit(c, s.uid, s.sid, 'skill.edit', { ...saved, digest: summary.digest })
      return { ...saved, ...summary }
    }),
  )
  router.post(
    '/drafts/:key/publish',
    handle(true, async (c, s, req) => {
      const row = await draft(c, s, id.parse(req.params.key), revision.parse(req.body?.revision))
      const pack = inspectPack(row.stage, row.files)
      check(!pack.issues.length, pack.issues.join('，'), 400)
      const key = await saveVersion(c, s.sid, s.uid, { ...pack, files: row.files })
      await c.query('UPDATE skill_drafts SET published=$1 WHERE id=$2', [key, row.id])
      await audit(c, s.uid, s.sid, 'skill.publish', {
        draft: row.id,
        version: key,
        stage: row.stage,
        digest: pack.digest,
      })
      return { version: key, stage: row.stage, digest: pack.digest }
    }),
  )
  router.post(
    '/select',
    handle(true, async (c, s, req) => selectVersions(c, s, req.body?.changes)),
  )
}
