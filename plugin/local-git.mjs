import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'

const run = promisify(execFile)
const busy = new Set()
const fullSha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i
class LocalError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}
function requireLocal(condition, message, status = 409) {
  if (!condition) throw new LocalError(status, message)
}

// Only the configured management origin receives Vibe cookies. No Git credentials
// or local request payloads go there. Never follow redirects with session headers.
async function access(target, session, user, sid, bindingId, action) {
  requireLocal(session, '请登录 Vibe', 401)
  const response = await fetch(new URL('/vibe/api/me', target), {
    headers: { cookie: session, 'x-vibe-user': user || '' },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  })
  requireLocal(
    response.ok,
    response.status === 409 ? '账号已切换，请刷新工作台' : '请重新登录或检查管理服务',
    response.status,
  )
  const data = await response.json()
  const system = data.systems.find((item) => item.id === sid)
  requireLocal(system?.enabled && Number.isSafeInteger(data.user.id), '系统不可用或已撤销权限', 403)
  requireLocal(action !== 'commits' || system.roles.includes('dev'), '需要开发角色才能查询提交', 403)
  requireLocal(system.sourceAccess === true, '需要本系统源码访问授权', 403)
  const repo = (system.repos ?? [system.repo]).find(r => r?.bindingId === bindingId)
  requireLocal(repo && repo.bindingId === bindingId, '仓库配置已更改，请刷新工作台')
  const url = URL.parse(repo.source)
  requireLocal(
    (url?.protocol === 'https:' || url?.protocol === 'http:') &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.href === repo.source &&
      /^[a-zA-Z0-9_][\w./-]{0,159}$/.test(repo.branch),
    '请管理员核对仓库配置',
  )
  return { uid: data.user.id, repo }
}

async function git(cwd, args, source) {
  const github = source.startsWith('https://github.com/')
  const credentials = github ? ['-c', 'credential.https://github.com.helper=!gh auth git-credential'] : []
  try {
    const { stdout } = await run(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'submodule.recurse=false',
        ...credentials,
        ...args,
      ],
      {
        cwd,
        timeout: 120000,
        maxBuffer: 4 * 1024 * 1024,
        env: {
          PATH: process.env.PATH + (process.platform === 'darwin' ? ':/opt/homebrew/bin:/usr/local/bin' : ''),
          HOME: process.env.HOME,
          USERPROFILE: process.env.USERPROFILE,
          SystemRoot: process.env.SystemRoot,
          GH_CONFIG_DIR: process.env.GH_CONFIG_DIR,
          XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
          HTTPS_PROXY: process.env.HTTPS_PROXY,
          https_proxy: process.env.https_proxy,
          NO_PROXY: process.env.NO_PROXY,
          no_proxy: process.env.no_proxy,
          LANG: 'C',
          GH_PROMPT_DISABLED: '1',
          GIT_TERMINAL_PROMPT: '0',
          GCM_INTERACTIVE: 'never',
          GIT_ALLOW_PROTOCOL: source.startsWith('https://') ? 'https' : source.startsWith('http://') ? 'http' : 'file',
        },
      },
    )
    return stdout.trim()
  } catch ({ code, stderr = '', killed }) {
    // Never expose Git's stderr, which can contain credentials or private paths.
    let message = 'Git 操作失败，请检查本机 Git 凭据、仓库地址和网络。'
    if (killed) message = 'Git 操作超时，请检查本机网络和代理。'
    else if (code === 'ENOENT') message = '未找到本机 Git 或副本目录。'
    else if (/remote branch|remote ref/i.test(stderr)) message = '仓库中未找到该分支，请联系管理员核对。'
    else if (/SSL|certificate/i.test(stderr)) message = '无法验证仓库证书，请检查本机证书和代理。'
    else if (/authentication|could not read|repository not found|denied|401|403/i.test(stderr))
      message =
        '无法访问仓库，请检查个人 Git 凭据和仓库权限。' +
        (github ? '可在本机使用 gh auth login 登录 GitHub。' : '')
    else if (args[0] === 'merge-base') message = '提交不在当前分支历史中，无法选择或快进同步。'
    throw new LocalError(422, message)
  }
}

