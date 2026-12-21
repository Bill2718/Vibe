import { chromium } from '@playwright/test'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { openWorkbench, password, source, home, origin, client } from '../scripts/local-client.mjs'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'

const git = (...args) => execFileSync('git', args, { cwd: source, encoding: 'utf8' }).trim()
const commit = (message, file) => {
  writeFileSync(join(source, 'filter.txt'), file)
  git('add', 'filter.txt')
  git('-c', 'user.name=Demo', '-c', 'user.email=demo@example.invalid', 'commit', '-qm', message)
  return git('rev-parse', 'HEAD')
}
mkdirSync(source, { recursive: true })
git('init', '-q', '-b', 'main')
const sha1 = commit('工单列表增加未完成筛选', 'open')
const admin = client(),
  staff = client()
const pass = randomBytes(15).toString('hex')
await admin('me', undefined, 401)
await admin('login', { username: 'admin', password })
const b = await chromium.launch({ channel: 'chrome' })
const p = await b.newPage({ viewport: { width: 1360, height: 840 } })
const errors = []
p.on('console', (m) => {
  if (m.type() === 'error' && /Content Security Policy|Uncaught|React error/.test(m.text()))
    errors.push(m.text().slice(0, 100))
})
p.on('pageerror', (e) => errors.push(e.message))
p.on('response', (r) => {
  if (r.status() >= 400 && r.url().includes('/vibe/api/') && !r.url().endsWith('me'))
    console.log('HTTP', r.status(), r.url())
})
p.setDefaultTimeout(25000)
const w = p.frameLocator('#vibe-surface')
const btn = (name, root = w) => root.getByRole('button', { name, exact: true })
const click = (name, root) => btn(name, root).first().click()
const form = w.locator('dialog[open]')
const field = (name) => form.locator('[name="' + name + '"]').first()
async function checkEditorActions() {
  for (const [width, height] of [[320, 568], [390, 844], [768, 720], [1024, 620]]) {
    await p.setViewportSize({ width, height })
    const blocked = await form.locator('footer button').evaluateAll(async buttons => {
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
      return buttons.filter(button => {
        if (!button.getClientRects().length) return false
        const { left, top, width, height } = button.getBoundingClientRect()
        return !button.contains(document.elementFromPoint(left + width / 2, top + height / 2))
      }).map(button => button.textContent)
    })
    assert.deepEqual(blocked, [], 'editor actions at ' + width + 'x' + height)
    assert.ok(await form.locator('footer [type=submit]').isVisible())
  }
  await p.setViewportSize({ width: 1360, height: 840 })
}
const fill = (name, value) => field(name).fill(value)
const save = async (label) => {
  await click(label, form)
  await form.waitFor({ state: 'hidden' })
  await w.locator('#message').waitFor({ state: 'visible' })
  await w.locator('#message').evaluate((n) => (n.hidden = true))
}
const accountAction = async (label) => {
  await w.locator('#account summary').click()
  await click(label, w.locator('#account'))
}
const reader = w.locator('#reader:not([hidden])')
const nav = async (label) => {
  if (label === '账号管理') await accountAction(label)
  else await click(label, w.locator('nav'))
  await w.locator('main[aria-label="' + label + '"]').waitFor()
}
const shot = async (name) => {
  await p.waitForTimeout(300)
  await p.screenshot({ path: join(home, name + '.png') })
}
const body = form.locator('.bn-mantine .bn-editor[contenteditable=true]')
const write = async (loc, value) => {
  await loc.click()
  await p.keyboard.press('Meta+ArrowLeft')
  await p.keyboard.press('Meta+Shift+ArrowRight')
  await p.keyboard.insertText(value)
}
const paragraph = (name) =>
  body
    .locator('.bn-block-outer')
    .filter({ hasText: name })
    .locator('xpath=following-sibling::div[1]')
    .locator('.bn-inline-content')
    .first()
const menu = w.locator('.bn-floating')
const tableCommand = async (loc, column, label) => {
  await loc.click()
  await loc.hover()
  const handle = menu.locator(
    column ? '.bn-table-handle[style*=rotate]' : '.bn-table-handle:not([style*=rotate])',
  )
  await handle.click()
  await menu.getByText(label, { exact: true }).click()
  await menu.locator('.bn-table-handle-menu').waitFor({ state: 'hidden' })
}
const cell = (i) => body.locator('td').nth(i)
const addNote = (c, value) => ({
  ...c,
  doc: {
    ...c.doc,
    blocks: [...c.doc.blocks, { type: 'paragraph', content: [{ type: 'text', text: value, styles: {} }] }],
  },
})
const csv = Buffer.from('检查项,结果\n筛选,已核对\n')
let screenshot
async function pasteScreen() {
  await p.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin })
  await p.evaluate(async (encoded) => {
    const bytes = Uint8Array.from(atob(encoded), (x) => x.charCodeAt(0))
    await navigator.clipboard.write([
      new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) }),
    ])
  }, screenshot.toString('base64'))
  await p.keyboard.press('Meta+v')
  await body.locator('img.bn-visual-media').first().waitFor()
  await body
    .locator('img.bn-visual-media')
    .first()
    .evaluate((img) => img.decode())
}
async function attach(label, location) {
  await location.click()
  await p.keyboard.press('Meta+ArrowRight')
  await pasteScreen()
  const choosing = p.waitForEvent('filechooser')
  await click('图片与附件', form)
  const file = label + '核对清单.csv'
  await (await choosing).setFiles({ name: file, mimeType: 'text/csv', buffer: csv })
  await body.getByText(file, { exact: true }).waitFor()
  await body.locator('img.bn-visual-media').evaluate((n) => n.scrollIntoView({ block: 'center' }))
}
async function verifyMedia(root, label) {
  const img = root.locator('.document-image img').first()
  await img.waitFor({ state: 'attached' })
  await img.evaluate((el) => el.decode())
  const download = p.waitForEvent('download')
  await root
    .locator('a.document-file')
    .filter({ hasText: label + '核对清单.csv' })
    .first()
    .click()
  const file = await download
  assert.equal(file.suggestedFilename(), label + '核对清单.csv')
  assert.deepEqual(readFileSync(await file.path()), csv)
}

