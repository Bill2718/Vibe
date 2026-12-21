import { $, all, api, button, date, esc, field, modal, route, state as s } from './ui.js'

const names = {
  req: '需求分析',
  design: '方案设计',
  devDesign: '详细设计',
  dev: '代码开发',
  test: '系统测试',
}
const results = { success: '已返回', invalid: '参数不符', denied: '拒绝' }
export function mcpPanel({ admin, items, events }) {
  const rows = items.map((g) => `<div class="mcp-grant">
    <strong>${esc(g.alias)}</strong> · R${g.revision} · ${g.enabled ? '已授权' : '已暂停'}
    ${admin ? button(g.enabled ? '编辑' : '编辑并启用', 'mcpEdit', g.id + ':' + g.revision) : ''}
    ${admin && g.enabled ? button('暂停授权', 'mcpPause', g.id + ':' + g.revision) : ''}
    <p>${esc(g.purpose)} · ${g.stages.map((k) => names[k]).join('、')}</p>
    <p>可查询字段　${g.inputs.field.map(esc).join('、')}</p>
    ${admin ? `<details><summary>查看字典（${g.entries.length} 条）</summary>
      ${g.entries.map((e) => `<p>${esc(e.field)} · ${esc(e.dictionary)}　${esc(e.meaning)}</p>`).join('')}</details>` : ''}
  </div>`).join('')
  const history = admin
    ? `<details><summary>最近调用（${events.length}）</summary>
      ${events.map((e) => `<p>${date(e.created, true)} · 用户 #${e.uid} · ${names[e.stage]} · ${esc(e.alias || '未授权')}${e.revision ? ' R' + e.revision : ''} · ${results[e.state] || '历史调用'} · ${e.elapsed ?? '—'} ms<br>运行号 ${esc(e.run)}</p>`).join('') || '<p>暂无调用记录</p>'}</details>`
    : ''
  return `<section class="mcp-panel"><h3>Vibe 内置只读工具　${admin ? button('新增字典', 'mcpEdit') : ''} ${button('刷新', 'skillReload')}</h3>
    <p class="muted">字典由当前系统维护，按阶段授权给 DSH 中的 Skill。无需另装 MCP 服务。修改或暂停后，旧会话无法再调用原授权。${s.mcpSessions ? '' : '使用字典需安装支持此功能的新版 Vibe 插件。'}</p>
    ${rows || '<p>暂无字典。五个阶段可照常使用。</p>'}${history}</section>`
}
function row(e = {}) {
  return `<div class="mcp-entry">
    ${field('字段标识', 'field', e.field, 'required maxlength="64" placeholder="required_qty"')}
    ${field('字典编号', 'dictionary', e.dictionary, 'required maxlength="64" placeholder="BOM-QTY-001"')}
    <button type="button" class="link" data-remove-entry>移除</button>
    ${field('释义', 'meaning', e.meaning, 'required maxlength="500" placeholder="工单所需物料数量"')}
  </div>`
}
export const mcpActions = {
  mcpPause: (id, btn) => {
    const [key, revision] = id.split(':').map(Number)
    const path = route('mcp/pause')
    const name = $('strong', btn.closest('.mcp-grant')).textContent
    modal(s.system.name + ' · 暂停 ' + name,
      '<p>立即停止此字典的所有阶段授权。已返回的内容仍在原会话中。</p>',
      '暂停授权', async () => {
        await api(path, { id: key, revision })
        return '授权已暂停'
      })
  },
  mcpEdit: async (id, btn) => {
    const path = route('mcp')
    const [key, revision] = id.split(':').map(Number)
    const item = id ? (await api(path)).items.find((g) => g.id === key) : null
    if (!btn.isConnected || route('mcp') !== path) return
    if (id && item?.revision !== revision) throw Error('字典已变化，请刷新')
    const form = modal(s.system.name + (item ? ' · 编辑字典 R' + revision : ' · 新增字典'),
      field('业务别名', 'alias', item?.alias, 'required pattern="[a-z][a-z0-9_\\-]{1,39}" maxlength="40" placeholder="bom_dict"') +
      field('用途', 'purpose', item?.purpose, 'required maxlength="160" placeholder="查询 BOM 字段含义"') +
      `<h3>可使用的阶段</h3><div class="mcp-stages">${Object.entries(names).map(([k, name]) =>
        `<label class="sk-ack"><input type="checkbox" name="stages" value="${k}" ${item?.enabled && item.stages.includes(k) ? 'checked' : ''}>${name}</label>`).join('')}</div>
      <h3>字典条目</h3><p>字段标识和编号可用中英文、数字、点、下划线或短横线。每个字典最多 24 条。</p>
      <div class="mcp-entries">${item ? item.entries.map(row).join('') : row()}</div>
      <button type="button" class="link" data-add-entry>添加条目</button>
      <label class="sk-ack"><input type="checkbox" required>允许 DSH 模型按所选阶段读取以上内容。已核对无凭据和敏感数据。</label>`,
      '发布并授权', async (values, form) => {
        const stages = new FormData(form).getAll('stages')
        if (!stages.length) throw Error('请至少选择一个阶段')
        const entries = all('.mcp-entry', form).map((el) =>
          Object.fromEntries(all('input', el).map((input) => [input.name, input.value.trim()])))
        if (new Set(entries.map((e) => e.field)).size !== entries.length) throw Error('字段标识不能重复')
        const saved = await api(path + '/bind', {
          id: item?.id, revision: item?.revision ?? 0, alias: values.alias,
          purpose: values.purpose, stages, entries, confirmed: true,
        })
        return '字典已发布 R' + saved.revision
      }, { cls: 'sk-policy-dialog' })
    const ack = $('input[type=checkbox][required]', form)
    const add = $('[data-add-entry]', form)
    function update() {
      const rows = all('.mcp-entry', form)
      add.disabled = rows.length >= 24
      for (const btn of all('[data-remove-entry]', form)) btn.disabled = rows.length === 1
      ack.checked = false
    }
    form.addEventListener('input', (e) => { if (e.target !== ack) ack.checked = false }, { capture: true })
    form.addEventListener('click', (e) => {
      if (e.target === add) {
        $('.mcp-entries', form).insertAdjacentHTML('beforeend', row())
        $('.mcp-entry:last-child input', form).focus()
      } else if (e.target.matches('[data-remove-entry]')) e.target.closest('.mcp-entry').remove()
      else return
      form.dispatchEvent(new Event('input'))
      update()
    })
    update()
  },
}
