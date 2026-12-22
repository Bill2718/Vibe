import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)
function check(ok, message, status) {
  if (!ok) throw Object.assign(Error(message), { status })
}
const sourceFile =
  /(?:\.(?:[cm]?[jt]sx?|py|java|kt|cs|go|rs|rb|php|scala|vue|svelte|sql|md|json|ya?ml|toml|html|xml|properties|ini))$/i
const excluded =
  /(?:^|[\/._-])(?:node_modules|vendor|dist|build|coverage|lock|env|credential[s]?|secret[s]?|password[s]?|private[_-]?key[s]?|id_rsa|id_ed25519|keystore|token[s]?)(?:[\/._-]|$)/i
export const unsafeLine =
  /(?:api[_-]?key|secret|password|credentials?|authorization|(?:access[_-]?)?tokens?\b|BEGIN .*PRIVATE KEY)|\b[A-Za-z0-9+/_=-]{40,}\b/i
const validPath = (path) =>
  !/[\\:\x00-\x1f\x7f]/.test(path) &&
  path
    .split('/')
    .every((segment) => segment && segment !== '.' && segment !== '..' && !segment.startsWith('.'))
export const readablePath = (path) => validPath(path) && sourceFile.test(path) && !excluded.test(path)

// Plugin-local snapshot reader preserves the service filtering and immutable baseline checks.
export async function inspectSnapshot(cwd, repo, action, directories, signal) {
  check(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(repo.sha), '无效的提交', 409)
  check(
    directories.length > 0 &&
      directories.length <= 24 &&
      directories.every((path) => path === '.' || validPath(path)),
    '未配置有效的代码分析目录',
    403,
  )
  async function git(args, emptyOnNoMatch = false) {
    try {
      return (
        await run('git', ['--no-replace-objects', '-c', 'core.fsmonitor=false', ...args], {
          cwd,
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
      if (emptyOnNoMatch && error.code === 1) return ''
      check(false, '无法读取本地 Git 代码快照', 422)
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
  if (read) check(Number.isSafeInteger(read.from) && read.from > 0 &&
    Number.isSafeInteger(read.offset ?? 0) && (read.offset ?? 0) >= 0, '无效的文件位置', 422)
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
    const match = /^(100644|100755) blob ([0-9a-f]{40}|[0-9a-f]{64}) +([0-9]+)\t([\s\S]+)$/.exec(entry)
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
    const picked = read && read.from <= lines.length ? [read.from - 1] : []
    for (const { index } of read ? [] : positions) {
      if (picked.some((value) => Math.abs(index - value) <= 12)) continue
      picked.push(index)
      if (picked.length === 2) break
    }
    for (const index of picked) {
      const from = read ? index : Math.max(0, index - 4)
      const to = Math.min(lines.length, index + (read ? 60 : 9))
      // Inspect the whole line before exposing any character. Keep the returned page
      // bounded and provide a continuation even when a single line exceeds the page.
      const chunks = []
      const offset = read ? (read.offset ?? 0) : 0
      let position = from
      let cursor = offset
      let remaining = 4000
      for (; position < to; position++) {
        const line = unsafeLine.test(lines[position]) ? '[已隐藏]' : lines[position]
        if (cursor > line.length || (cursor && unsafeLine.test(lines[position]))) break
        const available = Math.min(remaining, line.length - cursor)
        chunks.push(line.slice(cursor, cursor + available))
        remaining -= available + 1
        cursor += available
        if (cursor < line.length) break
        cursor = 0
        if (remaining <= 0) {
          position++
          break
        }
      }
      if (!chunks.length) continue
      const last = cursor ? position + 1 : position
      const next = position < lines.length ? {from:position + 1, offset:cursor} : undefined
      const content = chunks.join('\n')
      evidence.push({
        id: 'E' + (evidence.length + 1),
        path: row.path,
        sha:repo.sha,
        from: from + 1,
        to:last,
        offset,
        next,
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
  const status = evidence.length ? 'partial' : 'unverified'
  const summary = evidence.length
    ? '在当前本地提交中找到相关材料。还需结合功能入口、实际处理路径和使用条件判断。未执行仓库代码。'
    : '在已授权目录中未定位到相关材料，当前行为仍待核实。'
  return { files, sha: repo.sha, branch: repo.branch, updated: repo.updated, evidence, status, summary }
}
// A query cache belongs to one task and one verified set of commits.
export function queryKey(basis, action) {
  return JSON.stringify([basis, action])
}
export function evidenceKey(row) {
  return JSON.stringify([row.bindingId, row.path, row.sha, row.from, row.to, row.offset ?? 0, row.next?.offset ?? 0])
}
export function sourceBudget(state) {
  return {remainingItems:Math.max(0,80-state.evidence.length),
    remainingCharacters:Math.max(0,48000-JSON.stringify(state.evidence).length)}
}
export function collectEvidence(state, rows, limit = 48000, reread = false) {
  const existing = new Map(state.evidence.map(row => [evidenceKey(row), row]))
  const result = []
  for (const row of rows.flatMap(row => uncovered(state.evidence, row, reread))) {
    const previous = existing.get(evidenceKey(row))
    if (previous) {
      result.push({ ...row, id:previous.id, content:reread ? previous.content : undefined, reused:true, reference:previous.id })
      continue
    }
    if (state.evidence.length >= 80 || JSON.stringify([...state.evidence, row]).length > limit) {
      result.push({ path:row.path, from:row.from, to:row.to, offset:row.offset, next:row.next, limited:true,
        instruction:'调查额度已达上限。标明未核实范围后继续当前任务。' })
      continue
    }
    const stored = { ...row, id:'E' + (state.evidence.length + 1) }
    state.evidence.push(stored)
    existing.set(evidenceKey(stored), stored)
    result.push(stored)
  }
  return result
}

export async function cachedSource(state, key, read) {
  state.cache ??= new Map()
  if (!state.cache.has(key)) {
    const promise = Promise.resolve().then(read)
    if (state.cache.size >= 64) state.cache.delete(state.cache.keys().next().value)
    state.cache.set(key, promise)
    promise.catch(() => {
      if (state.cache.get(key) === promise) state.cache.delete(key)
    })
  }
  return state.cache.get(key)
}

// Split a normal page into already recorded and newly visible line ranges.
// A partial long line has distinct offsets, so it is deduplicated only by its exact range.
function uncovered(stored, row, reread) {
  if (reread || row.offset || stored.some(other => evidenceKey(other) === evidenceKey(row))) return [row]
  const lines = row.content.split('\n')
  const previous = stored.filter(other =>
    other.path === row.path && other.bindingId === row.bindingId && other.sha === row.sha &&
    !other.offset && !other.next?.offset && other.from <= row.to && other.to >= row.from)
  if (!previous.length) return [row]
  const result = []
  let start = 0
  while (start < lines.length) {
    const position = row.from + start
    const known = previous.find(other => other.from <= position && other.to >= position && !(position === row.to && row.next?.offset))
    if (known) {
      result.push({ ...known, content:known.content })
      start = Math.min(lines.length, known.to - row.from + 1)
      continue
    }
    let end = start + 1
    while (end < lines.length && !previous.some(other => other.from <= row.from + end && other.to >= row.from + end && !(row.from + end === row.to && row.next?.offset))) end++
    result.push({ ...row, from:position, to:row.from + end - 1,
      content:lines.slice(start,end).join('\n'), next:end === lines.length ? row.next : {from:row.from + end,offset:0} })
    start = end
  }
  return result
}
