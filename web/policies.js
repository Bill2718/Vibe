import { $, api, button, date, esc, field, modal, option, route, state as s } from './ui.js'

const names = {
  req: '需求分析', design: '方案设计', devDesign: '详细设计',
  dev: '代码开发', test: '系统测试', qa: '公共知识问答',
}
function access(stage, config) {
  if (stage === 'qa') return config.allowModel ? '已开启' : '已暂停'
  return config.allowModel ? '继承知识库授权' : '仅人工查阅'
}
export function policySummary(row) {
  if (!row) return '未记录授权'
  return '授权 R' + row.revision + ' · ' + access(row.stage, row.config)
}
export function knowledgeAccess({ policies, kb }) {
  const source = kb.state !== 'active' ? (kb.state === 'disabled' ? '知识库已停用' : '未绑定知识库')
    : !kb.available ? '连接不可用' : kb.model ? '允许 AI 检索' : '仅人工查阅'
  return `<section class="block"><h2>AI 使用授权</h2>
    <p class="muted">当前来源 · ${esc(kb.name || '')} ${source}。各阶段只能缩小来源授权。</p>
    ${Object.entries(names).map(([stage, name]) =>
      `<div class="access-row"><strong>${name}</strong><span>${access(stage, policies[stage].config)}</span>
      ${button('设置', 'skillPolicy', stage, 'soft')}</div>`).join('')}</section>`
}

export async function editPolicy(key, btn) {
  const instructions = key === 'instructions'
  const stage = instructions ? 'qa' : key
  const path = route('policies/' + stage)
  const { config, admin, revision, defaults, history = [] } = await api(path)
  if (!btn.isConnected) return
  const qa = stage === 'qa'
  const keys = instructions ? ['opening', 'guidance'] : ['allowModel']
  const prompt = (label, name) => field(label, name, config[name], 'required maxlength="2000" rows="4"', true)
  const title = names[stage] + (instructions ? '指令' : qa ? '' : ' · AI 使用授权')
  const form = modal(
    s.system.name + ' · ' + title,
    `${admin ? `<label>载入版本<select id="policy-version">
        ${option('current', '当前 R' + revision, 'current')}${option('base', '恢复默认值')}
        ${history.slice(1).map(h => option(h.revision, 'R' + h.revision + ' · ' + date(h.created, true) + ' · 用户 #' + h.actor)).join('')}
      </select></label>` : ''}
    <fieldset ${admin ? '' : 'disabled'}>
      ${instructions ? prompt('开场要求', 'opening') + prompt('回答要求', 'guidance') :
        `<label>${qa ? '公共知识问答' : '知识库检索'}<select name="allowModel">
        ${option('true', qa ? '开启' : '继承知识库授权', config.allowModel)}
        ${option('false', qa ? '暂停' : '仅人工查阅', config.allowModel)}</select></label>`}
    </fieldset>
    ${qa ? '<p class="muted">' + (instructions ? '不改变问答开关。' : '仅使用已授权的知识，不改变问答指令。') + '</p>' : ''}
    ${admin ? `<label class="sk-ack"><input type="checkbox" required>确认发布后${qa ? '已有问答需要重新打开' : '本阶段未完成的受管运行将停止，旧检索凭据失效'}。已提交成果保留。</label>` : ''}`,
    '确认发布',
    admin ? async values => {
      // Access and instructions share one optimistic revision. Never roll back the other scope.
      const next = { ...config }
      for (const k of keys) next[k] = k === 'allowModel' ? values[k] === 'true' : values[k]
      const result = await api(path, { revision, config: next })
      return title + '已发布 R' + result.revision + (result.stopped ? '，已停止 ' + result.stopped + ' 次运行' : '')
    } : null,
    { cls: 'sk-policy-dialog' },
  )
  if (!admin) return
  const ack = $('.sk-ack input', form)
  const picker = $('#policy-version', form)
  picker.onchange = () => {
    const next = picker.value === 'base' ? defaults : picker.value === 'current' ? config
      : history.find(h => String(h.revision) === picker.value).config
    for (const k of keys) form.elements.namedItem(k).value = String(next[k])
    ack.checked = false
  }
  form.addEventListener('input', e => {
    if (e.target !== ack) ack.checked = false
  })
}
