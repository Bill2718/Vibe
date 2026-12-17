import { $, api, dlg, esc, route, state } from './ui.js'

const labels = { background: '需求背景', goal: '需求目标', detail: '详细需求' }
const acceptanceHeaders = ['验收场景', '预期结果']
const asRun = (text) => ({ type: 'text', text, styles: {} })
const plain = (runs) =>
  Array.isArray(runs)
    ? runs.map((run) => run.text || run.content?.map((part) => part.text).join('') || '').join('')
    : ''
const isPlain = (runs) =>
  Array.isArray(runs) && runs.every((run) => run.type === 'text' && !Object.keys(run.styles || {}).length)
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b)

function findTargets(title, blocks) {
  const targets = [{ id: 'title', kind: 'title', label: '需求标题', value: title, editable: true }]
  const heading = (name) =>
    blocks.filter((block) => block.type === 'heading' && plain(block.content) === name)
  const section = (name) => {
    const matches = heading(name)
    if (matches.length !== 1) return []
    const start = blocks.indexOf(matches[0]) + 1
    const end = blocks.findIndex((block, i) => i >= start && block.type === 'heading')
    return blocks.slice(start, end < 0 ? undefined : end)
  }
  for (const [kind, label] of Object.entries(labels)) {
    const content = section(label).filter((block) =>
      ['paragraph', 'bulletListItem', 'numberedListItem'].includes(block.type),
    )
    content.forEach((block, index) =>
      targets.push({
        id: content.length === 1 ? kind : kind + '-' + (index + 1),
        kind,
        label: content.length === 1 ? label : label + ' · 第 ' + (index + 1) + ' 段',
        value: plain(block.content),
        editable: isPlain(block.content) && !block.children?.length,
        block,
      }),
    )
  }
  const tables = section('验收标准').filter((block) => block.type === 'table')
  const table = tables.length === 1 ? tables[0] : null
  const rows = table?.content.rows || []
  if (
    table?.content.headerRows === 1 &&
    equal(
      rows[0]?.cells.map((cell) => plain(cell.content)),
      acceptanceHeaders,
    ) &&
    rows.every(
      (row) =>
        row.cells.length === 2 &&
        row.cells.every((cell) => (cell.props.rowspan || 1) === 1 && (cell.props.colspan || 1) === 1),
    )
  ) {
    rows.slice(1).forEach((row, index) =>
      targets.push({
        id: 'case-' + (index + 1),
        kind: 'case',
        label: '验收标准 · 第 ' + (index + 1) + ' 行',
        value: row.cells.map((cell) => plain(cell.content)),
        editable: row.cells.every((cell) => isPlain(cell.content)),
        block: table,
        row: index + 1,
      }),
    )
    return { targets, table }
  }
  return { targets, table: null }
}

function applyPlan(snapshot, pairs) {
  const updates = new Map()
  let title
  const replacesFirstRow = pairs.some(([target]) => target.kind === 'case' && target.row === 1)
  for (const [target, value] of pairs) {
    if (target.id === 'title') {
      title = String(value).trim()
      if (!title || title.length > 180) throw new Error('需求标题应为 1 至 180 字符。')
      continue
    }
    if (target.kind !== 'case') {
      updates.set(target.block.id, { id: target.block.id, content: [asRun(value)] })
      continue
    }
    const table = target.block
    if (!updates.has(table.id))
      updates.set(table.id, { id: table.id, content: structuredClone(table.content) })
    const rows = updates.get(table.id).content.rows
    const cells = value.map((text, i) => ({
      type: 'tableCell',
      props: target.row ? rows[target.row].cells[i].props : {},
      content: text ? [asRun(text)] : [],
    }))
    if (target.row) rows[target.row] = { cells }
    else if (!replacesFirstRow && rows.length === 2 && rows[1].cells.every((cell) => !plain(cell.content))) {
      rows[1] = { cells }
    } else rows.push({ cells })
    if (rows.length > 500) throw new Error('验收表超过 500 行，请精简建议。')
  }
  const doc = structuredClone(snapshot.doc)
  for (const block of doc.blocks) if (updates.has(block.id)) block.content = updates.get(block.id).content
  if (
    new TextEncoder().encode(JSON.stringify({ content: { title: title ?? snapshot.title, doc } })).length >
    510 * 1024
  )
    throw new Error('正文接近提交上限，请精简建议。')
  return { title, updates: [...updates.values()] }
}

const display = (value) => (Array.isArray(value) ? value.join(' ｜ ') : value || '（空）')
const list = (title, values) =>
  values?.length
    ? '<section><h3>' +
      title +
      '</h3><ul>' +
      values.map((value) => '<li>' + esc(value) + '</li>').join('') +
      '</ul></section>'
    : ''

