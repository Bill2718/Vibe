// Run with Node 24 against the EAM exercise checkout. Read only the authorized src tree.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
const cwd = process.argv[2]
assert.ok(cwd, '需要 EAM 演练仓库路径')
const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trimEnd()
const sha = '857409e61675fa030c77ebdcba1d3c9fe7e71aad'
const base = 'dc4ab5da6356481a23aaf77127669c2d5b134aea'
assert.equal(git('show', '--no-patch', '--format=%H %P', sha), sha + ' ' + base)
assert.equal(git('rev-parse', 'main'), sha)
const names = ['filters.js', 'filters.test.js', 'orders.js', 'orders.test.js']
assert.deepEqual(git('ls-tree', '--name-only', sha + ':src').split('\n'), names)
console.log(new Date().toISOString(), process.version, 'main', sha, 'base', base)
console.log(git('diff', '--name-status', base, sha, '--', 'src'))
const dir = mkdtempSync(join(tmpdir(), 'eam-st-'))
try {
  for (const name of names)
    writeFileSync(join(dir, name), execFileSync('git', ['show', sha + ':src/' + name], { cwd }))
  const tap = execFileSync(
    process.execPath,
    [
      '--test',
      '--test-reporter=tap',
      '--test-isolation=none',
      ...names.filter((n) => n.endsWith('.test.js')),
    ],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.match(tap, /# pass 14\b/)
  console.log(tap.slice(tap.lastIndexOf('1..14')).trim())
  const { initialWorkshopFilter: init, resetOffsetOnWorkshopChange: reset } = await import(
    pathToFileURL(join(dir, 'filters.js'))
  )
  const { listWorkshopOrders: list } = await import(pathToFileURL(join(dir, 'orders.js')))
  const rows = 'C1 A1 B1 A2'.split(' ')
  const user = { workshops: ['A', 'B'], scopeRevision: 'r1' }
  const reduced = { workshops: ['A'], scopeRevision: 'r2' }
  function observe(u, q, data = rows) {
    const { items, total, scopeRevision } = list(
      data.map((id) => ({ id, workshop: id[0] })),
      u,
      q,
    )
    return [items.map((x) => x.id), total, scopeRevision]
  }
  function check(id, actual, expected) {
    assert.deepEqual(actual, expected, id)
    console.log(id, 'PASS', JSON.stringify(actual))
  }
  const enter = (u) => [init(u).workshop, ...observe(u, init(u))]
  check('TC-01', enter(user), [['A', 'B'], ['A1', 'B1', 'A2'], 3, 'r1'])
  check('TC-02', enter(reduced), [['A'], ['A1', 'A2'], 2, 'r2'])
  check('TC-03', enter({ workshops: [], scopeRevision: 'r3' }), [[], [], 0, 'r3'])
  check('TC-04', observe(reduced, { workshop: ['B', 'A', 'C'], scopeRevision: 'forged' }), [
    ['A1', 'A2'],
    2,
    'r2',
  ])
  const offset = reset(1, init(user).workshop, 'A')
  check('TC-05', [offset, ...observe(user, { workshop: 'A', offset })], [0, ['A1', 'A2'], 2, 'r1'])
  check(
    'TC-06',
    [enter(user), enter(reduced)],
    [
      [['A', 'B'], ['A1', 'B1', 'A2'], 3, 'r1'],
      [['A'], ['A1', 'A2'], 2, 'r2'],
    ],
  )
  check('TC-07', observe(user, { workshop: [] }), [[], 0, 'r1'])
  const page = { workshop: 'ALL', offset: 1, limit: 1 }
  check('TC-08', observe(user, page, ['C1', 'A1', 'B1', 'C2', 'A2']), [['B1'], 3, 'r1'])
  const stale = { ...page, workshop: ['A', 'B'], scopeRevision: 'r1' }
  check(
    'TC-09',
    [observe(user, page), observe(reduced, stale), observe(reduced, { workshop: 'B' })],
    [
      [['B1'], 3, 'r1'],
      [['A2'], 2, 'r2'],
      [[], 0, 'r2'],
    ],
  )
  console.log('TC-10 BLOCKED 缺少列表组件与浏览器入口。')
  console.log('TC-11 BLOCKED 缺少真实授权服务、版本生成与客户端缓存实现。')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
