import { $, api, dlg, esc, route, state } from './ui.js'

const sections = {
  business: '业务设计',
  technical: '技术设计',
  ui: '界面说明',
  tasks: '实施任务',
  verify: '测试建议',
}
const plain = (runs) =>
  Array.isArray(runs) ? runs.map((run) => run.text || plain(run.content)).join('') : ''
const simple = (runs) =>
  Array.isArray(runs) && runs.every((run) => run.type === 'text' && !Object.keys(run.styles || {}).length)
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const list = (title, rows) =>
  rows?.length
    ? '<section><h3>' +
      title +
      '</h3><ul>' +
      rows.map((row) => '<li>' + esc(row) + '</li>').join('') +
      '</ul></section>'
    : ''

function locateTargets(blocks) {
  return Object.entries(sections).flatMap(([kind, label]) => {
    const matches = blocks.filter((block) => block.type === 'heading' && plain(block.content) === label)
    if (matches.length !== 1) return []
    const start = blocks.indexOf(matches[0]) + 1
    const end = blocks.findIndex((block, i) => i >= start && block.type === 'heading')
    const paragraphs = blocks
      .slice(start, end < 0 ? undefined : end)
      .filter((block) => block.type === 'paragraph')
    return paragraphs.map((block, index) => ({
      id: paragraphs.length === 1 ? kind : kind + '-' + (index + 1),
      kind,
      label: paragraphs.length === 1 ? label : label + ' · 第 ' + (index + 1) + ' 段',
      value: plain(block.content),
      editable: simple(block.content) && !block.children?.length,
      block,
    }))
  })
}
const targetInput = (targets) => targets.map(({ id, kind, value }) => ({ id, kind, value }))

