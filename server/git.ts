import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import type { PoolClient } from 'pg'
import { check, home } from './core.ts'
import { resetGraph } from './graphs.ts'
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
  operation: z.literal('add').optional(),
  name: z.string().trim().max(80).optional(),
  source: z.string().trim().max(1000),
  branch: z.string().trim().max(160),
})
function validSource(source: string) {
  const url = URL.parse(source)
  return (
    (url?.protocol === 'https:' || url?.protocol === 'http:') &&
    url.pathname !== '/' &&
    !url.username &&
    !url.password &&
    !/[?#\\\s\x00-\x1f]/.test(source) &&
    /^https?:\/\/[^/@]+\//i.test(source) &&
    !url.pathname.includes('%00')
  )
}
export function publicRepo(repo: Record<string, string> | null) {
  if (!repo?.source || !validSource(repo.source) || !repo.bindingId) return null
  const { source, branch, bindingId, updated } = repo
  return { source, branch, bindingId, updated, ...(repo.name ? { name: repo.name } : {}) }
}

type Binding = NonNullable<ReturnType<typeof publicRepo>>

// Keep the primary binding at the original JSONB path for existing clients and scopes.
export function publicRepos(raw: Record<string, string> | null): Binding[] {
  const primary = publicRepo(raw)
  if (!primary) return []
  const others = Array.isArray(raw?.additional) ? raw.additional : []
  return [primary, ...others.map(publicRepo).filter((r): r is Binding => !!r)]
}

const change = z.union([
  binding,
  binding.extend({ operation: z.literal('replace'), bindingId: z.uuid() }),
  z.strictObject({ operation: z.literal('remove'), bindingId: z.uuid() }),
  z.strictObject({ operation: z.literal('primary'), bindingId: z.uuid() }),
])

export async function bind(
  c: PoolClient,
  sid: number,
  uid: number,
  raw: Record<string, string> | null,
  input: unknown,
) {
  const value = change.parse(input)
  const repos = publicRepos(raw)
  const original = repos.map(r => r.bindingId).sort()
  const primary = repos[0]
  const index = value.operation === 'add' ? repos.length :
    'bindingId' in value ? repos.findIndex(r => r.bindingId === value.bindingId) : 0
  check(index >= 0, '仓库配置已变更，请刷新', 409)
  const previous = repos[index]
  async function save(action: string, repo: Binding) {
    const [first, ...additional] = repos
    await c.query('UPDATE systems SET repo=$1 WHERE id=$2', [
      first ? { ...first, additional } : null, sid,
    ])
    if (primary?.bindingId !== first?.bindingId) {
      await c.query(
        `UPDATE systems SET
          analysis_dirs=ARRAY(SELECT jsonb_array_elements_text(repository_scopes->$2::text->'directories')),
          analysis_cloud=coalesce(jsonb_array_length(repository_scopes->$2::text->'directories')>0,false),
          design_cloud=coalesce((repository_scopes->$2::text->>'design')::boolean,false),
          development_cloud=coalesce((repository_scopes->$2::text->>'development')::boolean,false)
         WHERE id=$1`,
        [sid, first?.bindingId ?? null],
      )
    }
    if (original.join() !== repos.map(r => r.bindingId).sort().join()) {
      if (previous) await c.query('UPDATE systems SET repository_scopes=repository_scopes - $2::text WHERE id=$1', [sid, previous.bindingId])
      await resetGraph(c, sid)
    }
    await audit(c, uid, sid, 'repository.' + action, { bindingId: repo.bindingId, branch: repo.branch })
    return repo
  }
  if (value.operation === 'remove') {
    check(index !== 0 || repos.length === 1, '请先指定其他仓库为主仓库', 409)
    repos.splice(index, 1)
    return save('remove', previous)
  }
  if (value.operation === 'primary') {
    repos.unshift(...repos.splice(index, 1))
    return save('primary', previous)
  }
  check(validSource(value.source), '请使用不含账号、密码或查询参数的 HTTP 或 HTTPS 仓库地址', 422)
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
  check(!repos.some((r, i) => i !== index && r.source === source && r.branch === branch),
    '该仓库和分支已绑定', 409)
  const name = value.name ?? previous?.name
  if (previous?.source === source && previous.branch === branch) {
    if ((name || '') === (previous.name || '')) return previous
    repos[index] = { ...previous, name: name || undefined }
    return save('rename', repos[index])
  }
  const repo = { source, branch, ...(name ? { name } : {}), bindingId: randomUUID(), updated: new Date().toISOString() }
  await c.query('INSERT INTO git_bindings(id,sid,uid,source,branch,created) VALUES($1,$2,$3,$4,$5,$6)', [
    repo.bindingId,
    sid,
    uid,
    source,
    branch,
    repo.updated,
  ])
  repos[index] = repo
  return save('bind', repo)
}