export function mountRequirementAnalysis(form, basis) {
  const panel = $('#requirement-analysis', form)
  const toggle = $('.analysis-toggle', form)
  const headingInput = $('[name=title]', form)
  const identity = { sid: state.system.id, uid: state.user.id }
  const analysisPath = route('analysis')
  let session
  let controller
  let response
  let proposed
  let undo
  const messages = []
  const discussion = []
  const active = () =>
    form.isConnected && dlg.open && state.system?.id === identity.sid && state.user?.id === identity.uid
  const snapshot = () => ({ title: headingInput.value, doc: form.editor.read() })

  panel.innerHTML = `
    <h2>需求分析</h2>
    <p class="analysis-help">根据描述和本地 Git 代码整理需求。采用建议后可继续手动编辑。</p>
    <p class="analysis-help">桌面 DSH · DeepSeek V4 Flash 将接收系统简介、需求内容、讨论记录、授权文件名及相关源码片段。请勿输入敏感信息。</p>
    <div class="analysis-history"></div>
    <label>描述需求或回答问题<textarea rows="4" maxlength="8000" placeholder="例如，希望班组长按完成日期导出维修记录"></textarea></label>
    <div class="analysis-actions">
      <button type="button" class="primary analysis-generate">生成建议</button>
      <button type="button" class="soft analysis-review">检查遗漏</button>
      <button type="button" class="soft analysis-stop" hidden>停止</button>
    </div>
    <p class="analysis-status" role="status"></p>
    <div class="analysis-results"></div>
    <button type="button" class="soft analysis-undo" hidden>撤销采用</button>`
  const input = $('textarea', panel)
  input.addEventListener('input', (event) => event.stopPropagation())
  const status = $('.analysis-status', panel)
  const resultBox = $('.analysis-results', panel)
  const history = $('.analysis-history', panel)
  const generate = $('.analysis-generate', panel)
  const review = $('.analysis-review', panel)
  const stop = $('.analysis-stop', panel)
  const undoButton = $('.analysis-undo', panel)
  const busy = (value) => {
    undoButton.disabled = value
    generate.disabled = review.disabled = value
    stop.hidden = !value
  }
  const clearSuggestions = () => {
    response = proposed = undefined
    resultBox.replaceChildren()
  }

  toggle.onclick = () => {
    panel.hidden = !panel.hidden
    toggle.setAttribute('aria-expanded', String(!panel.hidden))
    dlg.classList.toggle('requirement-analysis-open', !panel.hidden)
    if (!panel.hidden) input.focus()
  }
  stop.onclick = () => controller?.abort()
  form.disposeRequirementAnalysis = () => {
    controller?.abort()
    dlg.classList.remove('requirement-analysis-open')
  }
  const submit = async (mode) => {
    const prompt = input.value.trim()
    if (!prompt && mode !== 'review') {
      input.focus()
      status.textContent = '请先描述需求或回答问题。'
      return
    }
    try {
      const start = snapshot()
      const { targets, table } = findTargets(start.title, start.doc.blocks)
      const call = new AbortController()
      controller = call
      busy(true)
      clearSuggestions()
      status.textContent = '正在核对本地代码和需求内容…'
      const turns = [...messages, prompt || '检查当前需求的遗漏'].slice(-12)
      const knowledge = await form.searchKnowledge?.(turns.join(' '), call.signal)
      const reply = await api(
        analysisPath,
        {
          ...basis,
          knowledge,
          mode,
          engine: 'deepseek',
          messages: turns,
          session,
          targets: targets.map(({ id, kind, value }) => ({ id, kind, value })),
        },
        { signal: call.signal },
      )
      if (!active() || call.signal.aborted) return
      if (knowledge && form.knowledgeTicket !== knowledge.ticket) throw Error('知识参考已变化，请重新生成建议')
      session = reply.session
      if (mode !== 'review') {
        messages.push(prompt)
        discussion.push('我 · ' + prompt, ...reply.questions.map((q) => '需求分析 · ' + q))
        history.innerHTML =
          '<details><summary>本次讨论 · ' +
          messages.length +
          ' 轮</summary>' +
          list('最近讨论', discussion.slice(-8)) +
          '</details>'
        if (input.value.trim() === prompt) input.value = ''
      }
      response = reply
      panel.scrollTop = 0
      $('.body', form).scrollTop = 0
      const snapshotMatches = equal(snapshot(), start)
      proposed = { start, targets, table, knowledge, selected: new Set() }
      const candidates = (mode === 'review' ? [] : reply.suggestions)
        .map((suggestion) => {
          const target =
            suggestion.target === 'case+' && table
              ? { id: 'case+', kind: 'case', value: [], label: '新增验收行', editable: true, block: table }
              : targets.find(({ id }) => id === suggestion.target)
          return { target, after: suggestion.after, id: suggestion.target }
        })
        .filter(({ target, after }) =>
          target?.kind === 'case'
            ? Array.isArray(after) && after.length === 2 && after.every((value) => typeof value === 'string')
            : typeof after === 'string',
        )
      proposed.candidates = candidates
      const statuses = {
        checked: '已核对代码',
        partial: '已部分核对代码',
        unavailable: '未能核对代码',
        unverified: '未核对代码',
      }
      status.textContent = snapshotMatches
        ? (statuses[reply.status] || reply.status) + ' · ' + reply.engine
        : '正文已经变化，请重新生成建议。'
      resultBox.innerHTML =
        list('现状核对', reply.findings) +
        list('待确认', reply.questions) +
        list('验收覆盖', reply.coverage) +
        list('提示', reply.warnings) +
        candidates
          .map(
            ({ target, after, id }, index) => `
          <section class="analysis-suggestion">
            <strong>${esc(target?.label || id)}</strong>
            <p>当前　${esc(display(target?.value))}</p>
            <p>建议　${esc(display(after))}</p>
            ${
              target?.editable && snapshotMatches
                ? '<button type="button" class="soft analysis-apply" data-index="' + index + '">采用</button>'
                : '<small>请定位后手动编辑。</small>'
            }
          </section>`,
          )
          .join('') +
        (snapshotMatches && candidates.some(({ target }) => target?.editable)
          ? '<div class="analysis-actions"><button type="button" class="primary analysis-apply-all">全部采用</button><button type="button" class="soft analysis-discard">放弃建议</button></div>'
          : '')
    } catch (error) {
      if (error.message.includes('会话') || error.message.includes('仓库依据')) session = undefined
      if (active()) status.textContent = error.name === 'AbortError' ? '已停止分析。' : error.message
    } finally {
      busy(false)
      controller = undefined
    }
  }
  generate.onclick = () => submit(basis.num ? 'revise' : 'create')
  review.onclick = () => submit('review')
  input.onkeydown = (event) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !generate.disabled) {
      event.preventDefault()
      generate.click()
    }
  }

  const apply = async (indices) => {
    if (!response || !proposed || controller) return
    const { start, candidates, selected } = proposed
    if (proposed.knowledge && proposed.knowledge.ticket !== form.knowledgeTicket)
      throw Error('知识参考已变化，请重新生成建议')
    const current = snapshot()
    const expected = proposed.applied || start
    if (!equal(current, expected)) throw new Error('正文已变更，请重新生成建议。')
    const next = new Set([...selected, ...indices])
    const pairs = [...next].sort((a, b) => a - b).map((i) => [candidates[i].target, candidates[i].after])
    const plan = applyPlan(start, pairs)
    const verification = new AbortController()
    controller = verification
    busy(true)
    try {
      await api(analysisPath + '/verify', { ticket: response.ticket }, { signal: verification.signal })
      if (!active() || verification.signal.aborted) return
      if (!$('.requirement-workspace', form)?.hidden && !dlg.dataset.busy) {
        if (!equal(snapshot(), expected)) throw new Error('正文已变更，请重新生成建议。')
      } else {
        throw new Error('请返回编辑后再采用建议。')
      }
      const oldTitle = headingInput.value
      const oldBlocks = new Map(current.doc.blocks.map((block) => [block.id, block]))
      const revert = plan.updates.map(({ id }) => ({ id, content: oldBlocks.get(id).content }))
      form.editor.applyUpdates(plan.updates)
      if (plan.title !== undefined) headingInput.value = plan.title
      dlg.dataset.dirty = '1'
      const ticket = form.analysisTicket
      form.analysisTicket = response.ticket
      proposed.selected = next
      proposed.applied = snapshot()
      undo = { oldTitle, revert, ticket, expected: proposed.applied }
      undoButton.hidden = false
      status.textContent = '已采用建议，可继续编辑。'
      panel.scrollTop = 0
      for (const button of resultBox.querySelectorAll('.analysis-apply')) {
        if (next.has(Number(button.dataset.index))) {
          button.disabled = true
          button.textContent = '已采用'
        }
      }
      const all = $('.analysis-apply-all', resultBox)
      if (all) all.disabled = candidates.every(({ target }, i) => !target?.editable || next.has(i))
    } finally {
      busy(false)
      controller = undefined
    }
  }
  resultBox.onclick = (event) => {
    const button = event.target.closest('button')
    if (!button || controller) return
    if (button.classList.contains('analysis-discard')) {
      clearSuggestions()
      status.textContent = '已放弃未采用的建议。'
      return
    }
    const indices = button.classList.contains('analysis-apply-all')
      ? proposed.candidates.flatMap(({ target }, i) => (target?.editable ? [i] : []))
      : [Number(button.dataset.index)]
    void apply(indices).catch((error) => {
      if (error.message.includes('会话') || error.message.includes('仓库依据')) session = undefined
      if (active()) status.textContent = error.name === 'AbortError' ? '已停止采用。' : error.message
    })
  }
  undoButton.onclick = () => {
    if (!undo) return
    try {
      if (!equal(snapshot(), undo.expected)) throw new Error('采用后正文已经继续编辑，请手动恢复所需内容。')
      form.editor.applyUpdates(undo.revert)
      headingInput.value = undo.oldTitle
      form.analysisTicket = undo.ticket
      undo = undefined
      undoButton.hidden = true
      clearSuggestions()
      status.textContent = '已撤销本次采用。'
    } catch (error) {
      status.textContent = error.message
    }
  }
}
