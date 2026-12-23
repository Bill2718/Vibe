import { replaceText, locations } from './document-edit.mjs'
import { presentSkill } from './skill-runtime.mjs'
import { fullInstruction, fullDraft } from './full-document.mjs'
import { recommendations } from './enterprise-skills.mjs'
import { knowledgePrompt } from './weknora.mjs'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { template } from '../editor/templates.js'
import { repositoryGuidance, repositoryContext } from './repository-context.mjs'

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
}
const headings = template('design').filter(b => b.type === 'heading')
export const designChanges = {
  type: 'array',
  description: '兼容旧请求。重复文字用 section 限定章节，空章直接用对应顶层字段填写。',
  items: {
    type: 'object', required: ['from', 'to'], additionalProperties: false,
    properties: { from: string, to: string, section: { type: 'string', enum: fields } },
  },
}

function sections(blocks) {
  const result = new Map()
  let current
  for (const [index, block] of blocks.entries()) {
    if (block.type === 'heading') {
      const title = block.content?.map(run => run.text).join('').trim()
      const key = fields[headings.findIndex(h => h.content[0].text === title)]
      current = { index, body: [], empty: !block.children?.length }
      if (key) result.set(key, result.has(key) ? null : current)
    } else if (current) {
      current.body.push(block)
      if (block.type !== 'paragraph' || block.children?.length ||
          block.content?.some(run => run.type !== 'text' || run.text.trim())) current.empty = false
    }
  }
  return result
}

export function designDraft(t, args, runs) {
  if (args.doc !== undefined) return fullDraft({...t, design:true}, args)
  if (t.content) {
    const fill = fields.filter(key => args[key] !== undefined)
    const changes = args.changes ?? []
    ensure(Array.isArray(changes) && (args.action === 'edit' ||
      (args.action === 'draft' && fill.length === fields.length && !changes.length)) &&
      (fill.length || changes.length), '请用 edit 填写 emptySections 中的空章，或用 changes 修改已有正文')
    const copy = structuredClone(t.content)
    const blocks = copy.doc.blocks
    const byKey = sections(blocks)
    const section = key => {
      const item = byKey.get(key)
      ensure(item, '方案章节缺失或标题重复，请核对 context 或在工作台编辑')
      return item
    }
    for (const { from, to, section: key } of changes) {
      replaceText(key === undefined ? blocks : section(key).body, from, to)
    }
    // Insert from the end so earlier heading positions stay valid.
    for (const key of fill.sort((a, b) => section(b).index - section(a).index)) {
      const item = section(key)
      ensure(item.empty && typeof args[key] === 'string' && args[key].trim(),
        key + ' 只能补写空章，请保留已有内容并用 changes 局部修改')
      const paragraph = template('design', { [key]: args[key] })[1]
      if (item.body.length) item.body[0].content = paragraph.content
      else blocks.splice(item.index + 1, 0, paragraph)
    }
    return copy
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

async function checkScope(t, call) {
  const scope = await call(t, prefix(t) + 'design-session' + (t.withoutGit ? '' : '?useRepositories=1'))
  ensure(
    (scope.repositories ? scope.repositories.map(r => r.bindingId).join() === t.system.repos.map(r => r.bindingId).join() : scope.bindingId === (t.system.repo?.bindingId ?? null)) && (!t.scope || scope.scope === t.scope.scope),
    '方案使用的仓库已变化，请重新进入',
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
  t.scope = scope
  if (!t.started) t.repositories = await repositoryContext(t, home)
}
export async function loadDesign(t, call, preview) {
  async function load(id, kind) {
    const { content } = await call(t, prefix(t) + 'board/records/' + id)
    return { title: content.title, doc: { type: 'blocknote', version: 1, blocks: template(kind, content) } }
  }
  const req = await load(t.parent, 'req')
  t.requirementDoc = req.doc
  t.requirement = preview(req)
  t.requirementTitle = req.title
  if (t.record) t.content = { doc: (await load(t.record, 'design')).doc }
  if (t.oldParent) t.previous = preview(await load(t.oldParent, 'req'))
}

export async function designContext(t, args, exec, call, preview, label, home) {
  t.repositories = await repositoryContext(t, home)
  const git = {
    repositories: t.repositories ?? [],
    instruction: repositoryGuidance,
    ...(t.withoutGit ? {reason:'本人选择仅按需求'} :
      !t.repositories?.length ? {reason:'未绑定仓库或代码分析未启用'} : {}),
  }
  t.loaded = true
  return JSON.stringify({
    ...presentSkill(t,exec.agent,args,t.stageContext ?? {skill, skillSource:t.bundledSource}),
    ...recommendations(t),
    system: t.system.name,
    description: t.system.description,
    number: label(t),
    requirement: t.requirement,
    knowledge: knowledgePrompt(t.system, 'design'),
    requirementVersion: t.reqVersion,
    latestRequirementVersion: t.latestVersion,
    previousRequirement: t.previous,
    designVersion: t.base,
    design: t.content && preview(t.content),
    doc: t.content?.doc, locations: t.content && locations(t.content.doc), revision: t.editRevision ?? 0,
    incomplete: !!t.editFailed, requirementDoc: t.requirementDoc,
    emptySections: t.content && [...sections(t.content.doc.blocks)].filter(([, s]) => s?.empty).map(([key]) => key),
    editHint: fullInstruction,
    draft: !!t.draft,
    repositories: git.repositories,
    git,
  })
}