export function mountDesignAnalysis(form, { num, getBase }) {
  const panel = $('#design-analysis', form)
  const toggle = $('.design-toggle', form)
  const parent = $('[name=parent]', form)
  const path = route('design-analysis')
  const identity = { sid: state.system.id, uid: state.user.id }
  let controller,
    session,
    proposal,
    undo,
    messages = []
  const snapshot = () => form.editor.read()
  const active = () =>
    form.isConnected && dlg.open && state.system?.id === identity.sid && state.user?.id === identity.uid
  const basis = () => ({ num, parent: Number(parent.value), base: getBase() })
  panel.innerHTML = `
    <h2>方案设计助手</h2>
    <p class="analysis-help">同机 DSH · DeepSeek V4 Flash 将收到所选需求、方案文字、讨论内容及本轮选用的知识参考。请先核对正文中的敏感信息。</p>
    <p class="analysis-help">系统仓库　${state.system.repos?.length > 1 ? state.system.repos.length + " 个仓库" : esc([state.system.repo?.branch || state.system.branch, state.system.sha?.slice(0, 10)].filter(Boolean).join(' · ') || '尚未绑定 Git')}</p>
    <div class="analysis-history"></div>
    <label>补充约束或回答问题<textarea rows="3" maxlength="8000" placeholder="例如，沿用现有筛选控件"></textarea></label>
    <label>局部修订范围<select class="analysis-scope"><option value="">选择段落</option></select></label>
    <label class="analysis-git-choice"><input type="checkbox" class="analysis-without-git"> 不查 Git，按需求及可用制度起草</label>
    <div class="analysis-actions">
      <button type="button" class="primary analysis-generate">生成方案</button>
      <button type="button" class="soft analysis-revise">局部修订</button>
      <button type="button" class="soft analysis-review">检查遗漏</button>
      <button type="button" class="soft analysis-stop" hidden>停止</button>
    </div>
    <p class="analysis-status" role="status"></p>
    <div class="analysis-results"></div>
    <div class="analysis-actions">
      <button type="button" class="soft analysis-undo" hidden>撤销上次采用</button>
      <button type="button" class="soft analysis-clear-ticket" hidden>移除分析依据</button>
    </div>`
  const get = (selector) => $(selector, panel)
  const choice = get('.analysis-without-git')
  if (!state.system.repo || state.system.repo.bindingId) {
    choice.checked = true
    choice.disabled = true
    choice.parentElement.append(state.system.repo
      ? '。查阅个人 Git 副本请从桌面 AI 方案会话进入。'
      : '。当前系统尚未绑定仓库。')
  } else {
    choice.parentElement.append('。查阅 Git 时还会发送已授权的文件名和相关代码片段。')
  }
  const input = $('textarea', panel)
  const scope = get('.analysis-scope')
  const status = get('.analysis-status')
  const results = get('.analysis-results')
  const history = get('.analysis-history')
  const stop = get('.analysis-stop')
  const undoButton = get('.analysis-undo')
  const clearTicket = get('.analysis-clear-ticket')
  for (const element of [input, scope, get('.analysis-without-git')]) {
    for (const type of ['input', 'change']) element.addEventListener(type, (event) => event.stopPropagation())
  }

  const updateScope = () => {
    const last = scope.value
    scope.innerHTML =
      '<option value="">选择段落</option>' +
      locateTargets(snapshot().blocks)
        .map(({ id, label }) => '<option value="' + id + '">' + esc(label) + '</option>')
        .join('')
    scope.value = [...scope.options].some(({ value }) => value === last) ? last : ''
  }
  const busy = (value) => {
    for (const button of panel.querySelectorAll('button:not(.analysis-stop)')) button.disabled = value
    stop.hidden = !value
  }
  const clear = () => {
    proposal = undefined
    results.replaceChildren()
  }
  const clearEvidence = () => {
    form.designAnalysisTicket = undefined
    form.designAnalysisSnapshot = undefined
    clearTicket.hidden = true
  }
  const handleError = (error) => {
    if (!active()) return
    if (error.status === 409) session = undefined
    status.textContent = error.name === 'AbortError' ? '已停止。' : error.message
  }
  form.disposeDesignAnalysis = () => controller?.abort()
  form.resetDesignAnalysis = () => {
    controller?.abort()
    session = undo = undefined
    messages = []
    undoButton.hidden = true
    history.replaceChildren()
    clear()
    clearEvidence()
    status.textContent = '依据需求已变更，请重新核对方案。'
  }
  toggle.onclick = () => {
    panel.hidden = !panel.hidden
    toggle.setAttribute('aria-expanded', String(!panel.hidden))
    if (!panel.hidden) {
      updateScope()
      input.focus()
    }
  }
  scope.onfocus = updateScope
  get('.analysis-without-git').onchange = () => {
    controller?.abort()
    session = undefined
    clear()
  }
  stop.onclick = () => controller?.abort()
  clearTicket.onclick = () => {
    clearEvidence()
    status.textContent = '已移除分析依据，正文已保留。'
  }

  async function analyze(mode) {
    if (controller) return
    const start = snapshot()
    const selectedBasis = basis()
    const targets = locateTargets(start.blocks)
    const allowed =
      mode === 'review'
        ? []
        : mode === 'revise'
          ? targets.filter((target) => target.id === scope.value)
          : targets
    if (mode === 'revise' && !allowed.length) {
      scope.focus()
      status.textContent = '请选择需要修订的段落。'
      return
    }
    const call = new AbortController()
    controller = call
    busy(true)
    clear()
    status.textContent = choice.checked ? '正在分析所选需求和参考资料，本轮不查 Git…' : '正在分析所选需求和本地 Git…'
    const prompt =
      input.value.trim() ||
      { create: '按所选版本生成方案', revise: '修订选定段落', review: '检查验收覆盖及设计遗漏' }[mode]
    try {
      const knowledge = await form.searchKnowledge?.(prompt, call.signal)
      const reply = await api(
        path,
        {
          ...selectedBasis,
          knowledge,
          mode,
          session,
          messages: [...messages, prompt].slice(-12),
          targets: targetInput(targets),
          scope: allowed.map(({ id }) => id),
          withoutGit: choice.checked,
        },
        { signal: call.signal },
      )
      if (!active() || call.signal.aborted || !same(basis(), selectedBasis)) return
      if (knowledge && form.knowledgeTicket !== knowledge.ticket) throw Error('知识参考已变化，请重新生成方案')
      session = reply.session
      if (mode !== 'review') {
        messages = [...messages, prompt].slice(-11)
        history.innerHTML = '<details><summary>本次讨论</summary>' + list('已发送', messages) + '</details>'
        input.value = ''
      }
      const fresh = same(start, snapshot())
      const candidates = (mode === 'review' ? [] : (reply.suggestions ?? [])).flatMap((item) => {
        const target = allowed.find(({ id }) => item.target === id)
        const after = item.after ?? item.value
        return target && typeof after === 'string' ? [{ target, after }] : []
      })
      proposal = { knowledge, start, candidates, expected: start, selected: new Set(), reply, targets, selectedBasis }
      const statuses = {
        checked: '已核对代码',
        partial: '已部分核对代码',
        unavailable: '未能核对代码',
        unverified: '未核对代码',
      }
      status.textContent = fresh
        ? [statuses[reply.status] || '分析完成', reply.engine, reply.branch, reply.sha?.slice(0, 10)]
            .filter(Boolean)
            .join(' · ')
        : '正文已变更，请重新生成建议。'
      results.innerHTML =
        (new Set(targets.map((t) => t.kind)).size < 5
          ? '<p>部分章节缺失或重名，请手工核对。仅分析可定位的模板段落。</p>'
          : '') +
        list('现状依据', reply.findings) +
        list(
          '代码位置',
          reply.references?.map(({ path, from, to }) => path + ' · ' + from + '–' + to),
        ) +
        list('待确认', reply.questions) +
        list(mode === 'review' ? '当前正文验收覆盖' : '建议稿验收覆盖', reply.coverage) +
        list('提示', reply.warnings) +
        candidates
          .map(
            ({ target, after }, i) => `
          <section class="analysis-suggestion">
            <strong>${esc(target.label)}</strong>
            <p>当前　${esc(target.value || '（空）')}</p>
            <p>建议　${esc(after)}</p>
            ${fresh && target.editable ? '<button type="button" class="soft analysis-apply" data-index="' + i + '">采用</button>' : '<small>请按需手动编辑。</small>'}
          </section>`,
          )
          .join('') +
        (candidates.length
          ? '<div class="analysis-actions">' +
            (fresh && candidates.some(({ target }) => target.editable)
              ? '<button type="button" class="primary analysis-apply-all">全部采用</button>'
              : '') +
            '<button type="button" class="soft analysis-discard">放弃建议</button></div>'
          : '')
    } catch (error) {
      if (!call.signal.aborted || same(basis(), selectedBasis)) handleError(error)
    } finally {
      busy(false)
      controller = undefined
    }
  }

  async function adopt(indices) {
    if (controller || !proposal) return
    if (proposal.knowledge && proposal.knowledge.ticket !== form.knowledgeTicket)
      throw Error('知识参考已变化，请重新生成方案')
    const { candidates, expected, selected, reply, targets, selectedBasis } = proposal
    if (!same(basis(), selectedBasis) || !same(snapshot(), expected))
      throw new Error('依据或正文已变更，请重新生成建议。')
    if ($('#preview', form)?.hidden === false || dlg.dataset.busy) throw new Error('请返回编辑后再采用建议。')
    const next = new Set([...selected, ...indices])
    const updates = indices
      .filter((i) => !selected.has(i))
      .map((i) => ({
        id: candidates[i].target.block.id,
        content: [{ type: 'text', text: candidates[i].after, styles: {} }],
      }))
    if (!updates.length) return
    const doc = structuredClone(expected)
    for (const update of updates) doc.blocks.find((block) => block.id === update.id).content = update.content
    if (new TextEncoder().encode(JSON.stringify(doc)).length > 510 * 1024)
      throw new Error('正文接近提交上限，请精简建议。')
    const call = new AbortController()
    controller = call
    busy(true)
    try {
      const checked = await api(
        path + '/check',
        {
          ...selectedBasis,
          ticket: reply.ticket,
          prior:
            form.designAnalysisSnapshot === JSON.stringify(expected) ? form.designAnalysisTicket : undefined,
          targets: targetInput(targets),
          selected: [...next].map((i) => candidates[i].target.id),
        },
        { signal: call.signal },
      )
      if (!active() || call.signal.aborted) return
      if (
        !same(basis(), selectedBasis) ||
        !same(snapshot(), expected) ||
        $('#preview', form)?.hidden === false ||
        dlg.dataset.busy
      )
        throw new Error('依据或正文已变更，请重新核对后再采用。')
      const revert = updates.map(({ id }) => ({
        id,
        content: expected.blocks.find((block) => block.id === id).content,
      }))
      form.editor.applyUpdates(updates)
      undo = { revert, ticket: form.designAnalysisTicket, snapshot: form.designAnalysisSnapshot }
      form.designAnalysisTicket = checked.ticket
      form.designAnalysisSnapshot = JSON.stringify(snapshot())
      clearTicket.hidden = !checked.ticket
      undoButton.hidden = false
      proposal.expected = snapshot()
      proposal.selected = next
      dlg.dataset.dirty = '1'
      status.textContent =
        next.size < candidates.length
          ? '已部分采用。覆盖清单仍展示生成结果，请点击“检查遗漏”重新核对正文。'
          : '已采用，可继续编辑。'
    } finally {
      controller = undefined
      busy(false)
      for (const button of results.querySelectorAll('.analysis-apply')) {
        if (proposal?.selected.has(Number(button.dataset.index))) {
          button.disabled = true
          button.textContent = '已采用'
        }
      }
      const all = get('.analysis-apply-all')
      if (all)
        all.disabled = candidates.every(({ target }, i) => !target.editable || proposal?.selected.has(i))
    }
  }

  get('.analysis-generate').onclick = () => void analyze('create')
  get('.analysis-revise').onclick = () => void analyze('revise')
  get('.analysis-review').onclick = () => void analyze('review')
  results.onclick = (event) => {
    const button = event.target.closest('button')
    if (!button || controller || !proposal) return
    if (button.classList.contains('analysis-discard')) {
      clear()
      status.textContent = '已放弃待采用建议。'
      return
    }
    const indices = button.classList.contains('analysis-apply-all')
      ? proposal.candidates.flatMap(({ target }, i) => (target.editable ? [i] : []))
      : [Number(button.dataset.index)]
    void adopt(indices).catch(handleError)
  }
  undoButton.onclick = () => {
    if (!undo) return
    if (JSON.stringify(snapshot()) !== form.designAnalysisSnapshot) {
      status.textContent = '采用后正文已变更，请按需手动恢复。'
      return
    }
    form.editor.applyUpdates(undo.revert)
    form.designAnalysisTicket = undo.ticket
    form.designAnalysisSnapshot = undo.snapshot
    clearTicket.hidden = !undo.ticket
    undo = undefined
    undoButton.hidden = true
    clear()
    status.textContent = '已撤销上次采用。'
  }
}
