// Served as /vibe/documents.js only by the desktop host. Both the wrapper
// and the original actions share the same live UI state and module instance.
import { docActions } from './_documents.js'
import { api, can, close, modal, option, state } from './ui.js'
export * from './_documents.js'

const start = docActions.aiReq
docActions.aiReq = async function (id, button, design) {
  if (design && !design.choice && !design.withoutGit && state.nativeDevelopment && state.analysisEnabled) {
    const repos = state.system.repos ?? [state.system.repo].filter(Boolean)
    if (repos.length) {
      if (!state.localPaths) throw Error('请升级 Vibe 桌面插件再使用本机仓库')
      design = {
        ...design,
        choice: true,
        withoutGit: false,
        useRepositories: repos.map(repo => repo.bindingId),
      }
    }
  }
  return start.call(this, id, button, design)
}

// The desktop testing form reads the session id to import a draft later.
// openDsh does not expose that id, so retain it after the host acknowledges.
let openingTest = false
async function launchTest(id) {
  const dev = state.byId?.get(Number(id))
  if (!state.nativeSessions || !can('test')) throw Error('需要桌面测试权限')
  if (dev?.kind !== 'dev') throw Error('开发记录已变化，请刷新后重试')
  if (state.system.skillStages?.test && !state.stageSessions) throw Error('请升级 Vibe 插件后重新打开工作台')
  if (openingTest) throw Error('正在打开测试会话，请稍候')
  const { id: sid, knowledgeRevision } = state.system
  const key = 'vibe-test-session:' + state.user.id + ':' + sid + ':' + dev.id
  openingTest = true
  try {
    const task = await api('testing-session', {sid, num:dev.num, record:dev.id, knowledgeRevision})
    try {
      await new Promise((resolve, reject) => {
        const channel = new MessageChannel()
        const finish = error => {
          clearTimeout(timer)
          channel.port1.close()
          if (error) reject(Error(error))
          else resolve()
        }
        const timer = setTimeout(() => finish('DSH 未响应，请检查插件版本'), 30000)
        channel.port1.onmessage = ({data}) => finish(data.error)
        window.parent.postMessage({type:'vibe-requirement', action:'open', ...task}, location.origin, [channel.port2])
      })
    } catch (error) {
      if (state.stageSessions) await api('requirement-session/cancel', {sid, id:task.id}).catch(() => {})
      throw error
    }
    sessionStorage.setItem(key, task.id)
  } finally {
    openingTest = false
  }
}

function latestByNumber(kind) {
  const rows = new Map()
  for (const row of state.records)
    if (row.kind === kind && !rows.has(row.num)) rows.set(row.num, row)
  return rows
}

docActions.aiTest = async (id, button) => {
  if (!id) {
    const latest = latestByNumber('dev')
    const choices = [...latestByNumber('req').values()].filter(row => latest.has(row.num))
      .map(row => {
        const dev = latest.get(row.num)
        return option(dev.id, state.system.code + '-' + String(row.num).padStart(4,'0') +
          ' · ' + row.content.title + ' · 第 ' + dev.version + ' 次开发')
      })
    modal('AI 测试', '<label>选择需求与最新开发记录<select name="record">' + choices.join('') +
      '</select></label><p class="muted">DSH 将根据需求、方案和开发记录设计用例、执行测试并生成报告。</p>',
      '在 DSH 中开始测试', async ({record}) => {
        await launchTest(record)
        close(true)
        return false
      }, {pending:'正在打开 DSH…'})
    return
  }
  const caption = button.textContent
  button.disabled = true
  button.textContent = '正在打开 DSH…'
  try { await launchTest(id) }
  finally {
    button.disabled = false
    button.textContent = caption
  }
}

function addTestingActions(root) {
  if (!state.nativeSessions || !state.system?.roles?.includes('test')) return
  const selector = 'button[data-action="edit"][data-id^="test:"],button[data-action="handoff"][data-id^="test:"],button[data-action="choose"][data-id="test"]'
  let latest
  for (const manual of root.querySelectorAll(selector)) {
    if (manual.dataset.testEntry) continue
    const [,num,record] = manual.dataset.id.split(':')
    const dev = record ? state.byId?.get(Number(record)) :
      num && (latest ??= latestByNumber('dev')).get(Number(num))
    if (num && !dev) continue
    const ai = document.createElement('button')
    ai.type = 'button'
    ai.className = manual.className
    ai.dataset.action = 'aiTest'
    ai.dataset.id = dev ? String(dev.id) : ''
    ai.textContent = 'AI 测试'
    ai.title = dev ? '在 DSH 中测试第 ' + dev.version + ' 次开发记录' : '选择需求并在 DSH 中开始测试'
    manual.dataset.testEntry = 'manual'
    manual.textContent = '手工登记'
    if (manual.classList.contains('primary')) manual.classList.replace('primary','soft')
    if (manual.closest('td')) {
      const group = document.createElement('span')
      Object.assign(group.style, {display:'inline-flex', flexWrap:'wrap', justifyContent:'end', gap:'0 8px', maxWidth:'100%'})
      manual.before(group)
      group.append(ai, manual)
    } else manual.before(ai, ' ')
  }
  for (const panel of root.matches?.('.testing-assistant') ? [root] : root.querySelectorAll('.testing-assistant')) {
    if (panel.dataset.testEntry) continue
    panel.dataset.testEntry = 'assistant'
    panel.open = true
    panel.querySelector('summary').textContent = 'AI 测试与报告回填'
    panel.querySelector('.native-test').textContent = 'AI 测试'
  }
}

// Keep legacy server ordering available to administrators (it is needed to
// remove the first binding), without presenting it as an AI coding preference.
function updateRepositoryLabels(root) {
  for (const brief of root.querySelectorAll('textarea.vibe-brief[readonly][aria-label="开发依据"]')) {
    const lines = brief.value.split('\n')
    if (lines[2]?.startsWith('联合核对各授权仓库')) {
      lines[2] = '按任务选择相关授权仓库，只读核对必要的调用和版本。优先复用已有实现，设计满足需求的最小改动。'
      brief.value = lines.join('\n')
      brief.defaultValue = brief.value
    }
  }
  for (const badge of root.querySelectorAll('.repo-item .repo-primary')) badge.remove()
  for (const row of root.querySelectorAll('.block .line')) {
    if (row.firstElementChild?.textContent === '主仓库分支') row.remove()
  }
  for (const button of root.querySelectorAll('button[data-action="makePrimary"]')) {
    if (button.textContent === '设为主仓库') button.textContent = '移到列表首位'
  }
  const title = root.querySelector('#dialog-title')
  if (title?.textContent === '设为主仓库' && title.closest('form')?.querySelector('p')?.textContent.includes('主仓库优先')) {
    title.textContent = '移到列表首位'
    for (const p of title.closest('form').querySelectorAll('p')) {
      if (p.textContent.includes('主仓库优先')) p.textContent = '仅调整仓库顺序，DSH 仍按任务选择相关仓库。'
    }
  }
}
addTestingActions(document)
updateRepositoryLabels(document)
new MutationObserver(records => {
  for (const record of records) {
    if (record.target.id === 'message' && record.target.textContent === '已切换主仓库')
      record.target.textContent = '仓库顺序已调整'
    for (const node of record.addedNodes) {
      if (node.nodeType !== 1) continue
      if (node.matches('.panel, .table, .headline, .testing-assistant')) addTestingActions(node)
      if (node.matches('section, form, article, details, fieldset, .tools, .block, .panel, div')) updateRepositoryLabels(node)
    }
  }
}).observe(document.documentElement, {subtree:true, childList:true})
