import { gitDisplay } from './git-display.mjs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, rename, rm, stat, realpath, readFile, writeFile, readdir } from 'node:fs/promises'
import { join, dirname, isAbsolute, sep } from 'node:path'

const run = promisify(execFile)
const busy = new Set()
const selections = new Map()

async function chooseDirectory(fixtures) {
  if (fixtures && process.env.VIBE_TEST_PICK_DIRECTORY)
    return process.env.VIBE_TEST_PICK_DIRECTORY
  let executable, args
  if (process.platform === 'darwin') {
    executable = '/usr/bin/osascript'
    args = ['-e', 'POSIX path of (choose folder with prompt "请选择此仓库的本机目录")']
  } else if (process.platform === 'win32') {
    executable = 'powershell.exe'
    args = ['-NoProfile', '-STA', '-Command', 'Add-Type -AssemblyName System.Windows.Forms; $dialog = New-Object System.Windows.Forms.FolderBrowserDialog; if ($dialog.ShowDialog() -eq "OK") { [Console]::OutputEncoding=[Text.Encoding]::UTF8; Write-Output $dialog.SelectedPath }']
  } else {
    executable = 'zenity'
    args = ['--file-selection', '--directory', '--title=请选择此仓库的本机目录']
  }
  try {
    return (await run(executable, args, {timeout: 300000})).stdout.replace(/[\r\n]+$/, '')
  } catch (error) {
    if ((process.platform === 'darwin' && /-128/.test(error.stderr)) || (process.platform === 'linux' && error.code === 1)) return ''
    throw new LocalError(422, '无法打开本机目录选择器，请检查桌面环境。')
  }
}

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
  let response, data
  const failure = error => {
    const code = error.cause?.code || error.name
    const reason = /^[A-Z0-9_]+$/.test(code) || code === 'TimeoutError' ? code : '网络或响应异常'
    return Object.assign(new LocalError(502, '仓库授权校验失败（' + reason + '）'), {step:'仓库授权校验', code:'network'})
  }
  try {
    response = await fetch(new URL('/vibe/api/me', target), {
      headers: { cookie: session, 'x-vibe-user': user || '' },
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    })
  } catch(error) { throw failure(error) }
  requireLocal(
    response.ok,
    response.status === 409 ? '账号已切换，请刷新工作台' : '请重新登录或检查管理服务',
    response.status,
  )
  try { data = await response.json() } catch(error) { throw failure(error) }
  const system = data.systems.find((item) => item.id === sid)
  requireLocal(system?.enabled && Number.isSafeInteger(data.user.id), '系统不可用或已撤销权限', 403)
  requireLocal(action !== 'commits' || system.roles.includes('dev'), '需要开发角色才能查询提交', 403)
  const repos = system.repos ?? [system.repo]
  const repo = repos.find(r => r?.bindingId === bindingId)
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
  return { uid: data.user.id, repo, ids: repos.map(r => r.bindingId) }
}

