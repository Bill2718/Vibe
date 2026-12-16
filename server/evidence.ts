import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { check, home, Problem } from './core.ts'
import { directory, type Repo } from './git.ts'

const run = promisify(execFile)
const shaPattern = /^[0-9a-f]{40}$/
const sourceFile =
  /(?:\.(?:[cm]?[jt]sx?|py|java|kt|cs|go|rs|rb|php|scala|vue|svelte|sql|md|json|ya?ml|toml|html|xml|properties|ini))$/i
const excluded =
  /(?:^|[\/._-])(?:node_modules|vendor|dist|build|coverage|lock|env|credential[s]?|secret[s]?|password[s]?|private[_-]?key[s]?|id_rsa|id_ed25519|keystore|token[s]?)(?:[\/._-]|$)/i
const unsafeLine =
  /(?:api[_-]?key|secret|password|credentials?|authorization|(?:access[_-]?)?tokens?\b|BEGIN .*PRIVATE KEY)|\b[A-Za-z0-9+/_=-]{40,}\b/i
const validPath = (path: string) =>
  !/[\\:\x00-\x1f\x7f]/.test(path) &&
  path
    .split('/')
    .every((segment) => segment && segment !== '.' && segment !== '..' && !segment.startsWith('.'))
const readablePath = (path: string) => validPath(path) && sourceFile.test(path) && !excluded.test(path)

export type GitAction = { terms: string[] } | { path: string; from: number } | null

export async function inspectRepository(
  repo: Repo,
  action: GitAction,
  directories: readonly string[],
  signal?: AbortSignal,
) {
  check(shaPattern.test(repo.sha) && /^[0-9a-f-]{36}$/.test(repo.dir), '本地 Git 绑定无效', 409)
  check(
    directories.length > 0 &&
      directories.length <= 24 &&
      directories.every((path) => path === '.' || validPath(path)),
    '未配置有效的代码分析目录',
    403,
  )
  const root = await realpath(join(home, 'repos')).catch(() => null)
  const cwd = await realpath(directory(repo)).catch(() => null)
  check(root && cwd === join(root, repo.dir), '找不到系统绑定的本地 Git 副本', 409)
  async function git(args: string[], emptyOnNoMatch = false) {
    try {
      return (
        await run('git', ['--no-replace-objects', '-c', 'core.fsmonitor=false', ...args], {
          cwd: cwd!,
          signal,
          timeout: 8000,
          maxBuffer: 3 * 1024 * 1024,
          env: {
            PATH: process.env.PATH,
            LANG: 'C',
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_CONFIG_GLOBAL: '/dev/null',
            GIT_TERMINAL_PROMPT: '0',
            GIT_ALLOW_PROTOCOL: '',
            GIT_NO_LAZY_FETCH: '1',
            GIT_OPTIONAL_LOCKS: '0',
          },
        })
      ).stdout
    } catch (error) {
      if (signal?.aborted) throw error
      if (emptyOnNoMatch && (error as { code?: number }).code === 1) return ''
      throw new Problem(422, '无法读取本地 Git 代码快照')
    }
  }
  async function checkBaseline() {
    const [head, branch] = await Promise.all([
      git(['rev-parse', 'HEAD']),
      git(['symbolic-ref', '--quiet', '--short', 'HEAD'], true),
    ])
    check(
      head.trim() === repo.sha && branch.trim() === repo.branch,
      '本地 Git 基线已变化，请更新仓库绑定后重试',
      409,
    )
  }
  await checkBaseline()
  const candidates = action && 'terms' in action ? action.terms : []
  const read = action && 'path' in action ? action : null
  const pathspecs = directories.includes('.') ? [] : directories.map((path) => ':(literal)' + path)
  const [listing, matches] = await Promise.all([
    git(['ls-tree', '-rlz', repo.sha, '--', ...pathspecs]),
    candidates.length
      ? git(
          [
            'grep',
            '-I',
            '-i',
            '-l',
            '-z',
            '-F',
            '--no-textconv',
            ...candidates.flatMap((word) => ['-e', word]),
            repo.sha,
            '--',
            ...pathspecs,
          ],
          true,
        )
      : '',
  ])
  const matched = new Set(matches.split('\0').map((value) => value.slice(repo.sha.length + 1)))
  const tests = /(?:^|[\/._-])(?:__tests__|tests?|specs?)(?:[\/._-]|$)/i
  const available = listing.split('\0').flatMap((entry) => {
    const match = /^(100644|100755) blob ([0-9a-f]{40}) +([0-9]+)\t([\s\S]+)$/.exec(entry)
    if (!match || Number(match[3]) > 192 * 1024 || !readablePath(match[4])) return []
    const [, , object, , path] = match
    return [{ object, path }]
  })
  const files = available.slice(0, 200).map((r) => r.path)
  const choices = available.filter((r) => (read ? r.path === read.path : matched.has(r.path)))
  const evidence = []
  const selections = [
    ...choices.filter((row) => !tests.test(row.path)).slice(0, 5),
    ...choices.filter((row) => tests.test(row.path)).slice(0, 2),
  ]
  for (const row of selections) {
    const lines = (await git(['cat-file', 'blob', row.object])).split(/\r?\n/)
    const lower = candidates.map((word) => word.toLowerCase())
    if (lines.some((line) => line.includes('\0') || /BEGIN .*PRIVATE KEY/.test(line))) continue
    const positions = lines
      .map((line, index) => ({
        index,
        score: unsafeLine.test(line) ? 0 : lower.filter((word) => line.toLowerCase().includes(word)).length,
      }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || a.index - b.index)
    const picked: number[] = read && read.from <= lines.length ? [read.from - 1] : []
    for (const { index } of read ? [] : positions) {
      if (picked.some((value) => Math.abs(index - value) <= 12)) continue
      picked.push(index)
      if (picked.length === 2) break
    }
    for (const index of picked) {
      const from = read ? index : Math.max(0, index - 4)
      const to = Math.min(lines.length, index + (read ? 60 : 9))
      const content = lines
        .slice(from, to)
        .map((line) => (unsafeLine.test(line) ? '[已隐藏]' : line.slice(0, 400)))
        .join('\n')
      evidence.push({
        id: 'E' + (evidence.length + 1),
        path: row.path,
        from: from + 1,
        to,
        kind: tests.test(row.path)
          ? 'test'
          : /\.(md|json|ya?ml|toml|properties|ini)$/i.test(row.path)
            ? 'reference'
            : 'implementation',
        content,
      })
    }
  }
  await checkBaseline()
  const status = evidence.length ? ('partial' as const) : ('unverified' as const)
  const summary = evidence.length
    ? '在当前本地提交中找到相关材料。还需结合功能入口、实际处理路径和使用条件判断。未执行仓库代码。'
    : '在已授权目录中未定位到相关材料，当前行为仍待核实。'
  return { files, sha: repo.sha, branch: repo.branch, updated: repo.updated, evidence, status, summary }
}
