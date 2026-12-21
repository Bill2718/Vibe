import { client, password, origin, home } from '../scripts/local-client.mjs'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
const api = client()
await api('login', { username: 'admin', password })
const root = 'systems/1'
const coding = process.argv[2] === 'coding-live'
const development = coding || process.argv[2] === 'development-live'
const { user, systems } = await api('me')
const url = 'https://fixture.invalid/vibe-eam.git'
if (systems[0].repo && systems[0].repo.source !== url) throw Error('Existing Git binding')
const { bindingId } = await api(root + '/manage/bind', { source: url, branch: 'main' })
await api(root + '/manage/analysis', { directories: ['src'], deepseek: true, design: true, development })
const path = join(
  process.env.DSH_HOME,
  'profiles/desktop/.vibe/repos',
  createHash('sha256').update(origin).digest('hex').slice(0, 24),
  String(user.id),
  '1',
  bindingId,
)
const git = (...args) => execFileSync('git', args, { cwd: path, encoding: 'utf8' }).trim()
if (!existsSync(path)) {
  mkdirSync(join(path, 'src'), { recursive: true })
  git('init', '-qb', 'main')
  git('remote', 'add', 'origin', url)
  writeFileSync(
    join(path, 'src/orders.js'),
    `// 维修工单列表：车间筛选、分页与总数
export function listWorkshopOrders(rows, user, query) {
  const visible = rows.filter(row => user.workshops.includes(row.workshop))
  const workshop = query.workshop || user.workshops[0]
  const filtered = visible.filter(row => row.workshop === workshop)
  return { items: filtered.slice(query.offset, query.offset + query.limit), total: filtered.length }
}
`,
  )
  writeFileSync(
    join(path, 'src/filters.js'),
    `// 班组长首次进入维修工单页面，默认选择第一个授权车间
export function initialWorkshopFilter(user) {
  return { workshop: user.workshops[0], limit: 20, offset: 0 }
}
`,
  )
  writeFileSync(join(path, 'outside.js'), '// OUTSIDE_DESIGN_SCOPE')
  git('add', '.')
  git(
    '-c',
    'user.name=Vibe',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-qm',
    'EAM: scope work order list to one workshop',
  )
}
import { _electron, expect } from '@playwright/test'
import assert from 'node:assert/strict'
const sha = git('rev-parse', 'HEAD')
const versions = async () => (await api(root + '/board/requirements/1')).records
const parent = (await versions()).find((r) => r.kind === 'req' && r.version === 2)
assert.ok(parent)
const app = await _electron.launch({
  timeout: 90000,
  executablePath: process.env.VIBE_DESKTOP,
  args: ['--user-data-dir=' + home + '/electron'],
  env: { ...process.env, VIBE_HOME: '', VIBE_TEST_KB_FILE: '', VIBE_WEKNORA_FILE: '' },
})
const page = await app.firstWindow({ timeout: 90000 })
page.setDefaultTimeout(20000)
const frame = page.frameLocator('#vibe-surface')
const open = async () => {
  if (await page.locator('#vibe-surface').isVisible()) return
  await page.getByText('Vibe 工作台', { exact: true }).first().click({ timeout: 90000 })
}
const capture = async (name) => page.screenshot({ path: join(home, name + '.png') })
const start = async (label) => {
  await frame.getByText(label, { exact: true }).first().click()
  await page.locator('#vibe-surface').waitFor({ state: 'detached' })
  await turn(1)
}
const turn = async (n) => {
  await expect(page.locator('body')).toContainText(new RegExp(n + '\\s*轮\\s*\\d+\\s*步'), {
    timeout: 520000,
  })
  // A turn counter advances on admission, before the streamed preview has finished.
  await expect
    .poll(
      async () => {
        const text = await page.locator('body').innerText()
        return text.match(/用量\s*[0-9.]+[KM]?\s*tok/g)?.length ?? 0
      },
      { timeout: 520000 },
    )
    .toBeGreaterThanOrEqual(n)
  await expect(page.getByRole('button', { name: '停止生成' })).toHaveCount(0, { timeout: 15000 })
}
async function say(text, n) {
  // Never place a confirmation in a different conversation after a window switch.
  const transcript = await page.locator('body').innerText()
  assert.match(transcript, /Vibe [· ]*EAM-0001|EAM-0001/)
  assert.ok(!(await page.locator('#vibe-surface').isVisible()), '工作台已切换，请重新运行联测')
  const box = page.locator('[data-composer-input=true]').last()
  await box.fill(text)
  await box.press('Enter')
  await turn(n)
}
async function receipt(n) {
  await expect
    .poll(
      async () => {
        const rows = await api(root + '/board/records')
        return rows.records.find((r) => r[2] === 'design')?.[3]
      },
      { timeout: 60000 },
    )
    .toBe(n)
  await expect(page.locator('body')).toContainText(/EAM-0001/, { timeout: 30000 })
}
try {
  await open()
  await frame.getByLabel('账号').fill('admin')
  await frame.getByLabel('密码').fill(password)
  await frame.getByRole('button', { name: '登录', exact: true }).click()
  const board = async () => frame.getByRole('button', { name: '方案设计', exact: true }).first().click()
  await board()
  await start('AI 新建方案')
  assert.equal((await versions()).filter((r) => r.kind === 'design').length, 0)
  await capture('design-preview')
  const body = await page.locator('body').innerText()
  assert.match(body, /scopeRevision/)
  assert.match(body, /listWorkshopOrders|src\/orders\.js/)
  assert.match(body, /K1/)
  assert.match(body, /K2/)
  await say('提交方案', 2)
  await receipt(1)
  await capture('design-submitted')
  const design = (await versions()).find((r) => r.kind === 'design')
  assert.equal(design.parent, parent.id)
  const { content, knowledge } = await api(root + '/board/records/' + design.id)
  assert.equal(content.doc.blocks.filter((b) => b.type === 'heading').length, 5)
  assert.match(JSON.stringify(content), /scopeRevision/)
  assert.match(JSON.stringify(content), /listWorkshopOrders|首个授权车间|第一[个项]授权车间|user\.workshops/)
  assert.doesNotMatch(JSON.stringify(content), /OUTSIDE_DESIGN_SCOPE|蓝松柏/)
  assert.ok(knowledge.references.length >= 2)
  assert.ok(knowledge.prior.references.some((r) => r.state === '已复核' && r.note.includes('撤权')))
  for (const { ref } of knowledge.references)
    assert.equal((await api(root + '/records/' + design.id + '/knowledge/' + ref)).changed, false)
  const proof = await api(root + '/design-analysis/evidence/' + design.id)
  assert.equal(proof.uses[0].sha, sha)
  assert.ok(proof.uses[0].references.some((r) => r.path === 'src/orders.js'))
  assert.ok(proof.uses[0].references.every((r) => r.path.startsWith('src/')))
  console.log('PASS real desktop EAM V2 → design V1, five chapters, KB sources and Git', sha)
  if (development) {
    await open()
    await frame.getByRole('button', { name: '代码开发', exact: true }).first().click()
    await start('AI 开发设计')
    let attempt = 1
    let preview = await page.locator('body').innerText()
    const ready = () =>
      /提交开发设计/.test(preview) &&
      /resolveWorkshopScope/.test(preview) &&
      !/未通过评审|评审未通过|未进入待确认|无法提交|评审未完成|本轮不提示|状态为 needs-revision/.test(preview)
    while (!ready() && attempt < 3) {
      await say(
        '调用 vibe_dev design 修订前轮问题并复审。以授权代码为准，新增状态转换纯函数验证分页重置，兼容旧字符串，覆盖伪造权限版本，逐项列明可执行用例。通过后展示全部知识处理意见并等待确认。',
        ++attempt,
      )
      preview = await page.locator('body').innerText()
    }
    assert.ok(ready(), '未取得待确认开发设计')
    assert.match(preview, /resolveWorkshopScope/)
    assert.match(preview, /提交开发设计/)
    assert.equal(
      (await versions()).some((r) => r.kind === 'devDesign'),
      false,
    )
    await capture('development-preview')
    await say('提交开发设计', attempt + 1)
    const rows = await versions()
    const td = rows.find((r) => r.kind === 'devDesign')
    assert.equal(td?.parent, design.id)
    assert.equal(td.version, 1)
    const detail = await api(root + '/board/records/' + td.id)
    const trace = detail.content.developmentSession
    assert.equal(trace.sha, sha)
    assert.ok(trace.references.some((r) => r.path === 'src/orders.js'))
    assert.ok(trace.references.every((r) => r.path.startsWith('src/')))
    const text = JSON.stringify(detail.content.doc)
    for (const term of [
      'resolveWorkshopScope',
      'scopeRevision',
      'listWorkshopOrders',
      'initialWorkshopFilter',
    ])
      assert.ok(text.includes(term), term)
    assert.ok(!/OUTSIDE_DESIGN_SCOPE|蓝松柏/.test(text), '开发设计中存在越界内容或联调标记')
    for (const previous of [detail.knowledge.prior, detail.knowledge.requirementPrior])
      assert.ok(previous.references.some((r) => r.state === '已复核'))
    const titles = []
    for (const { ref } of detail.knowledge.references) {
      const source = await api(root + '/records/' + td.id + '/knowledge/' + ref)
      assert.equal(source.changed, false)
      titles.push(source.title)
    }
    for (const title of ['工单权限', '工单查询设计规范', '维修工单开发规范'])
      assert.ok(
        titles.some((t) => t.includes(title)),
        title,
      )
    assert.equal(
      rows.some((r) => r.kind === 'dev'),
      false,
    )
    assert.equal(git('rev-parse', 'HEAD'), sha)
    assert.equal(git('status', '--porcelain'), '')
    await capture('development-submitted')
    console.log('PASS development design V1, both upstream reviews, WeKnora sources and unchanged Git', sha)
    if (coding) {
      await open()
      await frame.getByRole('button', { name: '代码开发', exact: true }).first().click()
      await start('AI 编码与自测')
      await say(
        '本轮范围：仅验证已授权的 src 文件和单元测试，按开发设计使用可信快照，权限版本原样返回。权限快照生成和界面均为外部依赖，保留未测。测试须覆盖制度中的 pageAfterScope。',
        2,
      )
      await say('确认开发设计，开始编码和自测', 3)
      let n = 3
      const tested = async () => {
        const body = (await page.locator('body').innerText()).split('已完成，用时').at(-1)
        return (
          /提交代码并登记开发/.test(body) &&
          /pageAfterScope/.test(body) &&
          !/评审未通过|审查未通过|仍有阻断/.test(body)
        )
      }
      while (!(await tested()) && n < 5) {
        const latest = (await page.locator('body').innerText()).split('已完成，用时').at(-1)
        if (/契约冲突|达到.*上限|三轮.*未通过|请重新评估开发设计/.test(latest)) break
        const confirmation = /确认开发设计，开始编码和自测/.test(latest) && !/已开始编码|已创建独立/.test(latest)
        await say(confirmation ? '确认开发设计，开始编码和自测' : '继续编码和自测', ++n)
      }
      assert.ok(await tested(), '未取得审核通过的自测结果')
      assert.equal(
        (await versions()).some((r) => r.kind === 'dev'),
        false,
      )
      await capture('coding-tested')
      await say('提交代码并登记开发', ++n)
      const { checkDelivery } = await import('./coding-knowledge-live.mjs')
      await checkDelivery({ api, root, td, sha, local: join(process.env.DSH_HOME, 'profiles/desktop/.vibe') })
      assert.equal(git('rev-parse', 'HEAD'), sha)
      assert.equal(git('status', '--porcelain'), '')
      await capture('coding-submitted')
    }
  }
} catch (error) {
  await capture('failure').catch(() => {})
  console.error(
    (
      await page
        .locator('body')
        .innerText({ timeout: 2000 })
        .catch(() => '')
    ).slice(-450),
  )
  throw error
} finally {
  const timeout = setTimeout(() => app.process().kill('SIGKILL'), 12000)
  try {
    await app.close()
  } finally {
    clearTimeout(timeout)
  }
}
