import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join, dirname, isAbsolute, normalize } from 'node:path'
import { mkdir, readFile, readlink, realpath, lstat, writeFile, rename } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { readablePath, unsafeLine } from '../server/snapshot.mjs'
const run = promisify(execFile)
const env = {
  ...(process.platform === 'win32'
    ? { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot }
    : { PATH: '/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin' }),
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0',
  LANG: 'C',
}
export function check(value, msg) {
  if (!value) throw Error(msg)
}
async function git(cwd, ...args) {
  const { stdout } = await run(
    'git',
    ['-c', 'core.quotePath=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args],
    { env, cwd, timeout: 90000, maxBuffer: 2000000 },
  )
  return args.includes('-z') ? stdout : stdout.trim()
}
export function allowed(t, path) {
  return (
    typeof path === 'string' &&
    /^[\p{L}\p{N}_./-]+$/u.test(path) &&
    !path.startsWith('-') &&
    readablePath(path) &&
    t.scope.directories.some((d) => d === '.' || path.startsWith(d + '/'))
  )
}
export async function developmentWorkspace(t) {
  const cwd = await realpath(t.copy.path)
  check(isAbsolute(cwd) && cwd === t.copy.path && normalize(await git(cwd, 'rev-parse', '--show-toplevel')) === cwd, '本机仓库目录已变化')
  if (t.workspaceStart) {
    check(t.cwd === cwd, '本机仓库目录已变化')
    return cwd
  }
  const sha = await git(cwd, 'rev-parse', 'HEAD')
  const branch = await git(cwd, 'branch', '--show-current')
  check(sha === t.copy.sha && branch === t.copy.branch, '当前目录基线变化，请重新进入')
  const status = await git(cwd, 'status', '--porcelain=v1', '-z', '--untracked-files=all')
  t.workspaceStart = { sha:t.trace?.sha ?? sha, branch, status }
  t.cwd = cwd
  return cwd
}
export const workspace = developmentWorkspace
async function safeFile(t, path) {
  check(allowed(t, path) && (!t.plan.scope.files.length || t.plan.scope.files.includes(path)), '文件不在授权计划内')
  const file = join(t.cwd, path)
  let current = t.cwd
  for (const part of path.split('/')) {
    current = join(current, part)
    const stat = await lstat(current).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })
    if (!stat) return { file, text: '' }
    check(
      current === file ? stat.isFile() && stat.size < 192 * 1024 : stat.isDirectory(),
      '不支持链接、特殊文件或超大文件',
    )
  }
  const text = await readFile(file, 'utf8')
  check(
    !text.includes('\0') &&
      !text.includes('\uFFFD') &&
      !text.split('\n').some((line) => unsafeLine.test(line)),
    '涉及敏感行或二进制文件，请人工检查',
  )
  return { file, text }
}
export async function edit(t, { path, from, to }) {
  const { file, text } = await safeFile(t, path)
  if (to === undefined) return text || '空文件或新文件'
  check(
    typeof to === 'string' &&
      typeof from === 'string' &&
      from !== to &&
      (from ? text.split(from).length === 2 : !text),
    '原文未唯一匹配，新文件才可使用空原文',
  )
  const result = from ? text.replace(from, () => to) : to
  check(
    result.length < 150000 &&
      !result.includes('\0') &&
      !result.split('\n').some((line) => unsafeLine.test(line)),
    '请勿写入敏感行或过大文件',
  )
  await mkdir(dirname(file), { recursive: true })
  const temp = file + '.' + randomUUID()
  await writeFile(temp, result, { flag: 'wx', mode: (await lstat(file).catch(() => null))?.mode ?? 0o644 })
  await rename(temp, file)
  t.report = null
  t.reportFingerprint = undefined
  t.changeSummary = undefined
  return '已修改 ' + path
}
// DSH performs the work. Inspect planned working changes or the selected commit.
export async function changes(t, sha) {
  if (sha) return (await git(t.cwd, 'diff', '--name-only', '--no-renames', '-z', t.workspaceStart.sha, sha)).split('\0').filter(Boolean)
  const files = t.plan.scope.files
  const names = async (...args) => (await git(t.cwd, ...args, '--', ...files)).split('\0').filter(Boolean)
  return [...new Set([
    ...await names('diff', '--name-only', '--no-renames', '-z', t.workspaceStart.sha),
    ...await names('ls-files', '--others', '--exclude-standard', '-z'),
  ])].filter(path => allowed(t, path)).sort()
}

// Compare the actual Git-visible content, independent of staging or committing.
export async function changeFingerprint(t, sha) {
  const base = t.workspaceStart.sha
  const names = async (...args) => (await git(t.cwd, ...args)).split('\0').filter(Boolean)
  const paths = sha
    ? await names('diff','--name-only','--no-renames','-z',base,sha)
    : [...new Set([...await names('diff','--name-only','--no-renames','-z',base), ...await names('ls-files','--others','--exclude-standard','-z')])]
  const hash = createHash('sha256')
  const fileMode = sha ? true : (await git(t.cwd, 'config', '--get', 'core.filemode').catch(()=>'true')) === 'true'
  const objectFormat = sha ? undefined : await git(t.cwd,'rev-parse','--show-object-format')
  for (const file of paths.sort()) {
    let entry
    if (sha) {
      entry = await git(t.cwd,'ls-tree',sha,'--',file)
      entry = entry.split('\t')[0] || 'deleted'
    } else {
      const stat = await lstat(join(t.cwd,file)).catch(error => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      if (!stat) entry='deleted'
      else if(stat.isFile()) {
        const staged = fileMode ? '' : await git(t.cwd,'ls-files','--stage','--',file)
        const mode = fileMode ? (stat.mode & 0o111 ? '100755' : '100644') : (staged.match(/^100(?:644|755)/)?.[0] ?? '100644')
        entry = mode + ' blob ' + await git(t.cwd,'hash-object','--',file)
      } else if (stat.isSymbolicLink()) {
        // The symlink itself is part of the change, not its target data.
        const value=await readlink(join(t.cwd,file), {encoding:'buffer'})
        entry='120000 blob '+createHash(objectFormat).update('blob '+value.length+'\0').update(value).digest('hex')
      } else entry='unsupported'
    }
    hash.update(JSON.stringify([file,entry]))
  }
  return hash.digest('hex')
}

// Register only a selected, existing commit. Never alter the index or worktree.
export async function seal(t, sha) {
  await developmentWorkspace(t)
  sha ??= await git(t.cwd, 'rev-parse', '--verify', 'HEAD^{commit}')
  check(t.workspaceStart && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(sha ?? ''), '请选择完整的 Git 提交 SHA')
  check(await git(t.cwd, 'rev-parse', '--verify', sha + '^{commit}') === sha, '提交不属于目标仓库')
  check(sha !== t.workspaceStart.sha, '请选择本轮实际提交')
  await git(t.cwd, 'merge-base', '--is-ancestor', t.workspaceStart.sha, sha)
    .catch(() => { throw Error('当前提交不属于该开发设计的代码基线，请核对仓库和版本') })
  const files = await changes(t, sha)
  // Registration reads file names only. A DSH plan and the source reader's
  // extension list do not constrain which authorized files can be delivered.
  check(files.length && files.every(file => t.scope.directories.some(dir => dir === '.' || file.startsWith(dir + '/'))),
    '提交超出业务授权目录或没有实际变更')
  const message = (await git(t.cwd, 'show', '-s', '--format=%s', sha)).slice(0, 500)
  return { sha, message }
}
