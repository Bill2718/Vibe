import { knowledgePrompt, installKnowledgeAccess, knowledgeTools } from './weknora.mjs'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { requestVibe } from './vibe-record.mjs'

const check = (ok, message) => { if (!ok) throw Error(message) }

export function installKnowledgeSessions(ctx, currentOrigin, home, desktopSessions) {
  const root = join(home, 'knowledge-qa')
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const tasks = new Map()

  async function authorize(task) {
    check(task.origin === currentOrigin() && (!desktopSessions || [...desktopSessions.values()].includes(task.cookie)),
      '登录已切换，请从 Vibe 重新进入')
    const { user, systems } = await requestVibe(task.origin, task.cookie, task.uid, 'me')
    const system = systems.find(s => s.id === task.sid)
    check(user.id === task.uid && system?.enabled && system.roles.length, '当前账号无系统访问权限')
    check(system.knowledgeName && system.knowledgeRevision, '请联系管理员配置企业知识库')
    check(task.revision === undefined || task.revision === system.knowledgeRevision, '企业知识库配置已变化，请重新打开知识问答')
    check(task.policyRevision === undefined || task.policyRevision === system.qaPolicyRevision,
      '问答配置已变化，请重新打开知识问答')
    check(system.knowledgeAllowed?.qa !== false, '系统已暂停知识问答')
    task.system = system
    return system
  }

  const guardKnowledge = installKnowledgeAccess(ctx, tasks, () => 'qa', authorize)
  ctx.on?.('agent/created', ({agent}) => {
    if (tasks.has(agent.session?.id)) agent.ctx?.tools?.restrict?.({allow:knowledgeTools})
  })
  ctx.tools.guard(exec => {
    const session = exec.agent?.session
    const task = tasks.get(session?.id)
    if (task && Date.now() - task.started < 12 * 3600_000 && knowledgeTools.includes(exec.name))
      return guardKnowledge(task, exec)
    if (task || session?.header?.cwd === root) return '知识问答仅允许指定库的只读工具，请从 Vibe 打开会话'
  })
  return async (req, res, cookie) => {
    res.setHeader('content-type', 'application/json')
    res.setHeader('cache-control', 'no-store')
    try {
      check(req.method === 'POST' && req.headers['x-vibe'] === '1' && cookie, '请先登录 Vibe')
      let raw = ''
      for await (const chunk of req) {
        raw += chunk
        check(raw.length <= 2048, '请求过长')
      }
      const {sid} = JSON.parse(raw)
      check(Number.isSafeInteger(sid) && sid > 0, '无效系统')
      const task = {origin: currentOrigin(), cookie, uid: Number(req.headers['x-vibe-user']), sid, started: Date.now()}
      const system = await authorize(task)
      task.revision = system.knowledgeRevision
      if (system.qaPolicyRevision !== undefined) {
        const row = await requestVibe(task.origin, cookie, task.uid, 'systems/' + sid + '/policies/qa')
        check(row.stage === 'qa' && row.revision === system.qaPolicyRevision && row.config?.opening && row.config.guidance,
          '问答配置已变化，请重新打开知识问答')
        check(row.config.allowModel, '系统已暂停知识问答')
        task.config = row.config
        task.policyRevision = row.revision
      }
      for (const [id, old] of tasks) if (Date.now() - old.started >= 12 * 3600_000) tasks.delete(id)
      const id = 'session-' + randomUUID()
      tasks.set(id, task)
      const prompt = ['Vibe 企业知识问答 · ' + system.name,
        task.config?.opening || '请先询问用户的业务问题。',
        task.config?.guidance, '每次提问或追问都先检索指定库，列出来源，证据不足时明确说明。',
        knowledgePrompt(system, 'qa')].filter(Boolean).join('\n').replaceAll('vibe_knowledge', 'weknora_search')
      res.end(JSON.stringify({root, id, prompt}))
    } catch (error) {
      res.writeHead(400).end(JSON.stringify({error: error.message}))
    }
  }
}
