import type { GitAction } from './evidence.ts'
import type { Repo } from './git.ts'
export function inspectSnapshot(
  cwd: string,
  repo: Repo,
  action: GitAction,
  directories: readonly string[],
  signal?: AbortSignal,
): Promise<{
  files: string[]
  sha: string
  branch: string
  updated: string
  status: 'partial' | 'unverified'
  summary: string
  evidence: {
    id: string
    path: string
    from: number
    to: number
    kind: 'test' | 'reference' | 'implementation'
    content: string
  }[]
}>
