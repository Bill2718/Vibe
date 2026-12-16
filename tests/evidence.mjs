import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const sandbox = mkdtempSync(join(tmpdir(), 'vibe-evidence-'))
const repoId = 'a5e72f01-1a81-4bd9-9d9c-021c2646f9a3'
const origin = join(sandbox, 'source')
const repoPath = join(sandbox, 'repos', repoId)
process.env.VIBE_HOME = sandbox

try {
  const { inspectRepository } = await import('../server/evidence.ts')
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  mkdirSync(origin)
  mkdirSync(join(sandbox, 'repos'))
  git(origin, 'init', '-q', '-b', 'main')
  git(origin, 'config', 'user.email', 'vibe-test@example.invalid')
  git(origin, 'config', 'user.name', 'Vibe Test')
  mkdirSync(join(origin, 'src'))
  mkdirSync(join(origin, 'test'))
  const write = (path, content) => writeFileSync(join(origin, path), content)
  write('src/workorder.js', 'export function workorderFilter() { return "open" }\n')
  write('src/player.js', 'const speed = 0.75\n')
  write('test/workorder.test.js', 'assert.equal(workorderFilter(), "open")\n')
  write('src/credentials.json', '{"workorder":"FILTER_SENSITIVE_CONTENT"}\n')
  write('src/workorder-key.js', 'const token = "FILTER_SENSITIVE_LINE"\n// workorder filter\n')
  symlinkSync('credentials.json', join(origin, 'src', 'workorder-link.js'))
  git(origin, 'add', '.')
  git(origin, 'commit', '-qm', 'Initial filter')
  git(sandbox, 'clone', '-q', '--no-local', '--single-branch', origin, repoPath)
  const repo = {
    dir: repoId,
    source: origin,
    branch: 'main',
    updated: new Date().toISOString(),
    sha: git(repoPath, 'rev-parse', 'HEAD'),
  }
  const first = await inspectRepository(repo, { terms: ['workorder', 'filter'] }, ['src', 'test'])
  assert.equal(first.status, 'partial')
  assert.ok(
    first.evidence.some((row) => row.kind === 'implementation' && row.content.includes('return "open"')),
  )
  assert.ok(
    first.evidence.some(
      (row) => row.kind === 'test' && row.path === 'test/workorder.test.js' && row.from === 1,
    ),
  )
  assert.ok(
    first.evidence.every(
      (row) =>
        !row.content.includes('FILTER_SENSITIVE') &&
        !row.path.includes('credentials') &&
        !row.path.includes('-link'),
    ),
  )
  assert.ok(!first.summary.includes('workorder'))
  const playback = await inspectRepository(repo, { path: 'src/player.js', from: 1 }, ['src'])
  assert.ok(playback.evidence.some((row) => row.content.includes('speed = 0.75')))
  for (const path of [
    'src/credentials.json',
    'src/workorder-link.js',
    '../src/player.js',
    'test/workorder.test.js',
  ]) {
    assert.deepEqual((await inspectRepository(repo, { path, from: 1 }, ['src'])).evidence, [])
  }
  const narrowed = await inspectRepository(repo, { terms: ['workorder', 'filter'] }, ['test'])
  assert.ok(narrowed.evidence.length && narrowed.evidence.every((row) => row.kind === 'test'))
  await assert.rejects(() => inspectRepository(repo, { terms: ['workorder'] }, ['../src']), /目录/)
  await assert.rejects(() => inspectRepository(repo, { terms: ['workorder'] }, []), /目录/)
  writeFileSync(
    join(repoPath, 'src/workorder.js'),
    'export function workorderFilter() { return "uncommitted" }\n',
  )
  assert.deepEqual(await inspectRepository(repo, { terms: ['workorder', 'filter'] }, ['src', 'test']), first)
  git(repoPath, 'checkout', '--', 'src/workorder.js')
  write('src/workorder.js', 'export function workorderFilter(remembered) { return remembered ?? "open" }\n')
  git(origin, 'commit', '-qam', 'Remember explicit choice')
  assert.deepEqual(await inspectRepository(repo, { terms: ['workorder', 'filter'] }, ['src', 'test']), first)
  git(repoPath, 'pull', '--ff-only', 'origin', 'main')
  await assert.rejects(() => inspectRepository(repo, { terms: ['workorder'] }, ['src']), /基线/)
  const next = await inspectRepository(
    { ...repo, sha: git(repoPath, 'rev-parse', 'HEAD') },
    { terms: ['workorder', 'filter'] },
    ['src'],
  )
  assert.notEqual(first.sha, next.sha)
  assert.ok(next.evidence.some((row) => row.content.includes('return remembered ??')))
  console.log(
    'PASS Git evidence uses the bound clone, directory grants, fixed commits, source lines, and secret filtering',
  )
} finally {
  rmSync(sandbox, { recursive: true, force: true })
}
