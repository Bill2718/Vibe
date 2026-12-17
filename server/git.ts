import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import type { PoolClient } from 'pg'
import { check, home } from './core.ts'
import {resetGraph} from './graphs.ts'
import { audit } from './administration.ts'

// Historical evidence readers only. A current binding never points at server files.
export type Repo = {
  source: string
  branch: string
  dir: string
  sha: string
  updated: string
  bindingId?: string
}
export function directory(repo: Pick<Repo, 'dir'>) {
  return join(home, 'repos', repo.dir)
}

const binding = z.strictObject({
  source: z.string().trim().max(1000),
  branch: z.string().trim().max(160),
})
function validSource(source: string) {
  const url = URL.parse(source)
  return (
    url?.protocol === 'https:' &&
    url.pathname !== '/' &&
    !url.username &&
    !url.password &&
    !/[?#\\\s\x00-\x1f]/.test(source) &&
    /^https:\/\/[^/@]+\//i.test(source) &&
    !url.pathname.includes('%00')
  )
}
export function publicRepo(repo: Record<string, string> | null) {
  if (!repo?.source || !validSource(repo.source) || !repo.bindingId) return null
  const { source, branch, bindingId, updated } = repo
  return { source, branch, bindingId, updated }
}

export async function bind(
  c: PoolClient,
  sid: number,
  uid: number,
  previous: ReturnType<typeof publicRepo>,
  input: unknown,
) {
  const value = binding.parse(input)
  check(validSource(value.source), '请使用不含账号、密码或查询参数的 HTTPS 仓库地址', 422)
  const source = new URL(value.source).href
  const { branch } = value
  check(
    /^[a-zA-Z0-9_][\w./-]*$/.test(branch) &&
      branch !== 'HEAD' &&
      !branch.includes('..') &&
      !branch.endsWith('.') &&
      branch.split('/').every((part) => part && !part.startsWith('.') && !part.endsWith('.lock')),
    '分支名格式无效',
    422,
  )
  if (previous?.source === source && previous.branch === branch) return previous
  const repo = { source, branch, bindingId: randomUUID(), updated: new Date().toISOString() }
  await c.query('INSERT INTO git_bindings(id,sid,uid,source,branch,created) VALUES($1,$2,$3,$4,$5,$6)', [
    repo.bindingId,
    sid,
    uid,
    source,
    branch,
    repo.updated,
  ])
  await c.query(
    `UPDATE systems SET repo=$1,analysis_dirs='{}',analysis_cloud=false,design_cloud=false,development_cloud=false WHERE id=$2`,
    [repo, sid],
  )
  await resetGraph(c,sid)
  await audit(c, uid, sid, 'repository.bind', { bindingId: repo.bindingId, branch })
  return repo
}
