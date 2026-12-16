// Run only in an isolated Vibe QA instance with the desktop DSH running.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { client, password, source } from '../scripts/local-client.mjs'

const api = client(),
  user = client()
await api('login', { username: 'admin', password })
const nonce = randomUUID()
const username = 'ai' + nonce.slice(0, 6)
const { id: uid } = await api('users', { name: '分析验收', username, password: nonce })
await user('login', { username, password: nonce })
const repo = join(source, username)
mkdirSync(repo, { recursive: true })
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
git('init', '-q', '-b', 'main')

function commit(limit) {
  writeFileSync(
    join(repo, 'documents.js'),
    `const form = '<input aria-label="需求标题" maxlength="${limit}">' `,
  )
  git('add', 'documents.js')
  git('-c', 'user.name=Vibe QA', '-c', 'user.email=qa@example.invalid', 'commit', '-qm', 'edit field')
  return git('rev-parse', 'HEAD')
}
const v1 = commit(180)
const binding = { source: repo, branch: 'main' }
async function system(suffix) {
  const { id } = await api('systems', {
    code: username + suffix,
    name: '需求分析隔离验证',
    description: '需求管理',
  })
  const prefix = 'systems/' + id + '/'
  await api(prefix + 'manage/bind', binding)
  await api(prefix + 'manage/member', { uid, roles: ['req'] })
  await api(prefix + 'manage/analysis', { directories: ['.'] }, 400)
  await api(prefix + 'manage/analysis', { deepseek: true, directories: ['.'] })
  return prefix
}
const a = await system('A'),
  b = await system('B')
const prompt = {
  mode: 'create',
  base: 0,
  messages: [
    '请直接生成需求标题长度提示的详细需求。新建和修改需求时始终在需求标题输入框右侧显示标题长度上限，保留既有上限，不做字数实时统计。提示须包含当前代码的具体上限数字。其他需求都已确认，只填写详细需求。',
  ],
  targets: [{ id: 'detail', kind: 'detail', value: '' }],
}
const first = await user(a + 'analysis', prompt)
console.log('first', first.findings)
assert.match(first.findings.join(' '), /180/)
assert.ok(first.suggestions.length)
assert.match(first.suggestions[0].after, /180/)
assert.doesNotMatch(first.suggestions[0].after, /验收场景|新增字段/)
const verify = { ticket: first.ticket }
await user(a + 'analysis/verify', verify)
await user(b + 'analysis/verify', verify, 409)
await user(b + 'analysis', { ...prompt, session: first.session }, 409)
await user(a + 'manage/analysis', { deepseek: true, directories: ['.'] }, 403)
await api(a + 'manage/analysis', { deepseek: true, directories: ['../'] }, 400)
const save = async (reply, base, num) =>
  user(a + 'records', {
    kind: 'req',
    num,
    base,
    analysis: reply.ticket,
    content: {
      title: '需求标题提示',
      doc: {
        type: 'blocknote',
        version: 1,
        blocks: [
          { type: 'paragraph', content: [{ type: 'text', text: reply.suggestions[0].after, styles: {} }] },
        ],
      },
    },
  })
const old = await save(first, 0)
await user(a + 'analysis/evidence/' + old.id, undefined, 403)
const v2 = commit(156)
await api(a + 'manage/sync', {})
await user(a + 'analysis/verify', verify, 409)
const next = await user(a + 'analysis', {
  ...prompt,
  num: old.num,
  base: 1,
  mode: 'revise',
  targets: [{ id: 'detail', kind: 'detail', value: first.suggestions[0].after }],
  messages: [...prompt.messages, '只修改详细需求。现在代码基线已变更，请把原数字改为新基线的上限值。'],
})
console.log('next', next.findings)
assert.match(next.findings.join(' '), /156/)
assert.ok(next.suggestions.length)
assert.match(next.suggestions[0].after, /156/)
assert.doesNotMatch(next.suggestions[0].after, /180/)
const fresh = await save(next, 1, old.num)
for (const [row, sha] of [
  [old, v1],
  [fresh, v2],
]) {
  const trace = await api(a + 'analysis/evidence/' + row.id)
  assert.equal(trace.sha, sha)
  assert.ok(trace.facts.length > 0)
  assert.ok(trace.references.every((r) => !r.content))
  assert.equal(await api(b + 'analysis/evidence/' + row.id), null)
}
await api(a + 'manage/bind', binding)
assert.deepEqual((await api(a + 'settings')).directories, [])
await api(a + 'manage/member', { uid, roles: [] })
await user(a + 'analysis', prompt, 403)
await user(a + 'analysis/verify', { ticket: next.ticket }, 403)
console.log(
  'PASS two fixed commits, distinct trace per record, revocation, cross-system isolation, rebind reset',
  v1,
  v2,
)
