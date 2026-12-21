import pg from 'pg'
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { z } from 'zod'
import { localSocket } from './local-postgres.ts'

export const analysisEnabled = (process.env.VIBE_ANALYSIS ?? '1') === '1'
export const home = resolve(process.env.VIBE_HOME || '.local')
export const db = new pg.Pool(
  process.env.VIBE_DATABASE_URL
    ? { connectionString: process.env.VIBE_DATABASE_URL }
    : { host: localSocket(home), user: 'vibe', database: 'vibe', port: 56710 },
)
export const username = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9_.-]{2,40}$/)
export const secret = z.string().min(8).max(128)
export const roles = z.enum(['admin', 'req', 'design', 'dev', 'test'])
// Only the trusted account flag grants global access. A local admin role never does.
export const effectiveRoles = `CASE WHEN u.root THEN ARRAY['${roles.options.join("','")}']::text[] ELSE m.roles END`
export async function eligibleOwner(c: pg.PoolClient, sid: number, uid: number, role: string) {
  const result = await c.query(
    `SELECT 1 FROM users u WHERE u.id=$2 AND u.enabled AND
      (u.root OR EXISTS (SELECT 1 FROM members WHERE sid=$1 AND uid=u.id AND $3=ANY(roles) FOR SHARE))
      FOR SHARE OF u`,
    [sid, uid, role],
  )
  return !!result.rowCount
}
export const id = z.coerce.number().int().positive()
export const text = z.string().trim().min(1).max(180)
export class Problem extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}
export function check(ok: unknown, message = '没有操作权限', status = 403): asserts ok {
  if (!ok) throw new Problem(status, message)
}
const derive = promisify(scrypt)
export async function password(raw: string, salt = randomBytes(16).toString('hex')) {
  const key = (await derive(raw, salt, 64)) as Buffer
  return salt + ':' + key.toString('hex')
}
export async function matches(raw: string, hash: string) {
  const expected = await password(raw, hash.split(':')[0])
  return timingSafeEqual(Buffer.from(expected), Buffer.from(hash))
}
export async function setup() {
  await transaction(async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(868601)')
    await c.query(`CREATE TABLE IF NOT EXISTS schema_migrations
      (name text PRIMARY KEY, checksum text NOT NULL, applied timestamptz NOT NULL DEFAULT now())`)
    const directory = new URL('./migrations/', import.meta.url)
    for (const name of (await readdir(directory)).filter((file) => /^\d+-.+\.sql$/.test(file)).sort()) {
      const sql = await readFile(new URL(name, directory), 'utf8')
      const checksum = createHash('sha256').update(sql).digest('hex')
      const {
        rows: [existing],
      } = await c.query('SELECT checksum FROM schema_migrations WHERE name=$1', [name])
      if (existing) {
        if (existing.checksum !== checksum) throw new Error('Migration checksum mismatch: ' + name)
        continue
      }
      await c.query(sql)
      await c.query('INSERT INTO schema_migrations(name,checksum) VALUES($1,$2)', [name, checksum])
    }
    const existing = (await c.query('SELECT 1 FROM users LIMIT 1')).rowCount
    const { seedSkills } = await import('./skills.ts')
    await seedSkills(c, !existing)
    if (existing) return
    const login = process.env.VIBE_ADMIN_USERNAME ?? 'admin'
    if (!username.safeParse(login).success || login !== login.trim())
      throw new Error('Invalid VIBE_ADMIN_USERNAME (expected 2-40 letters, digits, dots, underscores or hyphens)')
    const configured = process.env.VIBE_ADMIN_PASSWORD
    if (configured && (!secret.safeParse(configured).success || !configured.trim()))
      throw new Error('Invalid VIBE_ADMIN_PASSWORD (expected 8-128 characters, not all whitespace)')
    const initial = configured || await randomAdministratorPassword(login)
    await c.query("INSERT INTO users(username,name,hash,root) VALUES ($1,'管理员',$2,true)", [
      login,
      await password(initial),
    ])
  })
}

// Only generated credentials are written to disk. A retry may find the file before the DB commits.
async function randomAdministratorPassword(login: string) {
  const path = resolve(home, 'access.txt')
  const access = await readFile(path, 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (access !== null) {
    const initial = access.match(/^密码 ([A-Za-z0-9_-]{20})$/m)?.[1]
    if (!initial || access.match(/^账号 (.+)$/m)?.[1] !== login)
      throw new Error('Invalid or mismatched initial administrator file')
    return initial
  }
  const initial = randomBytes(15).toString('base64url')
  await writeFile(path, 'Vibe 本地管理员\n账号 ' + login + '\n密码 ' + initial + '\n', {
    mode: 0o600,
    flag: 'wx',
  })
  return initial
}
export async function transaction<T>(fn: (c: pg.PoolClient) => Promise<T>) {
  const c = await db.connect()
  try {
    await c.query('BEGIN')
    const data = await fn(c)
    await c.query('COMMIT')
    return data
  } catch (e) {
    await c.query('ROLLBACK')
    throw e
  } finally {
    c.release()
  }
}
export async function authorize(
  c: pg.PoolClient | pg.Client | pg.Pool,
  uid: number,
  sid: number,
  role?: string,
  write = false,
) {
  const {
    rows: [s],
  } = await c.query(
    `SELECT s.*,u.root,${effectiveRoles} AS roles FROM systems s JOIN users u ON u.id=$2
    LEFT JOIN LATERAL (
      SELECT roles FROM members WHERE sid=s.id AND uid=u.id ${write ? 'FOR SHARE' : ''}
    ) m ON true
    WHERE s.id=$1 AND u.enabled AND (u.root OR m.roles IS NOT NULL)
    ${write ? 'FOR UPDATE OF s FOR SHARE OF u' : ''}`,
    [sid, uid],
  )
  check(s && (s.enabled || (role === 'admin' && s.roles.includes('admin'))), '系统不可用或没有访问权限', 403)
  if (role) check(s.roles.includes(role))
  return s
}
