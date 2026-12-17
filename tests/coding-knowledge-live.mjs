import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { readdirSync } from 'node:fs'

export async function checkDelivery({ api, root, td, sha, local }) {
  const rows = (await api(root + '/board/requirements/1')).records.filter((r) => r.kind === 'dev')
  assert.equal(rows.length, 1)
  const [record] = rows
  assert.equal(record.parent, td.id)
  const { content, knowledge } = await api(root + '/board/records/' + record.id)
  assert.equal(content.developmentSession.sha, sha)
  assert.match(content.self, /# pass [1-9]/)
  assert.match(content.self, /# fail 0/)
  assert.match(content.self, /pageAfterScope/)
  assert.match(content.notes, /独立审查通过/)
  for (const prior of [knowledge.requirementPrior, knowledge.prior, knowledge.developmentPrior])
    assert.ok(prior.references.length && prior.references.every((r) => r.state === '已复核'))
  const titles = []
  for (const r of knowledge.references) {
    const source = await api(root + '/records/' + record.id + '/knowledge/' + r.ref)
    assert.equal(source.changed, false)
    titles.push(source.title)
    assert.ok(r.note && r.target)
  }
  for (const title of ['工单权限', '工单查询设计规范', '维修工单开发规范', '工单编码与自测规范'])
    assert.ok(
      titles.some((t) => t.includes(title)),
      title,
    )
  const dir = join(local, 'development', String(record.uid), root.split('/')[1])
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  const cwd = readdirSync(dir)
    .map((name) => join(dir, name))
    .find((d) => git(d, 'rev-parse', 'HEAD') === content.git.sha)
  assert.ok(cwd)
  assert.equal(git(cwd, 'rev-parse', 'HEAD^'), sha)
  assert.equal(git(cwd, 'status', '--porcelain'), '')
  assert.equal(git(cwd, 'remote'), '')
  const files = git(cwd, 'diff', '--name-only', sha, 'HEAD').split('\n')
  assert.ok(files.every((f) => f.startsWith('src/')))
  const tests = files.filter((f) => /\.(test|spec)\.[cm]?js$/.test(f))
  assert.ok(tests.length)
  const run = (...args) =>
    execFileSync(
      '/usr/bin/sandbox-exec',
      [
        '-p',
        '(version 1)(allow default)(deny network* file-write* process-fork)',
        process.execPath,
        '--permission',
        '--allow-fs-read=' + cwd,
        ...args,
      ],
      { cwd, env: { PATH: process.env.PATH }, encoding: 'utf8' },
    )
  const tap = run('--test', '--test-isolation=none', '--test-reporter=tap', ...tests)
  assert.match(tap, /# fail 0/)
  assert.match(tap, /^ok \d+ - .*pageAfterScope/m)
  run(
    '--input-type=module',
    '-e',
    `
    import assert from 'node:assert/strict'
    import {listWorkshopOrders as list} from './src/orders.js'
    const rows=['C1','A1','B1','C2','A2'].map(id=>({id,workshop:id[0]}))
    const user={workshops:['A','B'],scopeRevision:'verified'}
    const query={limit:1,offset:1,scopeRevision:'forged'}
    const result=list(rows,user,query)
    assert.deepEqual(result.items,[rows[2]])
    assert.equal(result.total,3)
    assert.equal(result.scopeRevision,'verified')
    for(const workshops of [[],['A']]){
      const revoked=list(rows,{...user,workshops},{workshop:['B'],offset:0,limit:20})
      assert.deepEqual(revoked.items,[])
      assert.equal(revoked.total,0)
    }
    assert.equal(list(rows,user,{workshop:[],offset:0,limit:20}).total,0)
  `,
  )
  console.log(
    'PASS coding, three upstream reviews, fresh sources, isolated Git commit and independent assertions',
    content.git.sha,
    files,
    titles,
  )
  return { cwd, tap, record, content, knowledge }
}
