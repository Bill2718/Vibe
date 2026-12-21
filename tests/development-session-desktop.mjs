import { writeFileSync, readFileSync, readdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fixture } from './design-session-fixture.mjs'
import { join } from 'node:path'
import { _electron, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { client, password, home } from '../scripts/local-client.mjs'

const api = client()
await api('login', { username: 'admin', password })
const { id } = await api('systems', { name: '设备运维演练', code: 'EAM', description: '管理工单列表' })
const root = 'systems/' + id
const versions = async () => (await api(root + '/board/requirements/1')).records
const read = async (record) => (await api(root + '/board/records/' + record.id)).content
const local = join(process.env.DSH_HOME, 'profiles/desktop/.vibe')
const { parent, git, scope, commit, upgrade } = await fixture(api, root, local)
const repo = git('rev-parse', '--show-toplevel')
writeFileSync(
  join(repo, 'src/orders.js'),
  "// 工单筛选。rows 已按访问权限过滤。唯一调用方为菜单列表。\nexport function orchidFilter492(rows, mode = 'all') {\n  return mode === 'all' ? rows : rows.filter(row => row.status === mode)\n}\n",
)
git('add', 'src/orders.js')
commit()
const sha = git('rev-parse', 'HEAD')
writeFileSync(join(repo, 'src/orders.js'), '// DIRTY_ONLY')
await api(root + '/manage/analysis', { ...scope, development: true })
const design = await api(root + '/records', {
  kind: 'design',
  num: 1,
  base: 0,
  parent: parent.id,
  content: {
    business: '菜单列表仅调用工单筛选函数，输入已按权限过滤，数据不落库。',
    technical:
      'D-01 只修改 src/orders.js 现有导出函数的缺省 mode 为 pending，pending 只保留 open 和 active，显式 all 返回原数组，其他 mode 保持原按状态匹配。不修改入参。',
    ui: '本模块只负责纯函数，无界面改动。',
    tasks: 'D-01 修改默认筛选并新增 src/orders.test.mjs 使用 node:test 和 node:assert/strict，不增依赖。',
    verify:
      'AC-01 默认和显式 pending，AC-02 all，回归其他状态、空列表。Node 24 直接运行 node --test --test-isolation=none src/orders.test.mjs。',
  },
})
await upgrade()
const app = await _electron.launch({
  timeout: 90000,
  executablePath: process.env.VIBE_DESKTOP,
  args: ['--user-data-dir=' + home + '/electron'],
  env: { ...process.env, VIBE_HOME: '' },
})
const page = await app.firstWindow({ timeout: 90000 })
page.setDefaultTimeout(20000)
const frame = page.frameLocator('#vibe-surface')
const open = async () => {
  await page.getByText('Vibe 工作台', { exact: true }).first().click({ timeout: 90000 })
  await frame.locator('nav,[name=username]').first().waitFor({ state: 'visible', timeout: 90000 })
}
const capture = async (name) =>
  page.screenshot({ path: '.local/development-session-screens/' + name + '.png', timeout: 60000 })
const start = async (label) => {
  await frame.getByText(label, { exact: true }).first().click()
  await page.locator('#vibe-surface').waitFor({ state: 'detached' })
  await turn(1)
}
const turn = async (n) => {
  await expect(page.locator('body')).toContainText(new RegExp(n + '\\s*轮\\s*\\d+\\s*步'), {
    timeout: 260000,
  })
  // A turn counter advances on admission, before the streamed preview has finished.
  await expect
    .poll(
      async () => {
        const text = await page.locator('body').innerText()
        return text.match(/用量\s*[0-9.]+[KM]?\s*tok/g)?.length ?? 0
      },
      { timeout: 260000 },
    )
    .toBeGreaterThanOrEqual(n)
  await expect(page.getByRole('button', { name: '停止生成' })).toHaveCount(0, { timeout: 15000 })
}
async function say(text, n) {
  const box = page.locator('[data-composer-input=true]').last()
  await box.fill(text)
  await box.press('Enter')
  await turn(n)
}
try {
  await open()
  await frame.getByLabel('账号').fill('admin')
  await frame.getByLabel('密码').fill(password)
  await frame.getByRole('button', { name: '登录', exact: true }).click()
  await frame.getByRole('button', { name: '代码开发', exact: true }).first().click()
  await frame.getByText('AI 开发设计', { exact: true }).first().waitFor()
  await capture('00-board')
  await start('AI 开发设计')
  await capture('01-design')
  assert.equal((await versions()).length, 3)
  await say('提交开发设计', 2)
  const td = (await versions()).find((r) => r.kind === 'devDesign')
  assert.equal(td?.parent, design.id)
  const detail = await read(td)
  assert.equal(detail.developmentSession.sha, sha)
  assert.match(JSON.stringify(detail), /orchidFilter492/)
  assert.doesNotMatch(JSON.stringify(detail), /DIRTY_ONLY|OUTSIDE_SCOPE|导出报表/)
  await capture('02-saved')
  console.log('PASS reviewed development design', td.id, 'parent', design.id, 'base', sha)
  await open()
  await frame.getByRole('button', { name: '代码开发', exact: true }).first().click()
  await start('AI 编码与自测')
  await capture('02-resume')
  await say('确认开发设计，开始编码和自测', 2)
  await capture('03-tested')
  assert.equal((await versions()).length, 4)
  const preview = await page.locator('body').innerText()
  assert.ok(preview.includes('提交代码并登记开发'), '自测或独立审查尚未完成，请核对 03-tested 的反馈')
  await say('提交代码并登记开发', 3)
  await capture('04-receipt')
  const dev = (await versions()).find((r) => r.kind === 'dev')
  assert.equal(dev?.parent, td.id)
  const result = await read(dev)
  assert.match(result.changes, /Git 核验的变更文件\s+src\/orders\.js、src\/orders\.test\.mjs/)
  const parentDir = join(local, 'development', '1', String(id))
  const cwd = join(parentDir, readdirSync(parentDir)[0])
  const run = (cmd, ...args) =>
    execFileSync(
      cmd === 'node' ? '/usr/bin/sandbox-exec' : cmd,
      cmd === 'node'
        ? [
            '-p',
            '(version 1)(allow default)(deny network* file-write* process-fork)',
            process.execPath,
            '--permission',
            '--allow-fs-read=' + cwd,
            ...args,
          ]
        : args,
      { cwd, env: { PATH: process.env.PATH }, encoding: 'utf8' },
    ).trim()
  assert.equal(run('git', 'rev-parse', 'HEAD'), result.git.sha)
  assert.equal(run('git', 'rev-parse', 'HEAD^'), sha)
  assert.equal(run('git', 'status', '--porcelain'), '')
  assert.equal(git('rev-parse', 'HEAD'), sha)
  assert.equal(readFileSync(join(repo, 'src/orders.js'), 'utf8'), '// DIRTY_ONLY')
  assert.match(result.self, /# pass [1-9]/)
  assert.match(
    run('node', '--test', '--test-isolation=none', '--test-reporter=tap', 'src/orders.test.mjs'),
    /# fail 0/,
  )
  run(
    'node',
    '--input-type=module',
    '-e',
    `import {orchidFilter492 as f} from './src/orders.js';import assert from 'node:assert/strict';const rows=['open','closed','active'].map(status=>({status}));assert.deepEqual(f(rows),[rows[0],rows[2]]);assert.equal(f(rows,'all'),rows);assert.deepEqual(f(rows,'pending'),f(rows));assert.deepEqual(f(rows,'closed'),[rows[1]]);assert.deepEqual(f([]),[])`,
  )
  writeFileSync(
    '.local/development-session-screens/commit.patch',
    run('git', 'format-patch', '-1', '--stdout') + '\n',
  )
  writeFileSync(
    '.local/development-session-screens/records.json',
    JSON.stringify({ design: detail, development: result }, null, 2),
  )
  console.log('PASS independent assertions and Git', result.git.sha, result.self)
  await say('提交代码并登记开发', 4)
  assert.equal((await versions()).length, 5)
  await open()
  await frame.getByRole('button', { name: '代码开发', exact: true }).first().click()
  await frame.locator('#adminTools').getByText('开发记录', { exact: true }).click()
  await frame.locator('tbody tr').first().getByText(/1 次/).first().click()
  await frame
    .getByText(/# pass/)
    .first()
    .waitFor()
  await capture('05-detail')
  console.log('PASS repeat and detail')
  await frame.getByLabel('返回 DSH').click()
  await page.getByText('新会话', { exact: true }).first().click()
  await page.getByText('探索未至之境', { exact: true }).first().waitFor()
  await say('连接 Vibe，查询我在 EAM 提交的开发设计和开发记录，列出编号和版本。', 1)
  await expect(page.locator('body')).toContainText(/EAM-0001|开发设计.{0,15}1/)
  const mine = await api(root + '/development-session/mine')
  assert.equal(mine.records[0].sha, result.git.sha)
  assert.deepEqual(
    mine.records.map((r) => r.title),
    ['工单筛选', '工单筛选'],
  )
  await capture('06-query')
  console.log('PASS ordinary DSH development query')
} catch (error) {
  await capture('failure').catch(() => console.warn('无法保存错误截图'))
  throw error
} finally {
  const timeout = setTimeout(() => app.process().kill('SIGKILL'), 12000)
  try {
    await app.close()
  } finally {
    clearTimeout(timeout)
  }
}
