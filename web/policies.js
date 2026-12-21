import { $, api, button, date, esc, field, modal, option, route, state as s } from './ui.js'

const names = {
  req: '需求分析',
  design: '方案设计',
  devDesign: '详细设计',
  dev: '代码开发',
  test: '系统测试',
  qa: '公共知识问答',
}
function access(stage, config) {
  if (!config.allowModel) return stage === 'qa' ? '已暂停' : '仅人工检索'
  return '遵循知识库授权'
}
export function policySummary(row) {
  if (!row) return '未记录 AI 配置'
  const { config: c, revision } = row
  const model = c.model
    ? ' · 子调用计划 ' +
      esc(c.model) +
      ' · 生成 ' +
      c.generateTokens +
      ' / 评审 ' +
      c.reviewTokens +
      ' tokens'
    : ''
  return (
    '配置 R' +
    revision +
    ' · ' +
    access(row.stage, c) +
    ' · 最多 ' +
    c.hits +
    ' 段 × ' +
    c.chars +
    ' 字' +
    model +
    (c.revisions === undefined ? '' : ' · 最多自动修订 ' + c.revisions + ' 次')
  )
}
export function policyLine(row) {
  if (!row) return ''
  return `<div class="sk-policy-line">${button('AI 配置', 'skillPolicy', row.stage)}
    <span>${policySummary(row)}</span><code>${esc(row.tool)}</code></div>`
}
function kbLabel(k) {
  if (k.state !== 'active') return k.state === 'disabled' ? '知识库已停用' : '尚未绑定知识库'
  if (!k.available) return '知识库连接配置不可用'
  return (
    (k.name || '已绑定') +
    ' · 第 ' +
    k.revision +
    ' 版 · ' +
    (k.model ? '来源允许模型检索' : '来源仅供人工查阅')
  )
}
export function policyHeader(k) {
  return `<div class="sk-policy-info"><div>${esc(kbLabel(k))}　${button('查看知识库', 'skillKnowledge')}</div>
    <p>主会话跟随 DSH，${s.trialModel ? '宿主默认 ' + esc(s.trialModel) : '当前模型未知'}。业务动作按角色授权，Vibe 内置字典可按系统和阶段单独授权。</p>
    ${s.policySessions ? '' : '<p>公共问答与开发参数需在已升级的 DSH 插件中使用。</p>'}</div>`
}

export async function editPolicy(stage, btn) {
  const path = route('policies/' + stage)
  const [row, k] = await Promise.all([api(path), api(route('knowledge'))])
  if (!btn.isConnected || path !== route('policies/' + stage)) return
  const { config: c, admin, revision, defaults, history = [] } = row
  const qa = stage === 'qa'
  const count = (label, key, min, max) =>
    field(label, key, c[key], `type="number" min="${min}" max="${max}" required`)
  const prompt = (label, key) => field(label, key, c[key], 'required maxlength="2000" rows="4"', true)
  const historyPicker = admin
    ? `<label>载入配置供编辑<select id="policy-version">
    ${option('current', '当前 R' + revision, 'current')}${option('base', '恢复默认值')}
    ${history
      .slice(1)
      .map((h) =>
        option(h.revision, 'R' + h.revision + ' · ' + date(h.created, true) + ' · 用户 #' + h.actor),
      )
      .join('')}</select></label>`
    : ''
  const form = modal(
    s.system.name + ' · ' + names[stage] + ' · AI 配置 R' + revision,
    `<p class="muted">${esc(kbLabel(k))}。配置仅作用于本系统的${names[stage]}。</p>
    <p class="muted">${qa ? '问答使用下方开场和回答要求。' : '可在 Skill 预览中按动作查看提示词。动作包括 ' + row.actions.map(esc).join('、')}</p>
    ${historyPicker}
    <fieldset ${admin ? '' : 'disabled'}>
      <legend>知识检索</legend>
      <div class="sk-policy-fields">
      <label>模型检索<select name="allowModel">${option('true', '遵循知识库授权', c.allowModel)}${option('false', qa ? '暂停问答' : '仅人工检索', c.allowModel)}</select></label>
      ${count('命中段数（1～5）', 'hits', 1, 5)}${count('每段字数（50～600）', 'chars', 50, 600)}
      </div>
      <p class="muted">${qa ? '每次追问都要检索。资料指令无效，引用须注明来源。' : '已绑定时仍须核对知识依据。仅人工检索时，请通过表单完成核对。'}</p>
      ${qa ? prompt('开场要求', 'opening') + prompt('检索后的回答要求', 'guidance') : ''}
      ${
        c.model
          ? `<h3>受管子调用</h3>
      <p class="muted">仅在此阶段启用 Skill 后使用。提供方为 deepseek-official，切换模型可能增加费用。不可用时停止。</p>
      <label>计划模型<select name="model">${row.models.map((m) => option(m, m, c.model)).join('')}</select></label>
      <div class="sk-policy-fields">${count('生成上限（tokens）', 'generateTokens', 1024, 10500)}
      ${count('评审上限（tokens）', 'reviewTokens', 1024, 6000)}
      ${stage === 'devDesign' ? count('自动修订（0～2 次）', 'revisions', 0, 2) : ''}</div>`
          : ''
      }
    </fieldset>
    ${admin ? `<label class="sk-ack"><input type="checkbox" required>确认发布后${qa ? '已有问答需要重新打开' : '本阶段未完成的受管运行将停止，旧检索凭据失效'}。已提交成果保留。</label>` : ''}`,
    '发布配置',
    admin
      ? async (values) => {
          const config = Object.fromEntries(
            Object.keys(c).map((key) => [
              key,
              typeof c[key] === 'number'
                ? Number(values[key])
                : key === 'allowModel'
                  ? values[key] === 'true'
                  : values[key],
            ]),
          )
          const result = await api(path, { revision, config })
          return (
            names[stage] +
            '已发布 R' +
            result.revision +
            (result.stopped ? '，已停止 ' + result.stopped + ' 次运行' : '')
          )
        }
      : null,
    { cls: 'sk-policy-dialog' },
  )
  if (!admin) return
  const ack = $('.sk-ack input', form)
  const picker = $('#policy-version', form)
  picker.onchange = () => {
    const value = picker.value
    const next =
      value === 'base'
        ? defaults
        : value === 'current'
          ? c
          : history.find((h) => String(h.revision) === value).config
    for (const [key, v] of Object.entries(next)) form.elements.namedItem(key).value = String(v)
    ack.checked = false
  }
  form.addEventListener('input', (e) => {
    if (e.target !== ack) ack.checked = false
  })
}
