import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { template } from '../editor/templates.js'
import { inspectSnapshot } from '../server/snapshot.mjs'
import { operate } from './local-git.mjs'

const skill = ['SKILL.md', 'session.md']
  .map((file) => readFileSync(new URL('./skills/vibe-design/' + file, import.meta.url), 'utf8'))
  .join('\n')
const ensure = (condition, message) => {
  if (!condition) throw Error(message)
}
const prefix = (t) => 'systems/' + t.sid + '/'
const fields = ['business', 'technical', 'ui', 'tasks', 'verify']
const string = { type: 'string' }
export const designFields = {
  ...Object.fromEntries(fields.map((name) => [name, string])),
  terms: { type: 'array', items: string },
  path: string,
  from: { type: 'integer' },
}
export function designDraft(t, args, patch) {
  if (t.content) {
    ensure(args.action === 'edit' && args.changes?.length, '请通过 changes 修改指定的原文')
    return patch(t.content, { action: 'edit', changes: args.changes })
  }
  ensure(
    args.action === 'draft' && fields.every((key) => typeof args[key] === 'string' && args[key].trim()),
    '请填写五章方案',
  )
  return {
    doc: {
      type: 'blocknote',
      version: 1,
      blocks: template('design', Object.fromEntries(fields.map((key) => [key, args[key]]))),
    },
  }
}

export async function localCopy(t, home, prepare = false) {
  const repo = t.system.repo
  const copy = await operate({
    target: new URL(t.origin),
    session: t.cookie,
    user: String(t.uid),
    home,
    sid: t.sid,
    action: prepare ? 'download' : 'status',
    body: { bindingId: repo.bindingId },
  })
  if (!copy.path) return null
  ensure(copy.branch === repo.branch, '本地 Git 分支不符，请先检查本机副本')
  const root = await realpath(join(home, 'repos'))
  ensure((await realpath(copy.path)).startsWith(root + sep), '本机副本路径无效')
  return copy
}
async function checkScope(t, call) {
  const scope = await call(t, prefix(t) + 'design-session')
  ensure(
    scope.bindingId === (t.system.repo?.bindingId ?? null) && (!t.scope || scope.scope === t.scope.scope),
    '方案代码授权或仓库已变化，请重新进入',
  )
  return scope
}
export async function authorizeDesign(t, call, home) {
  const { records } = await call(t, prefix(t) + 'board/requirements/' + t.num)
  const latest = records.find((r) => r.kind === 'design')
  const current = records.find((r) => r.kind === 'req')
  ensure(current, '未找到需求')
  if (t.record === undefined) t.record = latest?.id ?? null
  if (!t.pending) ensure((latest?.id ?? null) === t.record, '方案已更新，请从最新版重新进入')
  if (t.version) t.parent = records.find((r) => r.kind === 'req' && r.version === t.version)?.id
  else if (t.parent === undefined) t.parent = latest?.parent ?? current.id
  const selected = records.find((r) => r.kind === 'req' && r.id === t.parent)
  ensure(selected, '请选择当前需求的有效版本')
  t.base = latest?.version ?? 0
  t.reqVersion = selected.version
  t.latestVersion = current.version
  t.oldParent = latest?.parent !== t.parent ? latest?.parent : undefined
  const scope = await checkScope(t, call)
  if (!t.scope) {
    t.scope = scope
    t.references = []
    t.budget = 48000
    if (scope.directories.length && !t.withoutGit) t.copy = await localCopy(t, home, t.prepareCopy)
  } else if (t.copy && !t.pending) {
    const copy = await localCopy(t, home)
    ensure(copy?.sha === t.copy.sha, '本机提交已变化，请从工作台重新进入并核对方案')
  }
}
export async function loadDesign(t, call, preview) {
  async function load(id, kind) {
    const { content } = await call(t, prefix(t) + 'board/records/' + id)
    return { title: content.title, doc: { type: 'blocknote', version: 1, blocks: template(kind, content) } }
  }
  const req = await load(t.parent, 'req')
  t.requirement = preview(req)
  t.requirementTitle = req.title
  if (t.record) t.content = { doc: (await load(t.record, 'design')).doc }
  if (t.oldParent) t.previous = preview(await load(t.oldParent, 'req'))
}

