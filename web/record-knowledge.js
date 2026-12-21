import { $, api, esc, route, state } from './ui.js'

function upstream(prior, label = '需求') {
  if (!prior) return ''
  return (
    '<div class="kb-prior"><b>依据' +
    label +
    '的知识参考</b>' +
    (prior.references.length
      ? prior.references
          .map(
            (r) =>
              '<p>' +
              label +
              ' ' +
              esc(r.ref) +
              ' · ' +
              esc(r.target) +
              ' · ' +
              esc(r.state) +
              (r.current ? ' → 本轮 ' + esc(r.current) : '') +
              '<br>' +
              esc(r.note) +
              '</p>',
          )
          .join('')
      : '<p>' +
        (prior.status === 'empty' ? '当时未命中' : '当时未核验') +
        ' · ' +
        esc(prior.reason) +
        '</p>') +
    '</div>'
  )
}
const requirementTargets = ['详细需求', '验收标准', '需求目标', '需求背景', '不适用', '冲突已处理']
function historyOf(review, kind) {
  if (kind === 'dev' || kind === 'test')
    return (
      upstream(review.requirementPrior) +
      upstream(review.prior, '方案') +
      upstream(review.developmentPrior, '开发设计') +
      upstream(review.codingPrior, '编码与自测')
    )
  return kind === 'devDesign'
    ? upstream(review.requirementPrior) + upstream(review.prior, '方案')
    : upstream(review.prior)
}
export function knowledgeSummary(review, kind) {
  if (!review) return ''
  const status = { found: '已核对', empty: '未命中', failed: '检索失败 · 人工例外' }[review.status]
  return (
    '<section class="req-knowledge"><strong>知识参考 · ' +
    status + (review.policyRevision == null ? '' : ' · 配置 R' + review.policyRevision) +
    '</strong>' +
    historyOf(review, kind) +
    (review.references || review.decisions)
      .map(
        (d) =>
          '<p>' +
          esc(d.ref) +
          '　' +
          esc(d.target || '待核对') +
          (d.cases ? ' · ' + esc(d.cases.join('、')) : '') +
          '　' +
          esc(d.note) +
          (review.references
            ? '　<button type="button" class="link" data-ref="' + esc(d.ref) + '">查看来源</button></p>'
            : '</p>'),
      )
      .join('') +
    (review.reason ? '<p>' + esc(review.reason) + '</p>' : '') +
    '</section>'
  )
}

function keywords(text) {
  const words = Array.from(
    new Intl.Segmenter('zh', { granularity: 'word' }).segment(text),
    (x) => x.segment,
  ).filter((w) => /^[\p{Script=Han}]{2,8}$/u.test(w))
  const phrases =
    text.match(
      /[\p{Script=Han}]{1,5}(?:单|表|码|库|车间|权限|范围|角色|部门|编号|记录|流程|日期|审批|状态)/gu,
    ) || []
  const common = new Set([
    '希望',
    '需要',
    '直接',
    '生成',
    '帮我',
    '请问',
    '用户',
    '可以',
    '成稿',
    '根据',
    '确认',
    '如何',
    '什么',
  ])
  return [...new Set([...phrases, ...words.filter((w) => !common.has(w))])]
    .slice(0, 12)
    .join(' ')
    .slice(0, 64)
}