const labels = ['需求人员', '设计人员', '开发人员', '测试人员']
try {
  await openWorkbench(p)
  for (const label of ['继续', '稍后配置']) {
    const btn = p.getByRole('button', { name: label, exact: true })
    await p.addLocatorHandler(btn, () => btn.click())
  }
  await w.locator('.login').waitFor()
  await w.getByLabel('账号').click()
  await shot('login')
  assert.equal(await w.locator('.brand strong').innerText(), 'Vibe')
  assert.equal(await w.locator('.brand img').getAttribute('src'), 'vibe.svg')
  assert.ok(await w.locator('.brand img').evaluate((img) => img.naturalWidth > 0))
  await w.getByLabel('账号').fill('admin')
  await w.getByLabel('密码').fill(password)
  await click('登录')
  await nav('账号管理')
  await click('新建账号')
  await fill('name', '林青')
  await fill('username', 'lin')
  await fill('password', pass)
  await save('保存')
  await shot('accounts')
  await w.locator('#account summary').click()
  await shot('user-menu')
  await click('修改密码')
  await shot('password')
  await click('取消', form)
  await nav('系统管理')
  await shot('first-system')
  await click('新建系统')
  await fill('name', '设备运维系统')
  await fill('code', 'EAM')
  await fill('description', '管理设备维修工单、班组派工与维修记录。')
  await save('创建')
  await click('编辑档案')
  await fill('description', '管理设备维修工单、班组派工与维修记录。按班组查看进度。')
  await save('保存')
  await w
    .locator('.profile')
    .getByText(/按班组查看进度/)
    .waitFor()
  await shot('system')
  await click('成员与角色')
  await w.getByText('超级管理员 · 全部权限', { exact: true }).first().waitFor()
  assert.equal(await btn('配置角色').count(), 0)
  assert.deepEqual((await admin('me')).systems[0].roles, ['admin', 'req', 'design', 'dev', 'test'])
  await click('添加成员')
  for (const role of labels.slice(0, 2)) await form.getByLabel(role).check()
  await shot('roles')
  await save('保存')
  await shot('members')
  await click('移除')
  await click('取消', form)
  await click('系统档案')
  await click('停用系统')
  await save('确认停用')
  assert.equal(await btn('需求管理').isDisabled(), true)
  await click('启用系统')
  await save('确认启用')
  assert.equal(await btn('需求管理').isEnabled(), true)
  await click('代码仓库')
  await shot('git')
  await click('绑定仓库')
  await fill('source', 'https://fixture.invalid/eam')
  await fill('branch', 'main')
  await shot('bind')
  await p.route('**/systems/1/local/status', route =>
    route.fulfill({ status: 503, json: { error: '本机副本暂不可用' } }), { times: 1 })
  await save('保存配置')
  await w.getByText('本机副本暂不可用').waitFor()
  await click('重新检查')
  await click('选择目录')
  await save('下载并关联')
  await w.getByText('本机已关联 1 / 1').waitFor()
  const moreRepo = async i => w.locator('.repo-item [data-action=repoMore]').nth(i).click()
  await moreRepo(0)
  await form.getByText(sha1).waitFor()
  await click('更改本机目录', form)
  await save('确认关联')
  await w.getByText('本机已关联 1 / 1').waitFor()
  await shot('repository')
  console.log('PASS DSH login, user, multiple roles, real clone')
  const sys = 'systems/1/',
    post = sys + 'records'
  const initialId = (await admin(sys + 'settings')).repo.bindingId
  const checkout = await admin(sys + 'local/status', { bindingId: initialId })
  assert.equal(checkout.path, process.env.VIBE_TEST_PICK_DIRECTORY)
  // Capture this one write in the fixture without copying a local path to the host.
  await w.locator('.repo-item').evaluate(node => {
    navigator.clipboard.writeText = async value => { node.dataset.copied = value }
  })
  try {
    await click('复制路径')
    assert.equal(await w.locator('.repo-item').getAttribute('data-copied'), checkout.path)
  } finally {
    await w.locator('body').evaluate(() => { delete navigator.clipboard.writeText })
  }
  await click('添加仓库')
  await fill('name', '辅助模块')
  await fill('source', 'https://fixture.invalid/other')
  await save('保存配置')
  const other = w.locator('.repo-item').filter({hasText:'辅助模块'})
  await other.waitFor()
  const otherId = await other.getAttribute('data-binding')
  assert.ok(otherId && otherId !== initialId)
  await w.getByText('本机已关联 1 / 2').waitFor()
  await btn('选择目录', other).waitFor()
  assert.equal(await w.locator('.repo-primary').count(), 1)
  assert.equal(await w.locator('.repo-path span[title]').getAttribute('title'), checkout.path)
  for (const width of [320, 540, 768, 1024, 1360]) {
    await p.setViewportSize({ width, height:840 })
    const overflow = await w.locator('.repo-list, .repo-item, .repo-actions, .repo-path').evaluateAll(nodes =>
      nodes.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className))
    assert.deepEqual(overflow, [], '代码仓库布局溢出 ' + width)
    if (width === 540) await shot('repo-narrow')
  }
  await shot('repo-multi')
  await moreRepo(1)
  await click('设为主仓库')
  await save('确认切换')
  assert.equal((await admin(sys + 'settings')).repo.bindingId, otherId)
  await moreRepo(1)
  await click('设为主仓库')
  await save('确认切换')
  await moreRepo(1)
  await click('移除仓库')
  await save('确认移除')
  const restored = await admin(sys + 'settings')
  assert.deepEqual(restored.repos.map(r => r.bindingId), [initialId])
  await w.getByText(checkout.path).waitFor()
  console.log('PASS local status retry, copied checkout path, primary switch and repository removal')
  await nav('需求管理')
  await click('新建需求')
  await fill('title', '取消不保存')
  await cell(1).click()
  await p.keyboard.press('Tab')
  await body.locator('tr').nth(2).waitFor()
  await paragraph('需求背景').click()
  await p.keyboard.press('/')
  await menu.locator('#bn-suggestion-menu').waitFor()
  await p.keyboard.press('Escape')
  await menu.locator('#bn-suggestion-menu').waitFor({ state: 'hidden' })
  await body.locator('h2').nth(1).hover()
  const grip = menu.locator('.bn-side-menu-button[draggable=true]')
  await grip.waitFor()
  await grip.hover()
  const target = body.locator('h2').nth(3)
  const dest = await target.boundingBox()
  await p.mouse.down()
  await p.mouse.move(dest.x + 6, dest.y + dest.height - 2, { steps: 15 })
  await p.mouse.move(dest.x + 8, dest.y + dest.height - 2)
  await p.mouse.up()
  assert.deepEqual(await body.locator('h2').allInnerTexts(), ['需求背景', '详细需求', '需求目标', '验收标准'])
  console.log('PASS BlockNote drag, Tab adds row and Escape dismisses slash menu')
  const sample = await body.locator('table').screenshot()
  await paragraph('需求背景').click()
  await p.keyboard.press('/')
  await menu.getByText('图片', { exact: true }).click()
  await menu
    .locator('.local-upload input[type=file]')
    .setInputFiles({ name: '工单截图.png', mimeType: 'image/png', buffer: sample })
  const tempImage = body.locator('img.bn-visual-media')
  await tempImage.waitFor()
  const privateUrl = (await tempImage.getAttribute('src')).slice('/vibe/api/'.length)
  await staff('login', { username: 'lin', password: pass })
  await staff(privateUrl, undefined, 404)
  const stolen = {
    title: '不可引用他人的临时文件',
    doc: {
      type: 'blocknote',
      version: 1,
      blocks: [{ type: 'image', props: { name: '工单截图.png', url: '/vibe/api/' + privateUrl } }],
    },
  }
  await staff(post, { kind: 'req', base: 0, content: stolen }, 400)
  await staff('logout', {})
  assert.ok((await admin(privateUrl)).length > 0)
  const removed = p.waitForResponse((r) => r.url().endsWith('/discard'))
  await click('取消', form)
  await click('继续编辑')
  assert.ok((await admin(privateUrl)).length > 0)
  await click('取消', form)
  await click('放弃修改')
  assert.equal((await removed).status(), 200)
  await admin(privateUrl, undefined, 404)
  console.log('PASS slash image upload, temporary owner isolation, cancel cleanup')
  assert.equal((await admin(post)).length, 0)
  await click('新建需求')
  await body.waitFor()
  await shot('form')
  await fill('title', '工单列表默认只看未完成工单')
  await click('提交需求', form)
  await form.getByText(/请填写文档正文/).waitFor()
  await checkEditorActions()
  await write(paragraph('需求背景'), '历史记录与待办混在一起，维修人员每天都需要重复筛选。')
  await write(paragraph('需求目标'), '让维修人员快速找到需要处理的工单。')
  await p.keyboard.press('Meta+Shift+ArrowLeft')
  await shot('formatting')
  await click('加粗', menu)
  await body.locator('strong').waitFor()
  await write(paragraph('详细需求'), '默认仅显示未完成工单，支持手动切换到全部。')
  await p.keyboard.press('Enter')
  await p.keyboard.press('/')
  await menu.locator('#bn-suggestion-menu').waitFor()
  await shot('insert-menu')
  await menu.getByText('二级标题', { exact: true }).click()
  await p.keyboard.insertText('适用角色')
  await p.keyboard.press('Enter')
  await p.keyboard.insertText('维修人员及班组长')
  await write(cell(0), '从菜单进入列表')
  await write(cell(1), '只显示未完成工单')
  await tableCommand(cell(1), false, '下方添加行')
  assert.equal(await body.locator('tr').count(), 3)
  await write(cell(2), '手动切换至全部')
  await write(cell(3), '显示所有工单')
  await paragraph('详细需求').click()
  await form.locator('.body').evaluate((el) => (el.scrollTop = 0))
  await shot('rich-req')
  screenshot = await body.locator('table').screenshot()
  await attach('需求', paragraph('需求目标'))
  await shot('media-req')
  await click('预览')
  await verifyMedia(form.locator('#preview'), '需求')
  await checkEditorActions()
  console.log('PASS requirement actions reachable after validation and during attachment preview')
  await shot('preview')
  await click('继续编辑')
  assert.equal(await field('title').inputValue(), '工单列表默认只看未完成工单')
  await click('预览')
  await save('提交需求')
  await nav('方案设计')
  await shot('solution-list')
  await click('创建方案', w.locator('#tools'))
  await click('继续', form)
  await p.setViewportSize({ width: 1280, height: 720 })
  await write(paragraph('业务设计'), '默认显示未完成工单，保留切换入口。')
  await write(paragraph('技术设计'), '在列表初始化时设置默认条件，沿用原有权限。')
  await paragraph('实施任务').click()
  await p.keyboard.press('/')
  await menu.getByText('检查清单', { exact: true }).click()
  await body.locator('[data-content-type=checkListItem]').waitFor()
  await p.keyboard.insertText('调整筛选器与空状态，补充回归用例。')
  await write(paragraph('测试建议'), '验证首次进入和手动切换。')
  await click('收起参考', form)
  assert.equal(await form.locator('#source').isVisible(), false)
  await click('展开参考', form)
  await form.locator('#inputs').evaluate((el) => (el.scrollTop = 0))
  await shot('design-laptop')
  await p.setViewportSize({ width: 1360, height: 840 })
  await shot('design')
  await attach('方案', paragraph('技术设计'))
  await shot('media-design')
  await click('预览', form)
  await form.locator('#preview').getByText('验证首次进入和手动切换。').waitFor()
  await verifyMedia(form.locator('#preview'), '方案')
  await click('继续编辑', form)
  await save('提交方案')
  await nav('需求管理')
  await click('V1', w.locator('table'))
  await reader.locator('.paper').waitFor()
  await verifyMedia(reader.locator('.paper'), '需求')
  await shot('record')
  for (const width of [390, 320]) {
    await p.setViewportSize({ width, height: 780 })
    await w.locator('main').evaluate(el => { el.scrollTop = 0 })
    const missing = await reader.locator('.docnav .tools button').evaluateAll(buttons =>
      buttons.filter(button => {
        const box = button.getBoundingClientRect()
        return !button.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))
      }).map(button => button.textContent))
    assert.deepEqual(missing, [], 'reader actions at ' + width)
    assert.ok(await reader.evaluate(el => el.scrollWidth <= el.clientWidth))
  }
  await click('修改需求')
  await p.setViewportSize({ width: 1360, height: 840 })
  assert.equal(await paragraph('适用角色').innerText(), '维修人员及班组长')
  assert.match(await body.locator('strong').innerText(), /快速找到/)
  assert.equal(await body.locator('tr').count(), 3)
  await write(paragraph('详细需求'), '默认仅显示未完成工单，切换到全部后刷新时保留选择。')
  await save('提交需求')
  await nav('方案设计')
  assert.equal((await admin(post)).length, 3)
  await click('V1', w.locator('table'))
  await click('查看差异')
  await reader.locator('.old').first().waitFor()
  await shot('compare')
  await reader.getByLabel('只看变化').check()
  assert.equal(await reader.locator('.same:visible').count(), 0)
  assert.equal(await reader.locator('.changed:visible').count(), 2)
  assert.match(await reader.locator('.old.changed').innerText(), /手动切换/)
  assert.match(await reader.locator('.new.changed').innerText(), /刷新时保留选择/)
  assert.equal(await reader.locator('#compare option:checked').innerText(), 'V1')
  assert.equal(await reader.locator('.diff-label:visible').count(), 0)
  await p.setViewportSize({ width: 390, height: 844 })
  assert.deepEqual(await reader.locator('.changed .diff-label:visible').allTextContents(), [
    '对比版本　V1', '当前版本　V2',
  ])
  assert.ok(await reader.locator('.changed').evaluateAll(([old, current]) =>
    old.getBoundingClientRect().bottom <= current.getBoundingClientRect().top + 1))
  await p.setViewportSize({ width: 1360, height: 840 })
  console.log('PASS narrow reader actions and paired mobile comparison with desktop columns')
  await reader.getByLabel('只看变化').uncheck()
  await click('返回列表', reader)
  await click('编辑方案')
  await write(paragraph('技术设计'), '从路由读取手动筛选值，首次进入时应用默认条件。')
  await save('提交方案')
  await nav('代码开发')
  await shot('development')
  const dev = async (sha, msg) => {
    await click('登记开发', w.locator('table'))
    await field('sha')
      .locator('option[value="' + sha + '"]')
      .waitFor({ state: 'attached' })
    await fill('keyword', sha === sha1 ? '增加未完成' : sha)
    await click('查询提交', form)
    await field('sha').selectOption(sha)
    assert.equal(await field('sha').locator('option').count(), 2)
    await fill('changes', msg)
    await fill('self', '已核对列表初始化条件')
    if (sha === sha1) await shot('dev-form')
    await click('预览', form)
    await form.locator('#preview').getByText(sha, { exact: true }).waitFor()
    await click('继续编辑', form)
    await save('提交开发记录')
  }
  const test = async (status, actual) => {
    await click('登记测试', w.locator('table'))
    await write(paragraph('测试环境'), '测试环境 EAM-01')
    assert.deepEqual(await body.locator('th').allTextContents(), [
      '测试项',
      '操作步骤',
      '预期结果',
      '实际结果',
      '结论',
    ])
    for (const [i, value] of [
      '初始筛选',
      '从菜单进入列表',
      '仅未完成',
      '仅未完成',
      '通过',
      '保留筛选',
      '切换为全部后刷新',
      '保留全部',
      actual,
      status,
    ].entries())
      await write(cell(i), value)
    await tableCommand(cell(9), true, '右侧添加列')
    assert.equal(await body.locator('th').count(), 6)
    await tableCommand(cell(11), true, '删除列')
    assert.equal(await body.locator('th').count(), 5)
    assert.equal(await cell(9).innerText(), status)
    await body.locator('tr').last().locator('td').first().click()
    await tableCommand(body.locator('tr').last().locator('td').first(), false, '删除行')
    assert.equal(await body.locator('tr').count(), 3)
    await paragraph('问题与备注').click()
    await field('result').selectOption({ label: status })
    if (status === '未通过') await shot('test-form')
    await attach('测试', paragraph('问题与备注'))
    if (status === '通过') {
      await form.locator('#inputs').evaluate((n) => (n.scrollTop = 0))
      await shot('media-test')
    }
    await click('预览', form)
    assert.equal(await form.locator('#preview .verdict .result').innerText(), status)
    await click('继续编辑', form)
    await save('提交测试报告')
  }
  await dev(sha1, '增加筛选条件')
  await nav('系统测试')
  await test('未通过', '恢复为未完成')
  await shot('testing')
  await nav('系统管理')
  const sha2 = commit('保留显式筛选值', 'open or explicit')
  await click('代码仓库')
  await click('同步代码')
  await w.getByText('同步完成',{exact:true}).waitFor()
  await moreRepo(0)
  await form.getByText(sha2).waitFor()
  await p.keyboard.press('Escape')
  await nav('代码开发')
  await dev(sha2, '保留路由中的筛选条件')
  await nav('系统测试')
  await test('通过', '保留全部')
  await w.locator('.ok').waitFor()
  await w.locator('.ok').click()
  assert.equal(await reader.locator('.paper td').nth(9).innerText(), '通过')
  await verifyMedia(reader.locator('.paper'), '测试')
  await w.locator('main').evaluate((n) => (n.scrollTop = 0))
  await shot('report')
  await reader.locator('.rev').last().click()
  await reader.locator('.rev[aria-pressed=true]').last().filter({hasText:/第 1 次|V1/}).waitFor()
  assert.equal(await reader.locator('.verdict .result').innerText(), '未通过')
  await click('返回列表', reader)
  console.log('PASS versions, compare, two commits, failed and passed manual reports')
  const [t2, d2, t1, d1, s2, r2, s1, r1] = await admin(post)
  assert.deepEqual(
    [t2.parent, t1.parent, d1.parent, d2.parent, s2.parent, s1.parent],
    [d2.id, d1.id, s2.id, s2.id, r2.id, r1.id],
  )
  assert.deepEqual(
    [d1.content.git.sha, d2.content.git.sha, t1.content.result, t2.content.result],
    [sha1, sha2, '未通过', '通过'],
  )
  const media = (r, type) => r.content.doc.blocks.find((b) => b.type === type).props.url
  for (const r of [r1, r2, s1, s2, t1, t2]) {
    assert.ok(media(r, 'image').startsWith('/vibe/api/systems/1/files/'))
    assert.ok(media(r, 'file').startsWith('/vibe/api/systems/1/files/'))
  }
  assert.equal(media(r1, 'image'), media(r2, 'image'))
  assert.equal(media(s1, 'file'), media(s2, 'file'))
  const shared = origin + media(r1, 'file')
  assert.equal((await fetch(shared)).status, 401)
  console.log(
    'PASS screenshot clipboard, attachment picker, preview, saved revisions and Chinese filenames across all three editors',
  )
  await admin('systems', { code: 'QMS', name: '质量管理系统', description: '来料检验与放行' })
  await admin('systems/2/manage/member', { uid: 2, roles: ['test'] })
  await staff('login', { username: 'lin', password: pass })
  const roles = (await staff('me')).systems.map((s) => s.roles)
  assert.deepEqual(roles, [['req', 'design'], ['test']])
  const newReq = { kind: 'req', base: 0, content: r1.content }
  await staff('systems/2/records', newReq, 403)
  await staff(post, { ...newReq, num: 1, base: 2 }, 403)
  await admin('systems/2/records', newReq, 400)
  assert.equal((await p.request.get(shared.replace('/systems/1/', '/systems/2/'))).status(), 404)
  await admin(
    'systems/2/records',
    { kind: 'design', num: 1, base: 0, parent: r1.id, content: s1.content },
    400,
  )
  await staff('systems/2/records', undefined)
  const add = (title) => staff(post, { ...newReq, content: { ...r1.content, title } })
  const r = await add('维修记录按班组导出')
  const design = { kind: 'design', num: r.num, parent: r.id, base: 0, content: s1.content }
  const attempt = () =>
    staff(post, design).then(
      () => 200,
      (e) => {
        assert.match(e.message, /新版本/)
        return 409
      },
    )
  assert.deepEqual((await Promise.all([attempt(), attempt()])).sort(), [200, 409])
  await add('设备停机时自动提醒值班人员')
  await add('按产线汇总月度维修工时')
  // Change only the design. The test still concerns the same requirement and development record.
  await admin(post, {
    kind: 'design',
    num: 1,
    base: 2,
    parent: r2.id,
    content: addNote(s2.content, '补充无结果时的空列表说明'),
  })
  await nav('需求管理')
  await w.locator('.board .outdated').waitFor()
  assert.match(await w.locator('.board .outdated').textContent(), /方案 V2/)
  assert.equal(await w.locator('.board .ok').innerText(), '通过')
  await nav('代码开发')
  await w.locator('.overview button').nth(3).click()
  assert.equal(await w.locator('.board tbody tr').count(), 1)
  console.log('PASS design-only revision preserves the earlier test basis')
  await admin(post, { ...newReq, num: 1, base: 2, content: addNote(r2.content, '新增工单历史查询说明') })
  await nav('需求管理')
  await w.locator('.board td:nth-child(4)').getByText('V3', { exact: true }).waitFor()
  await p.mouse.move(1, 1)
  await shot('board')
  await click('版本有差异')
  assert.equal(await w.locator('.board tbody tr').count(), 1)
  await click('EAM-0001')
  await reader.locator('.paper').waitFor()
  await shot('detail')
  assert.equal(await reader.locator('.rev').count(), 3)
  await reader.locator('.rev').last().click()
  await reader.locator('.rev[aria-pressed=true]').last().filter({hasText:/第 1 次|V1/}).waitFor()
  assert.equal(await btn('修改需求').count(), 0)
  await click('版本对比')
  assert.equal(await reader.locator('#compare option:checked').innerText(), 'V1')
  await reader.locator('#compare').selectOption({ label: 'V2' })
  assert.equal(await reader.locator('#compare option:checked').innerText(), 'V2')
  await click('返回需求说明书')
  await click('返回列表', reader)
  assert.equal(await w.locator('.board tbody tr').count(), 1)
  await click('清除筛选')
  assert.match(await w.locator('.outdated').innerText(), /需求 V2/)
  const scope = w.locator('.overview button')
  await scope.nth(1).click()
  assert.equal(await w.locator('.board tbody tr').count(), 2)
  await scope.nth(3).click()
  assert.equal(await w.locator('.board tbody tr').count(), 1)
  await click('清除筛选')
  assert.equal(await w.locator('.board tbody tr').count(), 4)
  for (const [width, height] of [
    [1024, 700],
    [1280, 720],
    [1440, 900],
    [1728, 1000],
  ]) {
    await p.setViewportSize({ width, height })
    for (const selector of ['body', '#workspace', '#grid .table', '.filters', '.overview']) {
      assert.ok(
        await w.locator(selector).evaluate((b) => b.scrollWidth <= b.clientWidth),
        selector + ' ' + width,
      )
    }
    await shot('desktop-' + width)
  }
  console.log('PASS desktop board at 1024 / 1280 / 1440 / 1728, evidence filters, changes-only comparison')
  await p.setViewportSize({ width: 390, height: 820 })
  await shot('compact')
  for (const selector of ['body', 'nav', '#grid .table']) {
    assert.ok(await w.locator(selector).evaluate((b) => b.scrollWidth <= b.clientWidth), selector)
  }
  await p.setViewportSize({ width: 1360, height: 840 })
  await click('日期范围')
  await fill('from', '2020-01-01')
  await fill('to', '2020-02-01')
  await click('重置', form)
  assert.equal(await field('from').inputValue(), '')
  assert.equal(await field('to').inputValue(), '')
  console.log('PASS reset both date bounds before applying the filter')
  await fill('from', '2020-01-01')
  await click('应用', form)
  await form.waitFor({ state: 'hidden' })
  await w.locator('.filter-info').filter({ hasText: '2020-01-01' }).waitFor()
  assert.match(await w.locator('.filter-info').innerText(), /2020-01-01/)
  await click('与我有关')
  assert.equal(await w.locator('.board tbody tr').count(), 1)
  await click('全部需求')
  await w.locator('#author').selectOption('2')
  assert.equal(await w.locator('.board tbody tr').count(), 3)
  await w.locator('#author').selectOption('')
  await w.locator('#query').fill('找不到的编号')
  await w.getByText('没有匹配的记录').waitFor()
  await w.locator('#query').fill('EAM-0001')
  assert.equal(await w.locator('.board tbody tr').count(), 1)
  await w.locator('#query').fill('')
  await w.locator('#system').selectOption('2')
  await w.getByText('暂无需求', { exact: true }).waitFor()
  await p.reload()
  await w.getByText('暂无需求', { exact: true }).waitFor()
  await shot('empty-system')
  await w.locator('#system').selectOption('1')
  await w.locator('.board').waitFor()
  await accountAction('退出登录')
  await w.getByLabel('账号').fill('lin')
  await w.getByLabel('密码').fill(pass)
  await click('登录')
  await w.locator('.board').waitFor()
  await w.locator('#account summary').click()
  assert.equal(await btn('账号管理').count(), 0)
  await w.locator('#account summary').click()
  await nav('代码开发')
  assert.equal(await btn('登记开发').count(), 0)
  await click('开发设计', w.locator('#adminTools'))
  await w.locator('.board.devDesign').waitFor()
  assert.equal(await btn('创建开发设计').count(), 0)
  await staff(post, { kind: 'devDesign', num: 1, parent: s2.id, base: 0, content: s2.content }, 403)
  const unauthorized = await p.request.post(origin + '/vibe/api/systems/1/uploads/devDesign?name=design.csv', {
    data: csv,
    headers: { origin, 'x-vibe': '1', 'content-type': 'application/octet-stream' },
  })
  assert.equal(unauthorized.status(), 403)
  await click('开发记录', w.locator('#adminTools'))
  await click('2 次', w.locator('.board'))
  await reader.locator('.paper').waitFor()
  assert.ok((await reader.innerText()).includes(sha2))
  await click('返回列表', reader)
  await admin(sys + 'manage/member', { uid: 2, roles: ['req'] })
  assert.equal((await staff(post)).find((x) => x.id === d2.id).content.git.sha, sha2)
  await nav('需求管理')
  await click('2 次', w.locator('.board'))
  await reader.locator('.paper').waitFor()
  assert.ok((await reader.innerText()).includes('已核对列表初始化条件'))
  assert.ok((await reader.innerText()).includes(sha2))
  console.log(
    'PASS system members can view the recorded Git commit across role changes',
  )
  await click('返回列表', reader)
  await nav('系统管理')
  assert.equal(await btn('成员与角色').count(), 0)
  assert.equal(await btn('代码仓库').count(), 1)
  assert.equal(await btn('下载代码').count(), 0)
  assert.equal(await btn('系统知识库').count(), 0)
  await click('企业知识库')
  assert.equal(await btn('重新绑定').count(), 0)
  const denied = await p.request.post(origin + '/vibe/api/systems/1/uploads/test?name=case.csv', {
    data: csv,
    headers: { origin, 'x-vibe': '1', 'content-type': 'application/octet-stream' },
  })
  assert.equal(denied.status(), 403)
  const read = await p.request.get(shared)
  assert.equal(read.status(), 200)
  assert.deepEqual(await read.body(), csv)
  await admin(sys + 'manage/member', { uid: 2, roles: [] })
  assert.equal((await p.request.get(shared)).status(), 403)
  console.log('PASS attachment isolation and immediate access revocation')
  await nav('系统测试')
  assert.equal(await w.locator('#system').inputValue(), '2')
  await accountAction('退出登录')
  await w.getByLabel('账号').fill('admin')
  await w.getByLabel('密码').fill(password)
  await click('登录')
  await w.locator('.board').waitFor()
  await staff(post, undefined, 403)
  await admin('users/2', { name: '林青', enabled: false })
  await staff('me', undefined, 401)
  await admin('users/2', { name: '林青', enabled: true })
  await staff('login', { username: 'lin', password: pass })
  const replacement = randomBytes(12).toString('hex')
  await staff('password', { current: pass, next: replacement })
  await staff('logout', {})
  await staff('login', { username: 'lin', password: pass }, 401)
  await staff('login', { username: 'lin', password: replacement })
  await staff('users', undefined, 403)
  await staff('systems/2/settings', undefined, 403)
  await staff('systems/2/records', { kind: 'test', num: 1, base: 0, parent: d2.id, content: t2.content }, 400)
  console.log('PASS account disable, password rotation and cross-system reference rejection')
  await admin('systems/2/manage/enabled', { enabled: false })
  await admin('systems/2/records', undefined, 403)
  await admin('systems/2/manage/enabled', { enabled: true })
  assert.deepEqual(await staff('systems/2/records'), [])
  assert.equal((await admin(post)).find((x) => x.id === t2.id).content.result, '通过')
  await admin(
    sys + 'manage/bind',
    { source: 'https://lee:token@example.invalid/project.git', branch: 'main' },
    422,
  )
  await admin(sys + 'manage/bind', { source: '/tmp', branch: 'main' }, 422)
  const repo = (await admin(sys + 'settings')).repo
  const bindingId = repo.bindingId
  const local = await admin(sys + 'local/status', { bindingId })
  writeFileSync(join(local.path, 'unsaved.txt'), 'local changes')
  await admin(sys + 'local/sync', { bindingId }, 409)
  await click('返回 DSH')
  await p.locator('#vibe-surface').waitFor({ state: 'detached' })
  await p.getByRole('button', { name: 'Vibe 工作台' }).click()
  await w.locator('.board').waitFor()
  for (const title of [
    '巡检路线调整后同步更新班组任务清单',
    '备件库存低于安全数量时提醒库管员',
    '设备档案增加维保合同到期日',
    '按工单状态导出维修明细',
    '点检时记录异常原因与现场措施',
    '设备停用后暂停生成巡检工单',
    '校准任务可分配至多个班组',
    '设备移交时保留历史维修工单和设备保养计划，并将未处理的巡检任务转给新责任人',
  ])
    await admin(post, { ...newReq, content: { ...r1.content, title } })
  await nav('需求管理')
  const listRows = w.locator('.board tbody tr')
  await listRows.nth(11).waitFor()
  const fullyVisible = await listRows.evaluateAll(
    (rows) => rows.filter((r) => r.getBoundingClientRect().bottom <= innerHeight).length,
  )
  assert.ok(fullyVisible >= 8)
  console.log('PASS 1360x840 board rows fully visible:', fullyVisible)
  await p.mouse.move(1, 1)
  await shot('dense')
  for (const title of [
    '班组交接记录支持按日期检索',
    '计划保养工单关联设备编号',
    '巡检异常支持按区域筛选',
    '校准证书到期前提醒设备管理员',
    '故障类型增加分类统计',
    '维修工单显示备件领用明细',
  ]) {
    await admin(post, { ...newReq, content: { ...r1.content, title } })
  }
  await nav('需求管理')
  await listRows.nth(17).waitFor()
  await listRows.last().scrollIntoViewIfNeeded()
  const heading = await w.locator('.board thead').boundingBox()
  const workspace = await w.locator('main').boundingBox()
  assert.ok(heading.y >= workspace.y && heading.y < workspace.y + 6)
  const pos = await w.locator('main').evaluate((el) => el.scrollTop)
  await click('EAM-0002', w.locator('.board'))
  await reader.locator('.paper').waitFor()
  await click('返回列表', reader)
  assert.equal(await w.locator('main').evaluate((el) => el.scrollTop), pos)
  console.log('PASS sticky table header, return scroll, version filters and historical detail')
  const legacy = {
    title: '旧版验收记录',
    detail: '原始要求',
    background: '',
    goal: '',
    cases: [{ scene: '首次打开', expected: '查看详情' }],
    notes: '旧版备注',
    sections: [],
  }
  const legacyRow = await admin(post, { kind: 'req', base: 0, content: legacy })
  await nav('需求管理')
  await click(legacy.title)
  await click('修改需求')
  assert.equal(await cell(1).innerText(), '查看详情')
  await write(paragraph('详细需求'), '补充说明')
  await p.keyboard.press('Meta+Shift+ArrowLeft')
  await click('添加链接', menu)
  await menu.getByPlaceholder('编辑链接地址').fill('https://example.org/manual')
  await p.keyboard.press('Enter')
  await body.locator('a').waitFor()
  await save('提交需求')
  await click(legacy.title)
  assert.equal(await reader.locator('.paper .prose a').getAttribute('href'), 'https://example.org/manual')
  await click('版本对比')
  await reader.getByLabel('只看变化').check()
  assert.match(await reader.locator('.old.changed').innerText(), /原始要求/)
  assert.match(await reader.locator('.new.changed').innerText(), /补充说明/)
  assert.deepEqual((await admin(post)).find((r) => r.id === legacyRow.id).content, legacy)
  console.log('PASS legacy document edited into rich revision, link persisted and original unchanged')
  await click('返回列表', reader)
  const oldPM = {
    title: '历史富文本',
    doc: {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '详细需求' }] },
        {
          type: 'paragraph',
          content: [{ type: 'text', text: '历史内容', marks: [{ type: 'bold' }, { type: 'highlight' }] }],
        },
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '补充章节' }] },
        { type: 'paragraph', content: [{ type: 'text', text: '调整前' }] },
      ],
    },
  }
  const pm = await admin(post, { kind: 'req', base: 0, content: oldPM })
  await nav('需求管理')
  await click(oldPM.title)
  const checkHighlight = async (root) => {
    const color = await root
      .locator('[data-style-type=backgroundColor]')
      .evaluate((el) => getComputedStyle(el).backgroundColor)
    assert.notEqual(color, 'rgba(0, 0, 0, 0)')
  }
  await checkHighlight(reader)
  await click('修改需求')
  await write(paragraph('补充章节'), '调整后')
  await click('预览', form)
  await checkHighlight(form.locator('#preview'))
  await save('提交需求')
  await click(oldPM.title)
  await checkHighlight(reader)
  await click('版本对比')
  await reader.getByLabel('只看变化').check()
  assert.equal(await reader.locator('.changed:visible').count(), 2)
  assert.match(await reader.locator('.new.changed').innerText(), /调整后/)
  const [bn, original] = await admin(post)
  assert.equal(original.id, pm.id)
  assert.equal(original.content.doc.type, 'doc')
  assert.equal(bn.content.doc.type, 'blocknote')
  assert.equal(bn.content.doc.blocks[1].content[0].styles.bold, true)
  console.log('PASS previous ProseMirror revision opened, styled, submitted and compared with BlockNote')
  assert.deepEqual(errors, [])
  console.log(
    'PASS system isolation, revocation, concurrent creation, git validation, safe sync, DSH re-entry',
  )
} catch (e) {
  await shot('error')
  console.log((await menu.innerText().catch(() => '')).slice(0, 240))
  console.log(
    (
      await w
        .locator('body')
        .innerText()
        .catch(() => '')
    ).slice(-640),
    errors,
  )
  throw e
} finally {
  await b.close()
}
