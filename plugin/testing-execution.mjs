import { ancestorPackageBoundary, desktopNode } from './desktop-node.mjs'
import { execFile } from 'node:child_process'
import { realpath, lstat } from 'node:fs/promises'
import { promisify } from 'node:util'
import { join } from 'node:path'

const exec = promisify(execFile)
const run = (command, args, cwd, signal) =>
  exec(command, args, {
    cwd,
    signal,
    timeout: 45000,
    maxBuffer: 128000,
    env: { PATH: process.env.PATH },
  })

export async function executeTesting(cwd, sha, selected, signal) {
  if (process.platform !== 'darwin') throw Error('此终端请在获准环境执行测试，再记录结果')
  cwd = await realpath(cwd)
  const git = (args) => run('git', args, cwd, signal).then(({ stdout }) => stdout.trim())
  const clean = async () =>
    (await git(['rev-parse', 'HEAD'])) === sha && !(await git(['status', '--porcelain']))
  if (!(await clean())) throw Error('测试副本已变化，请重新核验交付')
  const tracked = (await git(['ls-files', '-z'])).split('\0').filter(Boolean)
  const candidates = tracked.filter(
    (file) =>
      /^(?:[\w.-]+\/)*[\w.-]+\.(?:test|spec)\.[cm]?js$/.test(file) &&
      !file.split('/').some((part) => part.startsWith('.') || part === 'node_modules'),
  )
  if (!selected) return { sha, files: candidates.slice(0, 50), truncated: candidates.length > 50 }
  if (
    !Array.isArray(selected) ||
    !selected.length ||
    selected.length > 20 ||
    selected.some((file) => !candidates.includes(file))
  )
    throw Error('请选择提交中的 Node 测试文件')
  for (const file of selected) {
    const path = join(cwd, file)
    if (!(await lstat(path).then((entry) => entry.isFile())) || (await realpath(path)) !== path)
      throw Error('测试文件不在已验证的工作区')
  }
  const node = await realpath(desktopNode())
  const profile =
    '(version 1)(allow default)(deny network* file-write* process-fork)' +
    '(deny process-exec (require-not (literal ' +
    JSON.stringify(node) +
    ')))' +
    '(deny file-read-data (subpath "/Users")(subpath "/Volumes")(subpath "/private/var")(subpath "/private/tmp"))' +
    '(allow file-read-data (subpath ' +
    JSON.stringify(cwd) +
    '))' +
    '(deny file-read-data (subpath ' +
    JSON.stringify(join(cwd, '.git')) +
    '))' +
    ancestorPackageBoundary(cwd)
  let output, exit
  try {
    const result = await run(
      '/usr/bin/sandbox-exec',
      [
        '-p',
        profile,
        node,
        '--permission',
        '--allow-fs-read=' + cwd,
        '--test',
        '--test-isolation=none',
        '--test-reporter=tap',
        '--',
        ...selected,
      ],
      cwd,
      signal,
    )
    output = result.stdout
    exit = 0
  } catch (error) {
    if (typeof error.code !== 'number' || error.signal) throw Error('测试被中止或超过时间限制')
    output = error.stdout
    exit = error.code
  }
  if (!(await clean())) throw Error('测试期间交付副本已变化')
  const lines = [...String(output).matchAll(/^# (tests|pass|fail|skipped|cancelled) (\d+)$/gm)]
  const counts = Object.fromEntries(lines.map(([, kind, count]) => [kind, Number(count)]))
  if (!counts.tests || counts.pass + counts.fail === 0) throw Error('未获得可核实的执行结果')
  return { sha, files: selected, exit, counts }
}
