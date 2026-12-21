import { lstatSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// Independent local tools do not inherit the launcher's PGHOST. The fifth
// line of postmaster.pid identifies the running database's socket directory.
export function localSocket(home: string): string {
  const usual = resolve(home, 'socket')
  let path: string | undefined
  try {
    path = readFileSync(resolve(home, 'postgres/postmaster.pid'), 'utf8').split('\n')[4]
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return usual
    throw error
  }
  if (!path || !/^\/tmp\/vibe-pg\.[a-zA-Z0-9]{8}$/.test(path)) return usual
  const dir = lstatSync(path)
  if (!dir.isDirectory() || dir.uid !== process.getuid?.() || (dir.mode & 0o077) !== 0) {
    throw new Error('本机 PostgreSQL 通信目录应由当前用户独占')
  }
  return path
}
