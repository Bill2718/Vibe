import { developmentDocument } from '../plugin/development-session.mjs'
import { parseBlockNote } from '../server/blocknote.ts'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { workspace, edit, test, seal } from '../plugin/dev-workspace.mjs'
import { digest } from '../plugin/skills/vibe-development/scripts/execution.mjs'
mkdirSync(".local", { recursive: true })
const home = mkdtempSync(join(process.cwd(), '.local/dev-guards-'))
try {
  writeFileSync(join(home, 'package.json'), '{"type":"commonjs"}')
  const path = join(home, 'src')
  mkdirSync(path)
  const git = (...args) => execFileSync('git', args, { cwd: path, encoding: 'utf8' }).trim()
  git('init', '-qb', 'main')
  mkdirSync(join(path, 'src'))
  writeFileSync(join(path, 'src/math.js'), 'export const n=1')
  writeFileSync(join(path, 'private.js'), 'outside')
  git('add', '.')
  git('-c', 'user.email=qa@example.invalid', '-c', 'user.name=QA', 'commit', '-qm', 'baseline')
  const sha = git('rev-parse', 'HEAD')
  const files = ['src/math.js', 'src/math.test.mjs']
  const coverage = { files, tasks: ['D-01'], acceptance: ['AC-01'] }
  const t = {
    uid: 1,
    sid: 1,
    number: 'DEV-0001',
    title: '测试',
    scope: { directories: ['.'] },
    copy: { path, sha, branch: 'main' },
    plan: {
      designHash: digest('basis'),
      scope: { version: 'V1', sha, ...coverage },
      steps: [
        {
          ...coverage,
          id: 'DEV-01',
          depends: [],
          change: 'n',
          test: 'node',
          expected: '2',
          onFailure: 'fix',
        },
      ],
    },
  }
  t.cwd = await workspace(t, home)
  await assert.rejects(edit(t, { path: '../math.js' }))
  await assert.rejects(edit(t, { path: 'private.js' }))
  await edit(t, {
    path: files[1],
    from: '',
    to: "import {test} from 'node:test'; import {readFileSync} from 'node:fs'; import assert from 'node:assert/strict'; import {n} from './math.js';test('value',()=>assert.equal(n,2));test('scope',()=>assert.throws(()=>readFileSync('private.js')))",
  })
  await assert.rejects(test(t), /not ok [0-9]+ - value/)
  await edit(t, { path: files[0], from: 'n=1', to: 'n=2' })
  const r = await test(t)
  assert.deepEqual(r.changed, files)
  const review = {
    stage: 'code-review',
    status: 'reviewed',
    designHash: digest('basis'),
    artifactHash: digest(r.artifact),
    reviews: [{ corrections: [], advisories: [] }],
  }
  t.tested = { ...r, review }
  writeFileSync(join(t.cwd, files[0]), 'export const n=3')
  await assert.rejects(seal(t), /已过期/)
  writeFileSync(join(t.cwd, files[0]), 'export const n=2')
  const result = await seal(t)
  assert.notEqual(result.sha, sha)
  assert.equal(git('rev-parse', 'HEAD'), sha)
  assert.equal(readFileSync(join(path, files[0]), 'utf8'), 'export const n=1')
  console.log('PASS controlled workspace, failing test, passing test, stale review refusal, isolated commit')
} finally {
  rmSync(home, { recursive: true, force: true })
}

const doc = developmentDocument(
  '## 1. 开发设计\n| 文件 | 用途 |\n|---|---|\n| src/math.js | 输入 A \\| B |\n\x60\x60\x60js\nconst n = 2\n\x60\x60\x60',
)
assert.deepEqual(
  parseBlockNote(doc.doc).blocks.map((b) => b.type),
  ['heading', 'table', 'codeBlock'],
)
console.log('PASS reviewed headings, tables and code as editable blocks')
