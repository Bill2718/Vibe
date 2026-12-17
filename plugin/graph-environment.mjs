import { GraphGitError } from './graph-diagnostics.mjs'
import { createHash } from 'node:crypto'
import { approval } from './graph-session.mjs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GraphConfigError, graphRuntime, readGraphWorkerConfig, runGraphCommand } from './graph-build.mjs'
import { requestVibe } from './vibe-record.mjs'

export async function inspectEnvironment(home, sid, primary, repos = [primary], graphAgent, tracker) {
  const checks = []
  const check = async (name, detail, test) => {
    try {
      await test()
      checks.push({ name, ok: true })
    } catch (error) {
      if (error instanceof GraphConfigError || error instanceof GraphGitError) detail = error.message
      checks.push({ name, ok: false, detail })
    }
  }
  let model
  let config
  await check('建库引擎', 'UA 文件读取或完整性校验失败，请检查解压目录和文件权限', async () => {
    config = await readGraphWorkerConfig(home)
    if (!config) throw new GraphConfigError('当前加载的插件缺少 vendor/ua/manifest.json，请核对 DSH 实际链接的 plugin 目录')
    if (config.systems && !config.systems.includes(sid))
      throw new GraphConfigError('graph-worker.json 的 systems 未包含当前系统，请联系配置管理员')
    config = await graphRuntime(config, undefined, tracker)
  })
  if (config?.builtin && config.runtime) {
    checks.push({ name: 'UA 加载', ok: true, detail: config.runtime })
    await check('桌面原生会话', '请启用桌面 Agent 并选择获准使用的默认模型', () => {
      model = graphAgent.selection()
    })
    if (model) checks.at(-1).detail = model.provider + ' / ' + model.model
  }
  for (const [index, repo] of repos.entries()) await check(repos.length === 1 ? '仓库与基准分支' : '仓库 ' + (index + 1) + ' · ' + (repo.name || repo.source) + ' · ' + repo.branch, '请检查 Git、仓库读权限和基准分支', async () => {
    const url = new URL(repo.source)
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw Error()
    await runGraphCommand(
      'git',
      ['ls-remote', '--exit-code', '--heads', '--', repo.source, 'refs/heads/' + repo.branch],
      { operation: 'ls-remote', tracker, signal: AbortSignal.timeout(30000) },
    )
  })
  return {
    model,
    ready: checks.every((item) => item.ok),
    checks,
    bindingId: primary.bindingId,
    bindingIds: repos.map(r => r.bindingId),
    engine: config?.builtin ? 'UA ' + config.version + ' 和桌面默认模型（' + (config.runtime || '运行时待检查') + '）' : '本机自定义建库引擎',
  }
}

export async function checkProfile(graphAgent, model) {
  const cwd = await mkdtemp(join(tmpdir(), 'vibe-profile-'))
  try {
    const output = await graphAgent.run({
      cwd, model, probe: true, signal: AbortSignal.timeout(60000),
      text: 'Reply with only VIBE_OK. Do not use tools or access files.',
    })
    if (output !== 'VIBE_OK') throw Error()
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

// Bind the legacy UI's confirmation POST to the model displayed by its GET.
const reviewed = new Map()

export async function handleGraphEnvironment(req, res, { home, graphAgent, target, session, sid, kick, checking }) {
  let probe
  const send = (status, value) => {
    if (probe) probe.finish(status === 200 ? 'succeeded' : 'failed',
      status === 200 ? '桌面模型检查通过' : '桌面模型检查未通过，请查看初始化提示')
    return res
      .writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      .end(JSON.stringify(value))
  }
  try {
    if (!session || !['GET', 'POST'].includes(req.method)) return send(403, { error: '请在 DSH 登录' })
    const call = (path, body) =>
      requestVibe(target.origin, session, req.headers['x-vibe-user'] || '', path, body)
    const { systems, user } = await call('me')
    const system = systems.find((s) => s.id === sid)
    if (system?.graphMode === 'local') return send(409, { error: '当前使用本地知识库同步' })
    if (!system?.enabled || !system.graphOwner || !system.repo)
      return send(403, { error: '需要知识库管理员身份并绑定仓库' })
    const key = createHash('sha256').update(JSON.stringify([target.origin, session, sid])).digest('hex')
    if (req.method === 'GET') {
      reviewed.delete(key)
      probe = checking?.(system, true)
      const preflight = probe
      const { model, ...result } = await inspectEnvironment(home, sid, system.repo, system.repos, graphAgent, preflight)
      preflight?.finish(result.ready ? 'succeeded' : 'failed',
        result.ready ? '建库环境检查通过' : '建库环境检查失败，请查看检查结果')
      if (model && result.ready) {
        if (reviewed.size >= 64) reviewed.delete(reviewed.keys().next().value)
        reviewed.set(key, model)
      }
      return send(200, result)
    }
    if (req.headers['x-vibe'] !== '1') return send(403, { error: '请求来源无效' })
    let raw = ''
    for await (const chunk of req) {
      raw += chunk
      if (raw.length > 65536) return send(413, { error: '请求过长' })
    }
    const { bindingId, bindingIds } = JSON.parse(raw)
    if (system.repos?.length > 1 && JSON.stringify(bindingIds) !== JSON.stringify(system.repos.map(r => r.bindingId))) return send(409, { error: '仓库已更换，请重新检查' })
    if (bindingId !== system.repo.bindingId) return send(409, { error: '仓库已更换，请重新检查' })
    const config = await readGraphWorkerConfig(home)
    if (!config || (config.systems && !config.systems.includes(sid)))
      return send(409, { error: '请检查本机建库引擎' })
    if (config.builtin) {
      probe = checking?.(system)
      let confirmation
      try {
        await graphRuntime(config, undefined, probe)
        const model = graphAgent.selection()
        const shown = reviewed.get(key)
        if (shown?.model !== model.model || shown?.provider !== model.provider)
          return send(409, { error: '请重新检查并确认当前桌面模型' })
        confirmation = approval(home, target, user.id, system, model)
        if (probe) await probe.trace('DSH 原生会话 · 模型探测 VIBE_OK', () => checkProfile(graphAgent, model))
        else await checkProfile(graphAgent, model)
      } catch (error) {
        if (error instanceof GraphConfigError)
          return send(409, { error: error.message })
        return send(409, {
          error: '桌面原生会话检查失败，请确认默认模型能在新会话中正常回复，并检查企业登录和网络。尚未下载源码。',
        })
      }
      const register = () => call('systems/' + sid + '/graph/runner', { bindingId, bindingIds })
      if (probe) await probe.trace('POST /vibe/api/systems/' + sid + '/graph/runner', register)
      else await register()
      await confirmation.save()
      reviewed.delete(key)
    }
    if (system.graphVersion) void kick()
    return send(200, { ok: true })
  } catch (error) {
    return send(error.status || 502, { error: error.status ? error.message : '无法检查本机建库环境' })
  }
}
