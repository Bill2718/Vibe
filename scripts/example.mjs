// Optional isolated walkthrough. Only populate an empty demo profile.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { client, password, source, home } from './local-client.mjs'
import assert from 'node:assert/strict'
import { shift } from '../web/calendar.js'
const now = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })
const day = (n) => shift(now, n)
const period = (from, to, done) => ({
  base: 0,
  owner: 1,
  ps: day(from),
  pe: day(to),
  started: day(from),
  finished: done === undefined ? undefined : day(done),
})
assert.equal(home, resolve('.local/demo'))
const api = client()
await api('login', { username: 'admin', password })
assert.equal((await api('me')).systems.length, 0, '演示环境已有数据，跳过初始化')
mkdirSync(source, { recursive: true })
const git = (...args) => execFileSync('git', args, { cwd: source, encoding: 'utf8' }).trim()
git('init', '-q', '-b', 'main')
function revision(value, message) {
  writeFileSync(join(source, 'filters.json'), JSON.stringify(value, null, 2))
  git('add', 'filters.json')
  git('-c', 'user.name=Vibe Demo', '-c', 'user.email=demo@example.invalid', 'commit', '-qm', message)
  return git('rev-parse', 'HEAD')
}
const first = revision({ default: 'open' }, '工单默认显示未完成')
const second = revision({ default: 'open', retainOnRefresh: true }, '刷新后保留显式选择')
async function system(code, name, description, roles) {
  const { id } = await api('systems', { code, name, description, timing: period(-20, -18, -18) })
  const prefix = 'systems/' + id + '/'
  await api(prefix + 'manage/member', { uid: 1, roles })
  await api(prefix + 'manage/bind', { source, branch: 'main' })
  return prefix + 'records'
}
const eam = await system('EAM', '设备运维系统 · 示例', '管理设备维修工单、班组派工与维修记录。', [
  'admin',
  'req',
  'design',
  'dev',
  'test',
])
const qa = await system(
  'QMS',
  '质量管理系统 · 示例',
  '质量管理演示环境。管理员在此系统仅有需求和设计两项业务权限。',
  ['admin', 'req', 'design'],
)
const add = (title, detail, where = eam) =>
  api(where, {
    kind: 'req',
    base: 0,
    timing: period(-17, -14, -14),
    content: { title, background: '', goal: '', detail, cases: [], notes: '' },
  })
await add('检验批增加供应商筛选', '在来料检验列表按供应商名称筛选检验批。', qa)
await add('工单列表默认只看未完成工单', '列表初次打开时只显示待接单、处理中、待验收的工单。')
await add('维修记录按班组导出', '班组长可以导出本班组的维修工单，并按日期区间筛选。')
await add('设备停机提醒值班人员', '检测到设备意外停机时，在站内消息中提示当前班次的值班人员。')
await add('按产线汇总月度维修工时', '在月度报表按车间和产线展示维修总工时及工单数。')
const plan = eam.replace('/records', '/schedule')
await api(plan, { num: 2, kind: 'dev', ...period(-6, -2) })
await api(plan, { num: 2, kind: 'test', ...period(0, 2) })
await api(plan, { num: 3, kind: 'design', ...period(-3, 1) })
const rows = await api(eam)
const req = rows.find((r) => r.num === 1)
const setup = {
  kind: 'design',
  base: 0,
  timing: period(-13, -9, -10),
  content: {
    business: '从菜单进入时默认选中未完成，允许手动切换到全部。',
    technical: '初始化列表筛选值，沿用现有数据权限。',
    ui: '在工单列表顶部保留状态筛选。',
    tasks: '更新筛选器初始化逻辑和回归用例。',
    verify: '使用一条待处理和一条已关闭的工单验证。',
  },
}
await api(eam, {
  ...setup,
  num: 2,
  parent: rows.find((r) => r.num === 2).id,
  content: {
    business: '按班组范围生成维修记录表。',
    technical: '沿用数据权限，导出时校验所选时间范围。',
    ui: '在列表提供导出按钮。',
    tasks: '补充导出功能。',
    verify: '核对导出范围与列表一致。',
  },
})
await api(eam, { ...setup, num: 1, parent: req.id })
const current = await api(eam, {
  kind: 'req',
  num: 1,
  base: 1,
  content: {
    ...req.content,
    background: '历史工单和待办混在一起，每天都需要重新筛选。',
    goal: '让维修人员更快找到要跟进的工单。',
    detail: '默认仅显示未完成工单。手动切换为全部后，刷新页面保留选择。',
    cases: [
      { scene: '首次从菜单进入', expected: '显示未完成工单' },
      { scene: '切换至全部后刷新', expected: '保留全部' },
    ],
  },
})
const solution = await api(eam, {
  ...setup,
  timing: undefined,
  num: 1,
  base: 1,
  parent: current.id,
  content: { ...setup.content, technical: '优先读取路由中的显式选择，没有选择时使用未完成。' },
})
for (const [i, sha] of [first, second].entries()) {
  const dates = {}
  for (const kind of ['dev', 'test']) {
    const next = kind === 'dev' ? period(-3, -2, -2) : period(-1, 0, 0)
    if (!i) dates[kind] = kind === 'dev' ? period(-9, -6, -6) : period(-5, -4, -4)
    else {
      const slot = (await api(plan)).times.find((t) => t.num === 1 && t.kind === kind)
      const added = await api(plan, {
        ...next,
        kind,
        num: 1,
        id: slot.id,
        base: slot.revision,
        action: 'next',
      })
      dates[kind] = { id: added.id, base: added.revision }
    }
  }
  const development = await api(eam, {
    kind: 'dev',
    timing: dates.dev,
    num: 1,
    base: i,
    parent: solution.id,
    content: {
      sha,
      changes: i ? '刷新时保留手动选择。' : '调整列表默认状态。',
      self: '已检查筛选配置。',
      notes: '示例记录，仅供界面体验。',
    },
  })
  await api(eam, {
    kind: 'test',
    timing: dates.test,
    num: 1,
    base: i,
    parent: development.id,
    content: {
      environment: '示例环境 · 演示数据',
      cases: [{ scene: '切换全部后刷新', expected: '保留全部', actual: i ? '保留全部' : '恢复为未完成' }],
      issues: i ? '' : '刷新后状态丢失',
      result: i ? '通过' : '未通过',
    },
  })
}
writeFileSync(join(home, '.seeded'), 'v0.3')
console.log('已建独立示例，含四条设备需求、一次修复及两轮测试记录。')
