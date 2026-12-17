import { $, dlg, esc, option } from './ui.js'

function parseCases(raw, item) {
  let plan
  try {
    plan = JSON.parse(raw)
  } catch {
    throw Error('请粘贴完整的 JSON 对象，不含代码围栏。')
  }
  if (plan?.devId !== item.id || plan.sha !== item.content.git.sha)
    throw Error('开发记录或提交不一致，请重新核对测试依据。')
  const report = 'environment' in plan || 'issues' in plan
  const fields = report ? ['devId', 'sha', 'cases', 'environment', 'issues'] : ['devId', 'sha', 'cases']
  const valid = (v) => typeof v === 'string' && !v.includes('\0')
  const filled = (v) => valid(v) && v.trim()
  if (Object.keys(plan).some((k) => !fields.includes(k)) || !Array.isArray(plan.cases) ||
      !plan.cases.length || plan.cases.length > 499)
    throw Error('请提供 1 至 499 条测试项，不含整份报告结论或额外字段。')
  if (report && (!filled(plan.environment) || !filled(plan.issues)))
    throw Error('报告需要测试环境、覆盖情况与问题备注。')
  const rows = plan.cases.map((row) => {
    if (!Array.isArray(row) || row.length !== (report ? 6 : 3) || !row.slice(0, 3).every(filled))
      throw Error('用例计划每行三项，实测报告每行六项，含单项结论和证据。')
    if (!report) return [...row, '', '未执行']
    const [name, steps, expected, actual, verdict, evidence] = row
    if (!['通过', '未通过', '阻塞', '未执行'].includes(verdict) || !valid(actual) ||
        !filled(evidence) || (['通过', '未通过'].includes(verdict) && !actual.trim()) ||
        (verdict === '未执行' && actual.trim()))
      throw Error('请核对单项结论、实际观测与证据或未执行原因。')
    const label = ['阻塞', '未执行'].includes(verdict) ? '原因' : '证据'
    return [name, steps, expected, [actual, label + '　' + evidence].filter(Boolean).join(' · '), verdict]
  })
  return { rows, report, environment: plan.environment, issues: plan.issues }
}

const runs = (text) => text ? [{ type: 'text', text, styles: {} }] : []

export function mountTesting(form, { item, blank, basis, reports, history }) {
  const panel = document.createElement('details')
  panel.className = 'testing-assistant'
  panel.innerHTML = '<summary>系统测试助手 · 设计、执行与报告</summary>' +
    '<p>在授权的 DSH 项目中选择 vibe-testing。复制前核对发送范围，图片和附件需另查。不会自动发送。</p>' +
    (reports.length ? '<label>参考历史报告<select><option value="">不附带历史报告</option>' +
      reports.map((r) => option(r.id, r.label)).join('') + '</select></label>' : '') +
    '<textarea readonly rows="7" aria-label="测试依据" style="width:100%"></textarea>' +
    '<button type="button" class="soft copy-brief">复制测试依据</button>' +
    '<label>回填报告或用例 JSON<textarea rows="3" maxlength="200000" placeholder="粘贴助手返回的 JSON 对象"></textarea></label>' +
    '<button type="button" class="soft inspect">预览回填</button>' +
    '<div role="status"></div><div class="cases"></div>' +
    '<button type="button" class="soft adopt" hidden>采用到报告</button>' +
    '<button type="button" class="soft undo" hidden>撤销回填</button>'
  $('#source', form).prepend(panel)
  const area = $('textarea[readonly]', panel)
  const select = $('select', panel)
  const copy = $('.copy-brief', panel)
  const input = $('textarea:not([readonly])', panel)
  const preview = $('.cases', panel)
  const status = $('[role=status]', panel)
  const adopt = $('.adopt', panel)
  const undo = $('.undo', panel)
  const parent = $('[name=parent]', form)
  const blankTable = blank.find((b) => b.type === 'table')
  const [environment, issues] = blank.filter((b) => b.type === 'paragraph')
  const current = (targets) => {
    const blocks = form.editor.read().blocks
    return targets.map((target) => blocks.find((b) => b.id === target.id))
  }
  const unchanged = (targets) => JSON.stringify(current(targets)) === JSON.stringify(targets)
  area.value = basis
  let proposal, applied, original
  const reset = () => {
    proposal = null
    preview.replaceChildren()
    status.textContent = ''
    adopt.hidden = true
  }
  input.oninput = reset
  if (select) select.onchange = async () => {
    const id = select.value
    reset()
    input.value = ''
    copy.textContent = '复制测试依据'
    copy.disabled = !!id
    area.value = id ? '正在读取历史报告…' : basis
    if (!id) return
    try {
      const old = await history(id)
      if (!panel.isConnected || select.value !== id) return
      area.value = basis + '\n\n' + old
      copy.disabled = false
    } catch {
      if (select.value === id) area.value = '无法读取历史报告，请重新选择。'
    }
  }
  $('.inspect', panel).onclick = () => {
    reset()
    try {
      const { rows, report, environment: env, issues: notes } = parseCases(input.value, item)
      preview.innerHTML = (report ? '<p>测试环境　' + esc(env) + '</p>' : '') +
        rows.map(([name, steps, expected, actual, verdict]) =>
          '<p><strong>' + esc(name) + '</strong><br>步骤　' + esc(steps) + '<br>预期　' + esc(expected) +
          '<br>实际　' + esc(actual) + '<br>结论　' + esc(verdict) + '</p>').join('') +
        (report ? '<p>问题与备注　' + esc(notes) + '</p>' : '')
      const targets = report ? [blankTable, environment, issues] : [blankTable]
      if (!unchanged(targets) || applied) throw Error('目标区域已编辑，仅供预览，请手动合并。')
      const body = rows.map((row) => ({
        cells: row.map((text) => ({ type: 'tableCell', props: {}, content: runs(text) })),
      }))
      const table = { ...blankTable.content, rows: [blankTable.content.rows[0], ...body] }
      const content = report ? [table, runs(env), runs(notes)] : [table]
      proposal = { targets, updates: targets.map(({ id }, i) => ({ id, content: content[i] })) }
      status.textContent = rows.length + (report ? ' 条测试项。请核实本轮证据，整份报告结论由你选择。'
        : ' 条用例。实际结果留空，单项标记未执行。')
      adopt.hidden = false
    } catch (error) {
      status.textContent = error.message
    }
  }
  const update = (updates) => {
    form.editor.applyUpdates(updates)
    dlg.dataset.dirty = '1'
    reset()
  }
  adopt.onclick = () => {
    if (!proposal || parent.value !== String(item.id) || !unchanged(proposal.targets)) {
      reset()
      status.textContent = '依据或正文已变更，请重新预览。'
      return
    }
    original = proposal.targets
    update(proposal.updates)
    applied = current(original)
    for (const option of parent.options) option.disabled = !option.selected
    undo.hidden = false
    status.textContent = '已填入测试项。切换开发记录前请先撤销回填。'
  }
  undo.onclick = () => {
    if (!unchanged(applied) && !unchanged(original)) {
      status.textContent = '报告已修改，请先撤销手工改动，避免丢失内容。'
      return
    }
    update(original)
    applied = null
    for (const option of parent.options) option.disabled = false
    undo.hidden = true
    status.textContent = '已撤销回填。'
  }
}
