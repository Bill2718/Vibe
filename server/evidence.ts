import { inspectSnapshot } from './snapshot.mjs'
import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { check, home, Problem } from './core.ts'
import { directory, type Repo } from './git.ts'

const shaPattern = /^[0-9a-f]{40}$/
export type GitAction = { terms: string[] } | { path: string; from: number } | null

export async function inspectRepository(
  repo: Repo,
  action: GitAction,
  directories: readonly string[],
  signal?: AbortSignal,
) {
  check(shaPattern.test(repo.sha) && /^[0-9a-f-]{36}$/.test(repo.dir), '本地 Git 绑定无效', 409)
  const root = await realpath(join(home, 'repos')).catch(() => null)
  const cwd = await realpath(directory(repo)).catch(() => null)
  check(root && cwd === join(root, repo.dir), '找不到系统绑定的本地 Git 副本', 409)
  try {
    return await inspectSnapshot(cwd, repo, action, directories, signal)
  } catch (error) {
    if (error instanceof Error && 'status' in error && typeof error.status === 'number')
      throw new Problem(error.status, error.message)
    throw error
  }
}