export function mountKnowledge(form, num, getBase, kind) {
  const box = $('#req-knowledge', form)
  if (!box) return
  const path = route('knowledge/search')
  const revision = state.system.knowledgeRevision
  const query = $('input', box)
  const status = $('summary', box)
  const results = $('.kb-results', box)
  const button = $('button', box)
  const parent = $('[name=parent]', form)
  const sha = kind === 'dev' ? $('[name=sha]', form) : null
  const testing = kind === 'test'
  const commit = () => (testing ? form.testSha : sha?.value.trim().toLowerCase())
  const targets = testing
    ? ['测试项', '测试环境', '问题与备注', '不适用', '冲突已处理']
    : sha
      ? ['变更说明', '自测情况', '测试注意事项', '不适用', '冲突已处理']
      : kind === 'devDesign'
        ? [
            '开发目标与范围',
            '详细技术设计',
            '模块及代码结构设计',
            '数据库详细设计',
            '接口详细设计',
            '核心业务逻辑',
            '异常处理及安全设计',
            '开发任务分解',
            '自测设计',
            '范围与依据',
            '技术路径与契约',
            '数据库变更表',
            '文件变更表',
            '函数变更表与逻辑对照',
            '单元测试与回归表',
            '风险与确认',
            '不适用',
            '冲突已处理',
          ]
        : parent
          ? ['业务设计', '技术设计', '界面说明', '实施任务', '测试建议', '不适用', '冲突已处理']
          : requirementTargets
  const title = $('[name=title]', form)
  const topic = () => (parent ? form.knowledgeTitle || '' : title.value)
  let last,
    reviewedDoc,
    seq = 0
  const snapshot = () =>
    JSON.stringify([
      topic(),
      sha
        ? [commit(), ...['changes', 'self', 'notes'].map((name) => form.elements.namedItem(name).value)]
        : form.editor.read(),
    ])
  const reviewError = '请检索并逐条核对知识参考，填写关联位置和处理意见'
  const changedError = '核对后正文有修改，请重新检索或更新知识参考处理意见'
  const caseError = '请填写关联测试项的编号，如 TC-01、TC-02'
  const invalidCases = (d) => d.cases && (!d.cases.length || d.cases.some((id) => !/^TC-[0-9]{1,6}$/.test(id)))
  function readDecisions() {
    const decisions = [...results.querySelectorAll('.kb-hit')].map((node, i) => ({
      ref: last.hits[i].ref,
      target: $('select', node).value,
      note: $('input', node).value.trim(),
      ...(testing &&
        $('select', node).value === '测试项' && {
          cases: $('.tc-links', node)
            .value.trim()
            .split(/[、,，\s]+/)
            .filter(Boolean),
        }),
    }))
    const reason = decisions.length ? undefined : $('input', results).value.trim()
    return { decisions, reason }
  }
  function updateProgress() {
    if (!last || last.hash !== commit() || last.base !== getBase()) return
    const { decisions, reason } = readDecisions()
    const count = decisions.filter((d) => d.target && d.note && !invalidCases(d)).length
    if (decisions.length)
      status.textContent = '知识参考 · 命中 ' + decisions.length + ' 条 · 已填写 ' + count + '/' + decisions.length
    if (reason === '' || count !== decisions.length) return
    const error = $('footer .error', form)
    if (error && [reviewError, changedError, caseError].includes(error.textContent)) error.textContent = ''
  }
  results.oninput = () => {
    reviewedDoc = snapshot()
    updateProgress()
  }
  function reset() {
    seq++
    form.knowledgeTicket = undefined
    last = null
    if (testing) form.testingChanged?.()
    reviewedDoc = undefined
    results.replaceChildren()
    status.textContent = '知识参考 · 待检索'
    button.disabled = false
  }
  query.oninput = reset
  form.resetKnowledge = () => {
    reset()
    query.value = ''
  }
  sha?.addEventListener('input', reset)
  title?.addEventListener('input', form.resetKnowledge)
  query.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault()
      button.click()
    }
  }
  async function search(prompt, model, signal) {
    const q =
      query.value.trim() ||
      (parent
        ? ((topic().match(/[\p{Script=Han}]{2,}/gu) || []).join(' ').slice(0, 50) || '业务规则') +
          (testing
            ? ' 系统测试 验收规范'
            : sha
              ? ' 编码 自测规范'
              : kind === 'devDesign'
                ? ' 开发规范'
                : ' 设计规范')
        : keywords(topic() + ' ' + prompt))
    if (q.length < 2) {
      box.open = true
      throw Error('请填写知识参考关键词，至少两个字')
    }
    const hash = commit()
    if ((testing || sha) && !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(hash))
      throw Error('请先选择或填写完整 Git 提交')
    const base = getBase()
    reset()
    const run = seq
    status.textContent = '知识参考 · 检索中…'
    button.disabled = true
    try {
      const requestId = form.requestId
      const result = await api(
        path,
        {
          revision,
          num,
          base,
          requestId,
          query: q,
          sha: hash,
          model,
          ...(parent && { stage: kind, parent: Number(parent.value) }),
        },
        { signal },
      )
      if (hash !== commit() || run !== seq || !form.isConnected || base !== getBase())
        throw Error('需求已变化，请重新检索')
      last = { ...result, base, hash, model, requestId }
      form.knowledgeTicket = result.ticket
      status.textContent =
        '知识参考 · ' +
        (result.hits.length
          ? '命中 ' + result.hits.length + ' 条，请核对'
          : result.status === 'failed'
            ? '检索失败，可重试或说明例外'
            : '未命中，请调整关键词或说明原因')
      box.open = true
      results.innerHTML =
        historyOf(result, kind) +
        '<p class="muted">本次关键词　' +
        esc(q) +
        '</p>' +
        (result.hits.length
          ? result.hits
              .map(
                (h) =>
                  '<div class="kb-hit"><strong>' +
                  h.ref +
                  '　' +
                  esc(h.title) +
                  (h.position == null ? '' : ' · 片段 ' + (h.position + 1)) +
                  '</strong><p>' +
                  esc(h.excerpt) +
                  '</p><label>关联位置<select><option value="">请选择</option>' +
                  targets.map((t) => '<option>' + t + '</option>').join('') +
                  '</select></label><input aria-label="处理意见 ' +
                  h.ref +
                  '" maxlength="300" placeholder="说明影响、排除原因或冲突处理结果">' +
                  (testing
                    ? '<input class="tc-links" aria-label="测试项编号 ' +
                      h.ref +
                      '" placeholder="关联测试项时填 TC-01、TC-02">'
                    : '') +
                  '</div>',
              )
              .join('')
          : '<input aria-label="继续提交原因" maxlength="300" placeholder="说明继续提交的原因">')
      if (testing && model) form.testingChanged?.(result.hits)
      return { ticket: result.ticket, requestId }
    } catch (e) {
      if (seq === run) status.textContent = '知识参考 · ' + e.message
      throw e
    } finally {
      if (seq === run) button.disabled = false
    }
  }
  button.onclick = () =>
    search('', false).catch((e) => {
      status.textContent = '知识参考 · ' + e.message
    })
  form.searchKnowledge = (prompt, signal) => search(prompt, true, signal)
  if (testing) {
    form.verifyTesting = async () => {
      const task = last
      if (!task?.model) throw Error('请先检索并预览可复制依据')
      try {
        await api(route('knowledge/verify'), {
          stage: kind,
          parent: Number(parent.value),
          num,
          base: task.base,
          requestId: task.requestId,
          sha: task.hash,
          ticket: task.ticket,
        })
      } catch (error) {
        if (last === task) reset()
        throw error
      }
      if (last !== task || !form.isConnected) throw Error('测试依据已变化')
    }
    form.linkCases = (links = {}) => {
      for (const [i, node] of [...results.querySelectorAll('.kb-hit')].entries()) {
        const ids = links[last.hits[i].ref] || []
        $('.tc-links', node).value = ids.join('、')
        if (ids.length) $('select', node).value = '测试项'
      }
      reviewedDoc = undefined
      updateProgress()
    }
  }
  form.readKnowledge = (preview = false) => {
    const invalid = () => {
      box.open = true
      box.scrollIntoView({ block: 'center' })
      throw Error(reviewError)
    }
    if (!last || last.hash !== commit() || last.base !== getBase()) {
      if (preview) return ''
      return invalid()
    }
    const { decisions, reason } = readDecisions()
    if (preview)
      return knowledgeSummary(
        {
          status: last.status,
          decisions,
          reason,
          prior: last.prior,
          requirementPrior: last.requirementPrior,
          developmentPrior: last.developmentPrior,
          codingPrior: last.codingPrior,
        },
        kind,
      )
    if (reviewedDoc && reviewedDoc !== snapshot()) {
      box.open = true
      box.scrollIntoView({ block: 'center' })
      throw Error(changedError)
    }
    if (decisions.some(invalidCases)) throw Error(caseError)
    if (reason === '' || decisions.some((d) => !d.target || !d.note)) return invalid()
    return { ticket: last.ticket, decisions, reason }
  }
}

export function wireKnowledge(reader, id) {
  const path = route('records/' + id + '/knowledge/')
  for (const button of reader.querySelectorAll('.req-knowledge [data-ref]')) {
    button.onclick = async () => {
      const line = button.parentElement
      if (line.nextElementSibling?.classList.contains('kb-origin')) {
        line.nextElementSibling.remove()
        button.textContent = '查看来源'
        return
      }
      button.disabled = true
      const origin = document.createElement('div')
      origin.className = 'kb-origin'
      try {
        const result = await api(path + button.dataset.ref)
        origin.textContent =
          (result.changed ? '来源内容已变化，以下为当前片段 · ' : '') + result.title + '　' + result.excerpt
      } catch (err) {
        origin.textContent = err.message
      } finally {
        button.disabled = false
      }
      if (!line.isConnected) return
      line.after(origin)
      button.textContent = '收起来源'
    }
  }
}
