import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'

const names = {
  req: 'vibe-requirement', design: 'vibe-design', devDesign: 'vibe-detailed-design',
  dev: 'vibe-development', test: 'vibe-testing',
}
// Managed loads check the registered provider before reading their pinned run.
// Limit the bundled lookup to that validation, including during concurrent reads.
const validating = new AsyncLocalStorage()
export const verifyInstalled = (agent, get) => validating.run(agent, get)
const bound = new WeakMap()
const check = (ok, message) => { if (!ok) throw Error(message) }
const validId = n => Number.isSafeInteger(n) && n > 0

// The existing system catalog resolves published selections for this user.
// Never list drafts/history or infer the selected revision from a version ID.
export async function selectBaseSkill(task, stage, call) {
  const name = names[stage]
  const path = 'systems/' + task.sid + '/skills'
  const catalog = await call(task, path)
  const rows = Array.isArray(catalog?.items) && catalog.items.filter(i => i?.stage === stage)
  check(rows && rows.length === 1 && rows[0].name === name, '基础 Skill 目录不完整，请刷新后重试')
  const { custom, version, defaultVersion } = rows[0]
  check(typeof custom === 'boolean' && (defaultVersion === null || validId(defaultVersion)) &&
    (custom ? validId(version) : version === defaultVersion), '基础 Skill 生效版本不明确，请重新进入')
  if (version === null) return { source:'bundled', stage, name }
  const action = stage === 'req' ? (task.num ? 'edit' : 'new') :
    stage === 'test' && task.retest ? 'runtime-retest' : 'runtime'
  const snapshot = await call(task, path + '/versions/' + version + '/preview?action=' + action)
  check(snapshot?.id === version && snapshot.stage === stage && snapshot.action === action &&
    typeof snapshot.content === 'string' && snapshot.content.trim() &&
    Buffer.byteLength(snapshot.content) <= 65536 &&
    createHash('sha256').update(snapshot.content).digest('hex') === snapshot.sha256,
    '基础 Skill 版本、阶段或正文校验失败，请核对已上传版本')
  return {
    source:custom ? 'system' : 'platform', stage, name, version:String(version),
    sha256:snapshot.sha256, content:snapshot.content,
  }
}

// The business tool and DSH's skill tool must see the same pinned text.
// No global cache: two simultaneous tasks can use different systems or versions.
export function attachBaseSkill(task, agent) {
  if ((task.baseSkill?.content || task.baseSkill?.load) && task.sessionId === agent.session?.id) bound.set(agent, task)
}

export async function scopedContent(name, agent) {
  const task = bound.get(agent)
  if (!task || validating.getStore() === agent || task.baseSkill.name !== name) return
  const active = () => !task.cancelled && task.sessionId === agent.session?.id &&
    task.boundAgent?.deref() === agent && Date.now() - task.started < 12 * 3600_000
  check(active(), '基础 Skill 会话已失效')
  await task.enterpriseAuthorize()
  check(active(), '基础 Skill 会话已失效')
  const content = task.baseSkill.content ?? await task.baseSkill.load(agent)
  check(active(), '基础 Skill 会话已失效')
  return content
}