function keywords(text) {
  const tokens = text.match(/[a-zA-Z][a-zA-Z0-9_.-]{2,60}|[\u4e00-\u9fff]{2,}/g) ?? []
  return [
    ...new Set(
      tokens.flatMap((word) =>
        /^[a-z]/i.test(word)
          ? [word]
          : Array.from({ length: Math.min(word.length - 1, 8) }, (_, i) => word.slice(i, i + 2)),
      ),
    ),
  ].slice(0, 16)
}
async function investigate(t, action, call, signal) {
  ensure(t.copy && t.budget > 0 && t.references.length < 65, '代码未授权、未下载或已达本轮检索上限')
  const snapshot = await inspectSnapshot(t.copy.path, t.copy, action, t.scope.directories, signal)
  await checkScope(t, call)
  const evidence = []
  for (const { path, from, content, kind } of snapshot.evidence) {
    if (!t.budget) break
    const text = content.slice(0, t.budget)
    t.budget -= text.length
    const to = from + text.split('\n').length - 1
    if (!t.references.some((r) => r.path === path && r.from === from && r.to === to))
      t.references.push({ path, from, to })
    evidence.push({ path, from, to, kind, content: text })
  }
  return { branch: t.copy.branch, sha: t.copy.sha, files: snapshot.files, evidence }
}
export function checkDesignProvider(t, exec) {
  if (!t.copy) return
  const provider = exec.agent.session.requestHeader?.()?.config?.provider ?? exec.agent.options?.provider
  ensure(provider === 'deepseek-official', '代码授权仅适用于官方 DeepSeek，请切换模型后重试')
}
export async function designContext(t, args, exec, call, preview, label) {
  let git = {
    reason: t.withoutGit
      ? '本人选择仅按需求'
      : !t.scope.directories.length
        ? '未绑定仓库或未授权方案分析'
        : '此设备尚未下载个人副本',
  }
  if (t.copy) {
    if (args.action === 'investigate') {
      const { terms, path, from = 1 } = args
      if (path)
        ensure(typeof path === 'string' && Number.isSafeInteger(from) && from > 0, '请提供有效文件位置')
      else
        ensure(
          Array.isArray(terms) &&
            terms.length > 0 &&
            terms.length <= 16 &&
            terms.every((x) => typeof x === 'string' && x.trim() && x.length < 100 && !/[\0\r\n]/.test(x)),
          '请给出有效搜索词',
        )
      return JSON.stringify(await investigate(t, path ? { path, from } : { terms }, call, exec.signal))
    }
    if (!t.snapshot) t.snapshot = await investigate(t, { terms: keywords(t.requirement) }, call, exec.signal)
    git = t.snapshot
  }
  if (t.system.knowledgeRevision && !t.knowledge) {
    const query = (t.requirementTitle.match(/[\p{Script=Han}]{2,}/gu) || []).join(' ').slice(0, 50)
    const requestId = randomUUID()
    const revision = t.system.knowledgeRevision
    const result = await call(t, prefix(t) + 'knowledge/search', {
      stage: 'design', parent:t.parent, base:t.base, num:t.num, revision, requestId,
      query: (query || '业务规则') + ' 设计规范', model:true,
    })
    t.knowledge = { ...result, requestId, revision, parent:t.parent }
  }
  t.loaded = true
  return JSON.stringify({
    skill,
    system: t.system.name,
    description: t.system.description,
    number: label(t),
    requirement: t.requirement,
    knowledge: t.knowledge && { status:t.knowledge.status, hits:t.knowledge.hits, prior:t.knowledge.prior },
    requirementVersion: t.reqVersion,
    latestRequirementVersion: t.latestVersion,
    previousRequirement: t.previous,
    designVersion: t.base,
    design: t.content && preview(t.content),
    draft: !!t.draft,
    git,
  })
}