export async function operate({ target, home, fixtures, session, user, sid, action, body }) {
  const { bindingId, q = '' } = body
  requireLocal(
    typeof bindingId === 'string' &&
      /^[0-9a-f-]{36}$/.test(bindingId) &&
      typeof q === 'string' &&
      q.length <= 100 &&
      !q.includes('\0'),
    '请检查绑定和查询条件',
    400,
  )
  const verify = () => access(target, session, user, sid, bindingId, action)
  const { uid, repo } = await verify()
  const recheck = async () => {
    const current = await verify()
    requireLocal(
      uid === current.uid && current.repo.source === repo.source && current.repo.branch === repo.branch,
      '账号或配置已变更，请刷新',
    )
  }
  const instance = createHash('sha256').update(target.origin).digest('hex').slice(0, 24)
  const parent = join(home, 'repos', instance, String(uid), String(sid))
  const path = join(parent, bindingId)
  const branch = repo.branch
  let source = repo.source
  // Only isolated non-desktop tests use synthetic repositories.
  if (fixtures) {
    const match = /^https?:\/\/fixture\.invalid\/([a-zA-Z0-9_-]+)$/.exec(source)
    requireLocal(match, '测试环境不访问外部仓库', 422)
    source = join(fixtures, match[1])
  }
  requireLocal(!busy.has(path), '本机已有仓库操作正在进行，请稍后重试')
  busy.add(path)
  try {
    const exists = await lstat(path).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
    if (!exists) {
      if (action === 'status') return {}
      requireLocal(action === 'download', '请先在系统管理的代码仓库中下载到本机')
      await mkdir(parent, { recursive: true, mode: 0o700 })
      const tmp = await mkdtemp(join(parent, '.download-'))
      try {
        await git(
          parent,
          ['clone', '--single-branch', '--no-local', '--branch', branch, '--', source, tmp],
          source,
        )
        requireLocal(
          (await git(tmp, ['branch', '--show-current'], source)) === branch,
          '请选择分支，不支持标签',
        )
        await recheck()
        await rename(tmp, path)
      } catch (error) {
        await rm(tmp, { recursive: true, force: true })
        throw error
      }
    } else requireLocal(exists.isDirectory(), '本地副本目录异常，请检查本机路径')
    const command = (...args) => git(path, args, source)
    const inspect = async () => {
      requireLocal((await lstat(join(path, '.git'))).isDirectory(), '请检查本地仓库目录')
      requireLocal(
        (await command('config', '--get', 'remote.origin.url')) === source,
        '本地仓库来源已修改，请先恢复 origin',
      )
      const actual = await command('branch', '--show-current')
      const sha = await command('rev-parse', 'HEAD')
      const dirty = !!(await command('status', '--porcelain', '--untracked-files=normal'))
      const updated = (
        await stat(join(path, '.git', 'logs', 'HEAD')).catch(() => stat(join(path, '.git', 'HEAD')))
      ).mtime.toISOString()
      return { path, sha, branch: actual, updated, dirty }
    }
    let copy = await inspect()
    if (action === 'sync' || action === 'commits')
      requireLocal(copy.branch === branch, '请先切回已配置的分支 ' + branch)
    if (action === 'sync') {
      requireLocal(!copy.dirty, '本地存在未提交的改动，请先处理后再同步')
      await command('fetch', '--no-tags', '--no-recurse-submodules', 'origin', 'refs/heads/' + branch)
      const head = await command('rev-parse', 'FETCH_HEAD')
      await command('merge-base', '--is-ancestor', copy.sha, head)
      await recheck()
      const latest = await inspect()
      requireLocal(
        !latest.dirty && latest.sha === copy.sha && latest.branch === branch,
        '本地副本已变化，请重新同步',
      )
      if (head !== copy.sha) await command('merge', '--ff-only', '--no-overwrite-ignore', head)
      copy = await inspect()
    }
    if (action === 'commits') {
      const exact = fullSha.test(q)
      if (exact) await command('merge-base', '--is-ancestor', q, copy.sha)
      const lines = await command(
        'log',
        exact ? '-1' : '-100',
        '--format=%H%x09%as%x09%s',
        ...(!exact && q ? ['--fixed-strings', '--grep=' + q] : []),
        exact ? q : copy.sha,
        '--',
      )
      await recheck()
      return lines
        ? lines.split('\n').map((line) => {
            const [sha, date, ...rest] = line.split('\t')
            return { sha, date, message: rest.join(' ').slice(0, 500) }
          })
        : []
    }
    await recheck()
    return copy
  } finally {
    busy.delete(path)
  }
}

export async function handleGit(req, res, options) {
  function send(status, value) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(value))
  }
  try {
    requireLocal(
      req.method === 'POST' &&
        req.headers['x-vibe'] === '1' &&
        req.headers['content-type']?.split(';')[0] === 'application/json',
      '请求来源无效',
      403,
    )
    let raw = ''
    for await (const chunk of req) {
      raw += chunk
      requireLocal(raw.length <= 4096, '请求过长', 413)
    }
    let body
    try {
      body = JSON.parse(raw)
    } catch {}
    requireLocal(body && typeof body === 'object', '请求格式无效', 400)
    send(200, await operate({ ...options, body }))
  } catch (error) {
    if (error instanceof LocalError) send(error.status, { error: error.message })
    else send(502, { error: '无法完成本机操作，请检查管理服务与本机目录权限。' })
  }
}
