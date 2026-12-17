import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium, expect } from '@playwright/test'
import { build } from 'esbuild'
import { trackBuild, gitProgress } from '../plugin/graph-progress.mjs'

let at = Date.now() - 132000
const test = trackBuild({
  job: { id: 105, trigger: 'initialize', repos: [{ source: 'secret' }, {}], lease: 'secret' },
  system: { id: 3, name: '生产质量管理系统', repo: { source: 'secret' } }, model: { model: 'deepseek-v4.1-flash-ext' },
}, () => at)
at += 4000
test.stage('sync')
test.repository(1)
at += 26000
test.activity('仓库 1 下载完成')
test.repository(2)
test.begin('git init --quiet')('ok', 0)
const finishDownload = test.begin('git fetch --progress --no-tags --no-recurse-submodules -- <仓库地址> refs/heads/<基准分支>')
const parse = gitProgress(test.git)
parse('remote: Counting objects:  99% (99/100)\rReceiving ob')
at += 95000
parse('jects:  72% (720/1000), 15.00 MiB | 2.31 MiB/s, secret\rReceiving objects: 173% (9000/1)\n')
test.contact(true)
assert.equal(test.data.git.percent, 72)
assert.doesNotMatch(JSON.stringify(test.data), /secret/)
const busy = trackBuild({ job: { id: 106 }, system: { id: 3 } })
const close = busy.begin('DSH 原生会话')
for (let i = 0; i < 60; i++) busy.begin('DSH · read')('ok')
assert.equal(busy.data.commands.length, 30)
assert.equal(busy.data.commands.find(r => !r.end).text, 'DSH 原生会话')
close('error')
assert.equal(busy.data.commands.at(-1).outcome, 'error')
const client = await readFile('plugin/client.js', 'utf8')
const bundle = await build({
  stdin: { contents: `
    import React from 'react'
    import {createRoot} from 'react-dom/client'
    const root=createRoot(document.getElementById('app'))
    window.__ModuleLoader__={load(m){m.factory(()=>React).apply({slots:{inject(_,fn){fn()},register(o,c){
      if(o.name==='shell.overlay')root.render(React.createElement(c))
    }}})}}
    ${client}`, resolveDir: process.cwd() }, bundle: true, write: false,
})
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 780 } })
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  let jobs = [test.data]
  await page.route('**/*', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/vibe/_graph-progress.css') return route.fulfill({ path: 'plugin/graph-progress.css', contentType: 'text/css' })
    if (path === '/vibe/_graph-progress') return route.fulfill({ json: { jobs } })
    if (path === '/vibe/_desktop') return route.fulfill({ json: { desktop: true, address: 'test' } })
    if (path === '/vibe/api/health') return route.fulfill({ json: { ok: true } })
    return route.fulfill({ contentType: 'text/html', body: '<body style="background:#edf3f5"><div id="app"></div></body>' })
  })
  await page.context().grantPermissions(['clipboard-read','clipboard-write'], {origin:'http://127.0.0.1:4447'})
  await page.goto('http://127.0.0.1:4447/?vibe=1')
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const button = page.getByRole('button', { name: '查看建库进度' })
  const panel = page.getByRole('dialog')
  const snap = async name => {
    await page.waitForTimeout(300)
    if (process.env.VIBE_PROGRESS_SHOTS)
      await panel.screenshot({ path: process.env.VIBE_PROGRESS_SHOTS + '/' + name + '.png', animations: 'disabled' })
  }
  await expect(button).toContainText('72%')
  await button.click()
  await expect(panel.getByRole('progressbar')).toHaveAttribute('value', '72')
  await expect(panel).toContainText('2.31 MiB/s')
  await expect(panel.locator('.vg-command')).toContainText('正在执行')
  await panel.getByText('复制命令').click()
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), test.data.commands[0].text)
  await page.waitForTimeout(1900)
  await snap('download')
  finishDownload('ok', 0)
  at += 2000
  test.stage('checkout')
  at += 2000
  test.stage('analysis')
  for (let i = 0; i < 6; i++) {
    at += 500
    test.event('assistant/message')
    test.event('tool/start', i === 5 ? 'grep' : 'read')
    test.event('tool/result')
  }
  const finishSession = test.begin('DSH 原生会话 · /understand . --full')
  test.event('step/start')
  await expect(panel.locator('.vg-here')).toContainText('分析代码结构')
  await expect(panel.locator('.vg-counts')).toContainText('模型回复6')
  await expect(panel).toContainText('正在搜索代码')
  await snap('analysis')
  at = Date.now() - 80000
  test.plan(125, 5, 25, 1)
  for (let i = 0; i < 2; i++) {
    test.batchStart(25)
    at += 40000
    test.batchDone(25)
  }
  test.batchStart(25)
  test.data.commands[0].text = 'DSH 原生会话 · UA file-analyzer · 批次 4'
  test.data.commands[0].time = at - 4000
  test.data.deadline = at + 45 * 60000
  test.data.cap = at + 8 * 3600000
  await page.setViewportSize({ width: 1200, height: 940 })
  await expect(panel).toContainText('已校验 3 / 5 批')
  await expect(panel).toContainText('75 / 125 个文件')
  await expect(panel).toContainText('本轮分批剩余 · 约')
  await snap('batch')
  const before = test.data.last
  test.contact(true)
  assert.equal(test.data.last, before)
  for (const step of test.data.steps) {
    if (step.start) step.start -= 120000
    if (step.end) step.end -= 120000
  }
  for (const event of test.data.events) event.time -= 120000
  test.data.start -= 120000
  test.data.last -= 120000
  test.data.progressAt -= 120000
  at = Date.now()
  test.contact(true)
  await expect(panel).toContainText('等待进展')
  await snap('waiting')
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
  finishSession('error')
  test.finish('failed', '模型会话未完成')
  await expect(button).toContainText('失败')
  await button.click()
  await expect(panel).toContainText('模型会话未完成')
  await expect(panel.locator('.vg-command')).toContainText('失败命令')
  await panel.getByText('复制诊断').click()
  const report = await page.evaluate(() => navigator.clipboard.readText())
  assert.match(report, /模型会话未完成[\s\S]*DSH 原生会话[\s\S]*git fetch/)
  assert.doesNotMatch(report, /secret/)
  await page.waitForTimeout(1900)
  await snap('failure')
  const live = trackBuild({job:{id:107,trigger:'initialize'},system:{id:3,name:'生产质量管理系统'}}, () => at)
  at = Date.now() - 14000
  live.data.start = at
  live.stage('analysis')
  const done = live.begin('子任务 1', {task:1,owner:0,kind:'agent'})
  at += 3000
  done('ok')
  live.begin('子任务 2', {task:2,owner:0,kind:'agent'})
  live.begin('DSH · list_agents（未提供命令）', {owner:0,tool:'list_agents'})
  const cmd = 'node <UA>/prepare-structure.mjs .'
  live.begin('pwsh · ' + cmd, {tool:'pwsh',command:cmd,owner:2})
  live.event('tool/start','pwsh')
  jobs = [live.data]
  await expect(panel).toContainText('子任务与后台作业')
  await panel.locator('.vg-tasks summary').click()
  await expect(panel.locator('.vg-tasks')).toContainText('1 运行中 · 1 已完成')
  await expect(panel.locator('.vg-parallel')).toContainText('list_agents')
  await expect(panel.locator('.vg-command > code')).toContainText('pwsh')
  await snap('tools')
  await panel.getByText('复制命令').click()
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()),cmd)
  await page.setViewportSize({ width: 390, height: 780 })
  assert.ok(await panel.evaluate(e => e.scrollWidth <= e.clientWidth))
  jobs = []
  await expect(button).toHaveCount(0)
  assert.deepEqual(errors, [])
  console.log('PASS real React overlay, Git progress, analysis counters, stall detection, collapse, failure, mobile and logout')
} finally {
  await browser.close()
}
