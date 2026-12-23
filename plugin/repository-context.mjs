import { operate } from './local-git.mjs'

export const repositoryGuidance = '由 DSH 按任务选择授权仓库和原生工具，仓库顺序无关。方案和开发设计只读调查，编码保护已有改动，优先复用现有实现，做满足需求的最小改动。仅按需求时不调查代码。'

export const testRepositoryGuidance = '各仓库地位相同。repositories 是已授权的本机仓库信息，registeredRepositories 是所选开发记录的提交清单，history 是复测参考。按需求和风险选择相关仓库，优先复用已有测试。仅在需要时由 DSH 用原生工具只读核对代码，不修改业务代码。按绑定标识核对仓库，不按顺序或名称猜测。登记提交、本机 HEAD 和实际测试版本要分别确认。无本机副本仍可测试已授权环境。'

export function testingScope(system, enabled) {
  if (!enabled || !system.roles?.includes('test')) return undefined
  // Testers use their own desktop associations, never paths or remotes supplied
  // in a development record. A test role is not a design/development role.
  const repos = system.repos ?? [system.repo].filter(Boolean)
  return {repositories:repos.map(({bindingId}) => ({bindingId, directories:['.']}))}
}

export async function repositoryContext(t, home, status = operate) {
  if (t.withoutGit || t.planOnly || !t.scope) return []
  const bindings = new Map((t.system.repos ?? [t.system.repo].filter(Boolean)).map(r => [r.bindingId, r]))
  const ranges = (t.scope.repositories ?? [t.scope]).filter(r => r.directories?.length)
  return Promise.all(ranges.map(async ({bindingId, directories}) => {
    const repo = bindings.get(bindingId)
    if (!repo) throw Error('仓库绑定已变化，请重新打开会话')
    const info = { bindingId, name:repo.name || new URL(repo.source).pathname.split('/').filter(Boolean).at(-1),
      url:repo.source, configuredBranch:repo.branch, directories }
    try {
      const copy = await status({target:new URL(t.origin), home, session:t.cookie,
        user:String(t.uid), sid:t.sid, action:'status', body:{bindingId}})
      if (!copy.path) return {...info, path:null, status:'未关联本机目录'}
      return {...info, path:copy.path, branch:copy.branch, sha:copy.sha, dirty:copy.dirty}
    } catch (error) {
      // Local checkout failures are per repository. Never suppress an access failure.
      if (error.authorization || ![409,422].includes(error.status)) throw error
      return {...info, path:null, status:'本机目录不可用，请核对关联'}
    }
  }))
}

// Only the legacy wire format uses a scalar SHA. Never expose it as a workspace
// or use it to choose an implementation target. Don't invent missing revisions.
export function sessionEvidence(t) {
  const repos = t.repositories ?? []
  const scope = t.scope?.scope
  if (!repos.length || repos.some(r => !r.sha)) {
    return t.design ? {scope, references:[]} : undefined
  }
  const commits = repos.map(({bindingId,sha}) => ({bindingId,sha}))
  return {scope, sha:commits[0].sha, ...(commits.length > 1 && {commits}), references:[]}
}
