import { ancestorPackageBoundary, desktopNode } from './desktop-node.mjs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join, dirname } from 'node:path'
import { mkdir, mkdtemp, readFile, realpath, lstat, writeFile, rename } from 'node:fs/promises'
import { randomUUID, createHash } from 'node:crypto'
import { readablePath, unsafeLine } from '../server/snapshot.mjs'
import { snapshot, packet, delivery } from './skills/vibe-development/scripts/execution.mjs'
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
  return stdout.trim()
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
export async function workspace(t, home) {
  const parent = join(home, 'development', String(t.uid), String(t.sid))
  await mkdir(parent, { recursive: true, mode: 0o700 })
  const cwd = await realpath(await mkdtemp(join(parent, t.number + '-')))
  await git(
    cwd,
    'clone',
    '--no-hardlinks',
    '--single-branch',
    '--branch',
    t.copy.branch,
    '--',
    t.copy.path,
    '.',
  )
  check((await git(cwd, 'rev-parse', 'HEAD')) === t.copy.sha, '克隆期间基线变化')
  await git(cwd, 'remote', 'remove', 'origin')
  return cwd
}
async function safeFile(t, path) {
  check(allowed(t, path) && t.plan.scope.files.includes(path), '文件不在授权计划内')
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
  t.tested = null
  return '已修改 ' + path
}
export async function test(t, signal) {
  const before = snapshot(t.cwd, t.plan)
  const files = t.plan.scope.files.filter((f) => /\.(test|spec)\.[cm]?js$/.test(f))
  check(files.length, '需在计划中包含 Node 测试文件')
  for (const path of t.plan.scope.files) await safeFile(t, path)
  check(process.platform === 'darwin', '此平台尚无受支持的开发自测沙箱，请在已配置隔离环境的 macOS 上执行自测')
  const node = await realpath(desktopNode())
  const allowedFiles = t.plan.scope.files.map((path) => join(t.cwd, path))
  const literals = new Set([t.cwd, ...allowedFiles])
  for (const file of allowedFiles)
    for (let parent = dirname(file); parent !== t.cwd; parent = dirname(parent)) literals.add(parent)
  const root = [...literals].map((f) => '(literal ' + JSON.stringify(f) + ')').join(' ')
  const profile =
    '(version 1)(allow default)(deny network* file-write* process-fork)(deny process-exec (require-not (literal ' +
    JSON.stringify(node) +
    ')))(deny file-read-data (subpath "/Users")(subpath "/Volumes")(subpath "/private/var")(subpath "/private/tmp"))(allow file-read-data ' +
    root +
    ')(deny file-read-data (subpath ' +
    JSON.stringify(join(t.cwd, '.git')) +
    '))' +
    ancestorPackageBoundary(t.cwd)
  const args = [
    '--permission',
    '--allow-fs-read=' + t.cwd,
    '--test',
    '--test-isolation=none',
    '--test-reporter=tap',
    '--',
    ...files,
  ]
  const command = 'node --test --test-isolation=none ' + files.join(' ')
  const output = await run('/usr/bin/sandbox-exec', ['-p', profile, node, ...args], {
    env: { PATH: env.PATH },
    cwd: t.cwd,
    timeout: 45000,
    signal,
    maxBuffer: 128000,
  }).catch((e) => {
    throw Error(('自测失败 ' + e.code + ' ' + e.stdout + ' ' + e.stderr).slice(-3000).replaceAll(t.cwd, '.'))
  })
  const observed = output.stdout.replaceAll(t.cwd, '.').slice(-4000)
  check(/^# pass [1-9]\d*$/m.test(observed) && /^# fail 0$/m.test(observed), '没有有效通过用例')
  check(snapshot(t.cwd, t.plan).fingerprint === before.fingerprint, '自测期间文件变化')
  const results = t.plan.steps.map((step) => ({
    step: step.id,
    command,
    observed,
    exit: 0,
    fingerprint: before.fingerprint,
  }))
  const artifact = packet(t.cwd, t.plan, results)
  return { results, artifact, command, observed, changed: before.changed }
}
export async function seal(t) {
  const { results, review } = t.tested
  delivery(t.cwd, { plan: t.plan, results, review })
  // Record exactly the blobs covered by the test fingerprint before staging.
  const blobs = new Map()
  for (const file of t.plan.scope.files) {
    const { text } = await safeFile(t, file)
    blobs.set(
      file,
      createHash(t.copy.sha.length === 40 ? 'sha1' : 'sha256')
        .update('blob ' + Buffer.byteLength(text) + '\0')
        .update(text)
        .digest('hex'),
    )
  }
  delivery(t.cwd, { plan: t.plan, results, review })
  const message = t.number + ' ' + t.title.slice(0, 150)
  await git(t.cwd, 'add', '--', ...t.plan.scope.files)
  const tree = await git(t.cwd, 'write-tree')
  // Verify staged bytes against the reviewed working files before moving HEAD.
  for (const f of t.plan.scope.files) {
    const hash = blobs.get(f)
    check(hash === (await git(t.cwd, 'rev-parse', tree + ':' + f)), '暂存内容变化')
  }
  check(
    (await git(t.cwd, 'diff', '--name-only', '--no-renames', t.copy.sha, tree)).split('\n').sort().join() ===
      [...t.plan.scope.files].sort().join(),
    '待提交文件已变化',
  )
  await git(t.cwd, '-c', 'user.name=Vibe', '-c', 'user.email=vibe@localhost', 'commit', '-qm', message)
  const sha = await git(t.cwd, 'rev-parse', 'HEAD')
  check(
    (await git(t.cwd, 'rev-parse', 'HEAD^')) === t.copy.sha &&
      (await git(t.cwd, 'rev-parse', 'HEAD^{tree}')) === tree,
    '提交核对失败',
  )
  return { sha, message }
}