async function git(cwd, args, source) {
  const argv = [
    '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'submodule.recurse=false', ...args,
  ]
  try {
    const { stdout } = await run(
      'git',
      argv,
      {
        cwd,
        timeout: 120000,
        maxBuffer: 4 * 1024 * 1024,
        env: {
          PATH: process.env.PATH + (process.platform === 'darwin' ? ':/opt/homebrew/bin:/usr/local/bin' : ''),
          HOME: process.env.HOME,
          GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
          GIT_CONFIG_SYSTEM: process.env.GIT_CONFIG_SYSTEM,
          SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK,
          USERPROFILE: process.env.USERPROFILE,
          SystemRoot: process.env.SystemRoot,
          GH_CONFIG_DIR: process.env.GH_CONFIG_DIR,
          XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
          HTTPS_PROXY: process.env.HTTPS_PROXY,
          https_proxy: process.env.https_proxy,
          NO_PROXY: process.env.NO_PROXY,
          no_proxy: process.env.no_proxy,
          GIT_OPTIONAL_LOCKS: '0',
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
      message = '本机 Git 无法访问该仓库，请检查仓库地址和当前账号的 Git 权限。'
    else if (args[0] === 'merge-base') message = '提交不在当前分支历史中，无法选择或快进同步。'
    throw new LocalError(422, message + ' · 命令 ' + gitDisplay(argv))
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
  const verify = () => access(target, session, user, sid, bindingId, action).catch(error => {
    error.authorization = true
    throw error
  })
  const { uid, repo, ids } = await verify()
  const recheck = async () => {
    const current = await verify()
    requireLocal(
      uid === current.uid && current.repo.source === repo.source && current.repo.branch === repo.branch,
      '账号或配置已变更，请刷新', 403,
    )
  }
  const instance = createHash('sha256').update(target.origin).digest('hex').slice(0, 24)
  const parent = join(home, 'repos', instance, String(uid), String(sid))
  const defaultPath = join(parent, bindingId)
  const mapping = join(parent, bindingId + ".path.json")
  let path = defaultPath
  const branch = repo.branch
  let source = repo.source
  // Only isolated non-desktop tests use synthetic repositories.
  if (fixtures) {
    const match = /^https?:\/\/fixture\.invalid\/([a-zA-Z0-9_-]+)$/.exec(source)
    requireLocal(match, '测试环境不访问外部仓库', 422)
    source = join(fixtures, match[1])
  }
  const saved = await readFile(mapping, 'utf8').then(JSON.parse).catch(e => {
    if (e.code === 'ENOENT') return null
    throw e
  })
  if (saved) path = saved.path
  const inspect = async (directory = path) => {
    requireLocal(isAbsolute(directory) && await realpath(directory) === directory, '本地副本路径已变化，请重新选择')
    requireLocal(await lstat(join(directory, '.git')).then(info => info.isDirectory()).catch(() => false), '此目录含有其他文件或不是 Git 仓库，请另选目录')
    const command = (...args) => git(directory, args, source)
    const origin = await command('config', '--get', 'remote.origin.url').catch(() => '')
    const normalize = value => value.replace(/\/+$/, '').replace(/\.git$/, '')
    requireLocal(origin === source || (/^https?:\/\//.test(origin) && /^https?:\/\//.test(source) && normalize(origin) === normalize(source)), '本地仓库地址不匹配')
    const actual = await command('branch', '--show-current')
    const sha = await command('rev-parse', 'HEAD')
    const dirty = !!(await command('status', '--porcelain', '--untracked-files=normal'))
    const updated = (await stat(join(directory, '.git', 'logs', 'HEAD')).catch(() => stat(join(directory, '.git', 'HEAD')))).mtime.toISOString()
    return { path: directory, sha, branch: actual, updated, dirty }
  }
  const classify = async directory => {
    requireLocal(await realpath(directory) === directory, '目录已变化，请重新选择')
    requireLocal(!directory.split(sep).some(part => part.toLowerCase() === '.git'), '请选择仓库工作目录，不能选择 Git 内部目录')
    const entries = await readdir(parent).catch(error => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    for (const entry of entries) {
      // Removed or replaced bindings no longer reserve a personal folder.
      const otherId = entry.replace(/\.path\.json$/, '')
      if (otherId === bindingId || !ids.includes(otherId)) continue
      if (otherId === entry && entries.includes(entry + '.path.json')) continue
      if (/^[0-9a-f-]{36}\.path\.json$/.test(entry)) {
        const other = JSON.parse(await readFile(join(parent, entry), 'utf8'))
        requireLocal(other.path !== directory, '此目录已关联其他仓库，请另选目录')
      } else if (/^[0-9a-f-]{36}$/.test(entry)) {
        requireLocal(await realpath(join(parent, entry)).catch(() => null) !== directory, '此目录已关联其他仓库，请另选目录')
      }
    }
    if (!(await readdir(directory)).length) return { kind: 'empty', dirty: false }
    const copy = await inspect(directory)
    requireLocal(copy.branch === branch, '本地分支与系统分支不同，请先切换到 ' + branch)
    return { kind: 'existing', dirty: copy.dirty }
  }
  const owner = createHash('sha256').update(JSON.stringify([target.origin, uid, sid, bindingId, source, branch, session])).digest('hex')
  if (action === 'pick') {
    const chosen = await chooseDirectory(fixtures)
    if (!chosen) return { cancelled: true }
    const directory = await realpath(chosen)
    const info = await classify(directory)
    await recheck()
    const token = randomUUID()
    for (const [key, value] of selections) if (value.expires < Date.now()) selections.delete(key)
    while (selections.size >= 64) selections.delete(selections.keys().next().value)
    selections.set(token, { owner, directory, kind: info.kind, expires: Date.now()+300000 })
    return {path:directory, token, ...info}
  }
  if (action === 'associate') {
    const selected = selections.get(body.token)
    requireLocal(selected && selected.owner === owner && selected.expires >= Date.now(), '目录选择已失效，请重新选择')
    selections.delete(body.token)
    path = selected.directory
    requireLocal(!busy.has(path) && !busy.has(mapping), '本机已有仓库操作正在进行')
    busy.add(path)
    busy.add(mapping)
    try {
      const info = await classify(path)
      requireLocal(info.kind === selected.kind, '目录内容已变化，请重新选择')
      if (info.kind === 'empty') {
        await recheck()
        requireLocal(await realpath(path) === path && !(await readdir(path)).length, '目录内容已变化，请重新选择')
        // Git only accepts an empty directory and cleans up its own files on a failed clone.
        await git(dirname(path), ['clone', '--single-branch', '--no-local', '--branch', branch, '--', source, path], source)
      }
      const copy = await inspect()
      requireLocal(copy.branch === branch, '本地分支与系统分支不同')
      await recheck()
      await mkdir(parent, {recursive:true, mode:0o700})
      const temporary = mapping + '.' + randomUUID()
      await writeFile(temporary, JSON.stringify({path}), {mode:0o600, flag:'wx'})
      try { await rename(temporary, mapping) } finally { await rm(temporary, {force:true}) }
      return copy
    } finally { busy.delete(path); busy.delete(mapping) }
  }
  requireLocal(!busy.has(path) && !busy.has(mapping), '本机已有仓库操作正在进行，请稍后重试')
  busy.add(path)
  busy.add(mapping)
  try {
    const exists = await lstat(path).catch(e => { if (e.code !== 'ENOENT') throw e })
    if (!exists) {
      if (action === 'status' && !saved) return {}
      requireLocal(!saved && action === 'download', '请先在系统管理的代码仓库中选择本机目录')
      await mkdir(parent, { recursive: true, mode: 0o700 })
      requireLocal(await realpath(parent) === join(await realpath(home), 'repos', instance, String(uid), String(sid)), '本地副本路径已变化，请重新选择')
      const tmp = await mkdtemp(join(parent, '.download-'))
      try {
        await git(parent, ['clone', '--single-branch', '--no-local', '--branch', branch, '--', source, tmp], source)
        requireLocal((await git(tmp, ['branch', '--show-current'], source)) === branch, '请选择分支，不支持标签')
        await recheck()
        await rename(tmp, path)
      } finally { await rm(tmp, {recursive:true, force:true}) }
      path = await realpath(path)
    } else requireLocal(exists.isDirectory(), '本地副本目录异常，请检查本机路径')
    if (!saved) {
      const expected = join(await realpath(home), 'repos', instance, String(uid), String(sid), bindingId)
      requireLocal(await realpath(path) === expected, '本地副本路径已变化，请重新选择')
      path = expected
    }
    const command = (...args) => git(path, args, source)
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
    busy.delete(saved ? path : defaultPath)
    busy.delete(mapping)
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
