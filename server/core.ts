import pg from 'pg'
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { z } from 'zod'

export const home = resolve(process.env.VIBE_HOME || '.local')
export const db = new pg.Pool({ host: resolve(home, 'socket'), user: 'vibe', database: 'vibe', port: 56710 })
export const roles = z.enum(['admin', 'req', 'design', 'dev', 'test'])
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
  await db.query(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'))
  if (!(await db.query('SELECT 1 FROM users LIMIT 1')).rowCount) {
    const secret = randomBytes(15).toString('base64url')
    await writeFile(resolve(home, 'access.txt'), 'Vibe 本地管理员\n账号 admin\n密码 ' + secret + '\n', {
      mode: 0o600,
      flag: 'wx',
    })
    await db.query("INSERT INTO users(username,name,hash,root) VALUES ('admin','管理员',$1,true)", [
      await password(secret),
    ])
  }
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
export async function authorize(c: pg.PoolClient, uid: number, sid: number, role?: string, write = false) {
  const {
    rows: [s],
  } = await c.query(
    `SELECT s.*,m.roles FROM systems s JOIN members m ON m.sid=s.id
    JOIN users u ON u.id=m.uid WHERE s.id=$1 AND u.id=$2 AND u.enabled
    ${write ? 'FOR UPDATE OF s FOR SHARE OF m,u' : ''}`,
    [sid, uid],
  )
  check(s && (s.enabled || (role === 'admin' && s.roles.includes('admin'))), '系统不可用或没有访问权限', 403)
  if (role) check(s.roles.includes(role))
  return s
}
