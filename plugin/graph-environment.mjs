import { desktopNode } from './desktop-node.mjs'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readGraphWorkerConfig, runGraphCommand } from './graph-build.mjs'
import { requestVibe } from './vibe-record.mjs'

export async function inspectEnvironment(home, sid, primary, repos = [primary]) {
  const checks = []
  const check = async (name, detail, test) => {
    try {
      await test()
      checks.push({ name, ok: true })
    } catch {
      checks.push({ name, ok: false, detail })
    }
  }
  let config
  await check('建库引擎', '请安装匹配当前系统和 CPU 的完整插件，或检查旧版建库配置', async () => {
    config = await readGraphWorkerConfig(home)
    if (!config || (config.systems && !config.systems.includes(sid))) throw Error()
    if (!config.builtin) return
    const ua = config.args[1]
    const { files } = JSON.parse(await readFile(join(ua, 'manifest.json'), 'utf8'))
    for (const [name, expected] of Object.entries(files)) {
      if (
        createHash('sha256')
          .update(await readFile(join(ua, name)))
          .digest('hex') !== expected
      )
        throw Error()
    }
    await runGraphCommand(
      desktopNode(),
      [
        '--input-type=module',
        '-e',
        "if(+process.versions.node.split('.')[0]<24)process.exit(1);await import('./dist/index.js');await import('./packages/core/dist/index.js')",
      ],
      { cwd: ua, signal: AbortSignal.timeout(20000) },
    )
  })
  if (config?.builtin)
    await check('DSH 命令行', '请安装并登录 DSH，确保命令行可用', () =>
      runGraphCommand('dsh', ['--version'], { signal: AbortSignal.timeout(10000) }),
    )
  for (const [index, repo] of repos.entries()) await check(repos.length === 1 ? '仓库与基准分支' : '仓库 ' + (index + 1) + ' · ' + (repo.name || repo.source) + ' · ' + repo.branch, '请检查 Git、仓库读权限和基准分支', async () => {
    const url = new URL(repo.source)
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw Error()
    await runGraphCommand(
      'git',
      ['ls-remote', '--exit-code', '--heads', '--', repo.source, 'refs/heads/' + repo.branch],
      { signal: AbortSignal.timeout(30000) },
    )
  })
  return {
    ready: checks.every((item) => item.ok),
    checks,
    bindingId: primary.bindingId,
    bindingIds: repos.map(r => r.bindingId),
    engine: config?.builtin ? 'UA ' + config.version + ' 和 DSH headless 模型' : '本机自定义建库引擎',
  }
}

export async function checkProfile() {
  const cwd = await mkdtemp(join(tmpdir(), 'vibe-profile-'))
  try {
    const output = await runGraphCommand(
      'dsh',
      ['--profile', 'headless', 'Reply with only VIBE_OK. Do not use tools or access files.'],
      { cwd, capture: true, signal: AbortSignal.timeout(60000) },
    )
    if (!output.includes('VIBE_OK')) throw Error()
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

export async function handleGraphEnvironment(req, res, { home, target, session, sid, kick }) {
  const send = (status, value) =>
    res
      .writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      .end(JSON.stringify(value))
  try {
    if (!session || !['GET', 'POST'].includes(req.method)) return send(403, { error: '请在 DSH 登录' })
    const call = (path, body) =>
      requestVibe(target.origin, session, req.headers['x-vibe-user'] || '', path, body)
    const { systems } = await call('me')
    const system = systems.find((s) => s.id === sid)
    if (!system?.enabled || !system.graphOwner || !system.sourceAccess || !system.repo)
      return send(403, { error: '需要有源码权限的知识库管理员' })
    if (req.method === 'GET') return send(200, await inspectEnvironment(home, sid, system.repo, system.repos))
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
      try {
        await checkProfile()
      } catch {
        return send(409, {
          error: 'DSH headless 模型检查失败，请在本机检查该配置的模型、网络及登录凭据后重试。尚未下载源码。',
        })
      }
      await call('systems/' + sid + '/graph/runner', { bindingId, bindingIds })
    }
    if (system.graphVersion) void kick()
    return send(200, { ok: true })
  } catch (error) {
    return send(error.status || 502, { error: error.status ? error.message : '无法检查本机建库环境' })
  }
}
