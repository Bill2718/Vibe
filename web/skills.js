import { mcpActions, mcpPanel } from './mcp.js'
import { editPolicy, policyLine, policyHeader, policySummary } from './policies.js'
import { $, api, button, esc, modal, can, date, notify, openDsh, option, route, state as s } from './ui.js'

const labels = { req: '需求分析', design: '方案设计', devDesign: '详细设计', dev: '代码开发', test: '系统测试' }
const scope = () => {
  if (!s.skillSystem) return 'skills'
  if (!s.system?.enabled) throw Error('请先选择已启用的系统')
  return route('skills')
}
const caption = () => (scope() === 'skills' ? '平台默认' : s.system.name)
export async function loadSkills() {
  if (s.skillSystem && !s.system?.enabled) return { unavailable: true }
  const path = scope()
  const data = await api(path)
  if (path === 'skills') return data
  const read = (key, signal) => api(path.replace(/skills$/, key), undefined, { signal })
  const history = async key => {
    const timeout = AbortSignal.timeout(8000)
    try {
      return await read(key, timeout)
    } catch (error) {
      // Monitoring is optional. Never hide account changes, access failures or a stale scope.
      if (error.status >= 500 || (!error.status && (error instanceof TypeError || timeout.aborted))) return null
      throw error
    }
  }
  const [rows, kb, mcp, runs, req, stages] = await Promise.all([
    read('policies'), read('knowledge'), read('mcp'),
    ...(data.admin ? ['skill-runs', 'requirement-runs', 'stage-runs'].map(history) : []),
  ])
  data.policies = Object.fromEntries(rows.map(r => [r.stage,r]))
  data.kb = kb
  data.mcp = mcp
  if (data.admin) {
    data.runs = runs
    data.missingRuns = [req === null && '需求分析', stages === null && '方案、开发和测试'].filter(Boolean)
    data.formal = [...(req ?? []).map(r => ({ ...r, stage: 'req' })), ...(stages ?? [])]
      .sort((a, b) => Date.parse(b.created) - Date.parse(a.created))
      .slice(0, 20)
  }
  return data
}
const view = (name, path) => button(name, 'skillView', path) + button('预览', 'skillPreview', path)
const unavailable = title =>
  `<section class="sk-trials"><h3>${title}</h3><p role="status">运行记录暂时无法读取，请稍后重试。 ${button('重试', 'skillReload')}</p></section>`
function trialHistory(runs) {
  if (runs === null) return unavailable('需求分析试用记录')
  if (!runs) return ''
  const entries = runs
    .map((r) => {
      const state = r.stopped
        ? '已停止'
        : r.expired
          ? '已过期'
          : r.loaded
            ? '插件已回读'
            : r.firstRead
              ? '已读取，待回执'
              : '等待 DSH 读取'
      const label = r.draft ? '草稿 #' + r.draft + ' · 修订 ' + r.revision : '版本 #' + r.version
      return `<details><summary>${date(r.created, true)}　${label}　${state}　${esc(r.sha256.slice(0, 12))}</summary>
    <p>运行号 ${esc(r.runId)}<br>正文摘要 ${esc(r.sha256)}<br>来源 ${esc(r.source || '暂未回读')}<br>引用文件 ${r.files.map((f) => esc(f.path)).join('、')}</p>
    ${!r.stopped && !r.expired ? button('停止试用', 'skillStop', r.runId) : ''}</details>`
    })
    .join('')
  return `<section class="sk-trials"><h3>需求分析试用记录 ${button('刷新记录', 'skillReload')}</h3>
 <p class="muted">最近 20 次 · 插件回读只说明已收到指定内容。模型实际回答请在 DSH 会话中查看。</p>${entries || '<p>暂无试用记录</p>'}</section>`
}
const download = (name, path) => button(name, 'skillDownload', path)
const expanders = new WeakMap()
export function skillPage(data) {
  const lists = new Map()
  const platform = !s.skillSystem
  const tabs =
    '<div class="sk-scope" role="group" aria-label="Skills 作用范围">' +
    button('平台默认', 'skillScope', 'platform', platform ? 'soft selected' : 'soft') +
    (s.system?.enabled ? button('系统专属', 'skillScope', 'system', platform ? 'soft' : 'soft selected') : '') +
    '</div>'
  if (data.unavailable) {
    $('#workspace').innerHTML = `<div class="sk-bar">${tabs}</div>
      <div class="panel sk-title" role="status"><h2>系统专属 Skills 暂不可用</h2>
      <p>请选择已启用的系统。查看或维护平台配置，请切换到「平台默认」。</p></div>`
    return
  }
  const note = platform
    ? '已启用试点且跟随默认的阶段将在下次新开会话时使用选用版。已有会话保留原版。'
    : '按阶段启用。需求可先试用，详细设计或代码开发任一启用后，两者需分开会话。暂停会使该阶段未完成的运行失效。'
  const formal = data.formal
    ? `<section class="sk-trials"><h3>正式运行 · ${data.missingRuns.length ? '记录不完整' : '最近 20 次'}
      ${button(data.missingRuns.length ? '重试' : '刷新记录', 'skillReload')}</h3>
   ${data.missingRuns.length ? '<p role="status">' + data.missingRuns.join('、') + '的运行记录暂时无法读取。</p>' : ''}
   ${
     data.formal
       .map((r) => {
         const ended = r.result ? '已提交 · 记录 #' + r.result : r.stopped ? '已停止' : r.expired ? '已过期' : ''
         return `<details><summary>${date(r.created, true)}　${labels[r.stage]} #${r.version}　${ended || (r.loaded ? '插件已回读' : '等待回读')}</summary>
     <p>运行号 ${esc(r.id)} · 用户 #${r.uid} · ${r.num ? '需求 #' + r.num : '新建需求'}<br>正文摘要 ${esc(r.sha256)}<br>${policySummary(r.policy)}</p>
     ${ended ? '' : button('停止运行', 'skillHalt', r.stage + ':' + r.id)}</details>`
       })
       .join('') || (data.missingRuns.length ? '' : '<p>暂无正式运行</p>')
   }</section>`
    : ''
  const rows = data.items
    .map((item) => {
      const { stage, name, version, custom, defaultVersion, defaultRevision, revision } = item
      const drafts = data.drafts?.filter((d) => d.stage === stage) ?? []
      const versions = data.versions?.filter((v) => v.stage === stage) ?? []
      const current = platform ? '平台默认' : custom ? '系统专属' : '跟随默认'
      const trial = (path) =>
        stage === 'req' && !platform && data.admin && can('req') ? button('试用', 'skillTrial', path) : ''
      const toggle =
        !platform && data.admin && item.runtimeAvailable && version
          ? button(
              (item.runtimeEnabled ? '暂停' : '启用') + labels[stage] + '试点',
              'skillRuntime',
              [stage, item.runtimeEnabled ? 0 : 1, item.runtimeRevision, version, custom ? 1 : 0].join(':'),
              item.runtimeEnabled ? 'link pause' : 'link',
            )
          : ''
      const actions = version
        ? view('查看', 'versions/' + version) +
          download('下载', 'versions/' + version) +
          (data.admin ? button('创建草稿', 'skillCopy', version) : '') +
          trial('versions/' + version)
        : ''
      const renderVersion = (v) => `<div class="sk-entry"><span>版本 #${v.id} · ${v.digest.slice(0, 10)}</span>
      ${view('查看', 'versions/' + v.id)}${download('下载', 'versions/' + v.id)}
      ${v.id === version ? '已选用' : button('选用此版本', 'skillSelect', [stage, v.id, revision].join(':'))}</div>`
      const renderDraft = (d) => `<div class="sk-entry"><span>草稿 #${d.id} · 修订 ${d.revision}</span>
      ${view('查看与编辑', 'drafts/' + d.id)}${download('下载', 'drafts/' + d.id)}
      ${trial('drafts/' + d.id)}${button('发布版本', 'skillPublish', [stage, d.id, d.revision].join(':'))}</div>`
      const recent = (rows, render, label) => {
        const shown = rows.slice(0, 3).map(render).join('')
        if (rows.length <= 3) return shown
        const key = stage + '-' + label
        lists.set(key, { render: () => rows.slice(3).map(render).join(''), collapse: '收起' + label })
        return shown + button('展开其余 ' + (rows.length - 3) + ' 个' + label, 'skillExpand', key) +
          `<div id="sk-more-${key}" hidden></div>`
      }
      const working = recent(drafts, renderDraft, '草稿')
      const history = recent(versions, renderVersion, '版本')
      return `<section><div class="sk-row"><div><h3>${labels[stage]}</h3><small>${esc(name)}</small></div>
      <div class="sk-version">${version ? current + ' · #' + version : '待平台管理员选用默认版'}${platform ? '' : '<span class="sk-state' + (item.runtimeEnabled ? ' on' : '') + '">' + (item.runtimeEnabled ? '已启用' : item.runtimeAvailable ? '未启用' : '服务端未开放') + '</span>'}</div>
      <div class="sk-buttons">${actions}${toggle}${data.admin ? button('上传', 'skillUpload', stage) : ''}</div></div>
      ${policyLine(data.policies?.[stage])}
      ${
        data.admin
          ? `<details ${!version || drafts.length ? 'open' : ''}><summary>草稿 ${drafts.length}　版本 ${versions.length}</summary>
      ${working}${history}${custom && defaultVersion ? button('恢复平台默认 #' + defaultVersion, 'skillSelect', stage + '::' + revision + ':' + defaultRevision) : ''}</details>`
          : ''
      }</section>`
    })
    .join('')
  $('#workspace').innerHTML = `<div class="sk-bar">${tabs}<div class="sk-pack">
    ${data.items.every((i) => i.version) ? button('下载五包', 'skillDownload', '', 'soft') : ''}
    ${data.admin ? button('上传五包', 'skillUpload', '', 'primary') : ''}</div></div>
    <div class="panel sk-library"><div class="sk-title"><h2>${esc(caption())} · Skills</h2>
    <p>${note}</p>${platform ? '' : policyHeader(data.kb)}</div>${rows}
    ${platform ? '' : mcpPanel(data.mcp)}
    ${platform ? '' : `<section><h3>公共知识问答</h3>${policyLine(data.policies.qa)}</section>`}${formal}${trialHistory(data.runs)}</div>`
  for (const btn of document.querySelectorAll('[data-action=skillExpand]')) {
    btn.setAttribute('aria-controls', btn.nextElementSibling.id)
    btn.setAttribute('aria-expanded', 'false')
    expanders.set(btn, { ...lists.get(btn.dataset.id), label: btn.textContent })
  }
}

export const skillActions = {
  ...mcpActions,
  skillPolicy: editPolicy,
  skillExpand: (_key, btn) => {
    const list = btn.nextElementSibling
    const { render, label, collapse } = expanders.get(btn)
    if (list.hidden && !list.childElementCount) list.innerHTML = render()
    list.hidden = !list.hidden
    btn.setAttribute('aria-expanded', String(!list.hidden))
    btn.textContent = list.hidden ? label : collapse
  },
  skillKnowledge: async () => {
    s.page = 'admin'
    s.tab = 'knowledge'
    await s.refresh()
  },
  skillReload: () => s.refresh(),
  skillRuntime: (id) => {
    const [stage, ...values] = id.split(':')
    const [enable, revision, version, custom] = values.map(Number)
    const path = route(stage === 'req' ? 'skills/runtime' : 'skills/stages')
    const title = (enable ? '启用' : '暂停') + labels[stage] + '试点'
    const split = ['dev', 'devDesign'].includes(stage)
      ? '详细设计和编码任一启用时需分开会话，切换后请重新打开。'
      : ''
    modal(
      caption() + ' · ' + title,
      enable
        ? `<p>确认已安装新版插件并核对规则。本系统新会话使用${custom ? '系统专属' : '平台默认'} #${version}。原流程会话需重开。${split}</p>`
        : `<p>未完成的本阶段运行将被终止，重新启用也不会恢复。${split}手工登记不受影响。</p>`,
      title,
      async () => {
        await api(path, {
          enabled: !!enable,
          revision,
          ...(enable ? { version } : {}),
          ...(stage === 'req' ? {} : { stage }),
        })
        return title + '成功'
      },
    )
  },
  skillHalt: (key) => {
    const [stage, id] = key.split(':')
    const path = route((stage === 'req' ? 'requirement-runs/' : 'stage-runs/') + id + '/stop')
    modal('停止运行', '<p>停止后本次运行不能再提交，已发送的文字仍在 DSH 会话中。</p>', '停止运行', async () => {
      await api(path, {})
      return '运行已停止'
    })
  },
  skillStop: (id) => {
    const path = route('skill-runs/' + id + '/stop')
    modal(
      '停止试用',
      '<p>停止后不可重新加载本次内容。已发送到 DSH 的文字仍在原会话中。</p>',
      '停止试用',
      async () => {
        await api(path, {})
        return '已停止试用'
      },
    )
  },
  skillPreview: async (path, btn) => {
    const url = scope() + '/' + path + '/preview'
    const row = await api(url)
    if (!btn.isConnected) return
    const form = modal(
      caption() + ' · ' + labels[row.stage] + ' · 静态预览',
      `<label>动作<select>${row.actions.map((a) => option(a, a === 'runtime' ? '完整运行' : a === 'runtime-retest' ? '完整复测' : a, row.action)).join('')}</select></label>
       <p class="muted"></p><textarea aria-label="装配正文" readonly></textarea>`,
      null,
      null,
      { cls: 'sk-dialog sk-preview' },
    )
    const action = $('select', form)
    const render = (item) => {
      $('textarea', form).value = item?.action?.startsWith('runtime')
        ? Object.entries(JSON.parse(item.content).files)
            .map(([path, body]) => '## ' + path + '\n' + body)
            .join('\n\n')
        : item?.content || ''
      $('p', form).textContent = item
        ? item.files.map((f) => f.path).join(' → ') + ' · ' + item.sha256
        : '正在读取…'
    }
    render(row)
    action.onchange = async () => {
      const chosen = action.value
      render(null)
      try {
        const next = await api(url + '?action=' + encodeURIComponent(chosen))
        if (next.revision !== row.revision) throw Error('草稿已更新，请重新打开')
        if (action.value === chosen) render(next)
      } catch (error) {
        if (action.value === chosen) $('p', form).textContent = error.message
      }
    }
  },
  skillTrial: async (path, btn) => {
    if (!s.skillTrial)
      return modal(
        '需要 DSH 插件',
        '<p>请通过已升级 Vibe 插件的 DSH 工作台发起试用。普通浏览器可使用静态预览。</p>',
        null,
        null,
      )
    const sid = s.system.id
    const row = await api(scope() + '/' + path + '/preview?action=new')
    if (!btn.isConnected || s.system?.id !== sid) return
    if (!row.trialSizeOk) throw Error('试用正文超过 64 KiB，请精简引用内容')
    const trial = row.revision ? { draft: row.id, revision: row.revision } : { version: row.id }
    trial.sha256 = row.sha256
    const label = row.revision ? '草稿 #' + row.id + ' · 修订 ' + row.revision : '版本 #' + row.id
    modal(
      caption() + ' · 需求分析试用',
      `<p>${label}　正文摘要 ${esc(row.sha256.slice(0, 12))}</p>
       <p>模型　${esc(s.trialModel || 'DSH 当前模型')}（以实际会话为准）</p>
       <p>将发送下方内容、系统名称和编码及试用对话。请使用模拟数据。试用 30 分钟内有效，不能读取业务记录、查知识库或正式提交。</p>
       <textarea aria-label="试用正文" readonly>${esc(row.content)}</textarea>`,
      '在 DSH 中试用',
      async () => {
        await openDsh('requirement-trial', { sid, trial })
        return '已打开试用，请在 DSH 中输入模拟需求'
      },
      { cls: 'sk-dialog sk-preview' },
    )
  },
  skillScope: async (id) => {
    s.skillSystem = id === 'system'
    await s.refresh()
  },
  skillDownload: async (path) => {
    const res = await fetch('/vibe/api/' + scope() + '/' + (path ? path + '/' : '') + 'export', {
      headers: { 'X-Vibe-User': String(s.user.id) },
    })
    if (!res.ok) throw Error((await res.json()).error || '下载失败')
    const a = document.createElement('a')
    a.href = URL.createObjectURL(await res.blob())
    a.download = 'Vibe-' + (path ? path.replace('/', '-') : 'Skills') + '.zip'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 30000)
  },
  skillUpload: (stage) => {
    const url = scope() + '/import' + (stage ? '/' + stage : '')
    modal(
      caption() + ' · 上传' + (labels[stage] || '五包'),
      '<label>ZIP 文件<input name="archive" type="file" accept=".zip" required></label><p class="muted">每包压缩后不超过 5 MB。校验通过后保存为草稿。</p>',
      '导入草稿',
      async ({ archive }) => {
        if (archive.size > (stage ? 5 : 25) * 1024 * 1024) throw Error('ZIP 超过大小限制')
        const { drafts } = await api(url, archive)
        return '已导入 ' + drafts.length + ' 份草稿'
      },
    )
  },
  skillCopy: async (version, btn) => {
    const path = scope()
    const draft = await api(path + '/drafts', { version: Number(version) })
    if (!btn.isConnected || path !== scope()) return
    const message = '已创建草稿 #' + draft.id
    const previousY = btn.getBoundingClientRect().top
    await s.refresh(message)
    const edit = $('[data-action=skillView][data-id="drafts/' + draft.id + '"]')
    if (edit) {
      // The complete workspace is replaced on refresh. Anchor the current
      // stage first, then scroll only as far as the new draft needs.
      const copy = edit.closest('section')?.querySelector('[data-action=skillCopy]')
      if (copy) edit.closest('main').scrollTop += copy.getBoundingClientRect().top - previousY
      edit.scrollIntoView({ block: 'nearest' })
      edit.focus({ preventScroll: true })
    }
    notify(message)
  },
  skillPublish: (id) => {
    const [stage, key, revision] = id.split(':')
    const path = scope() + '/drafts/' + key + '/publish'
    modal(
      caption() + ' · ' + labels[stage],
      '<p>将草稿 #' + key + ' 的第 ' + revision + ' 次修订保存为不可修改的版本。发布后需要单独选用。</p>',
      '发布版本',
      async () => '已发布版本 #' + (await api(path, { revision: Number(revision) })).version,
    )
  },
  skillSelect: (id) => {
    const [stage, key, revision, base] = id.split(':')
    const path = scope() + '/select'
    const version = key ? Number(key) : null
    modal(
      caption() + ' · ' + labels[stage],
      '<p>确认' +
        (key ? '选用版本 #' + key : '恢复跟随平台默认') +
        '？' +
        (path === 'skills/select' ? '跟随默认的系统也将引用该版本。' : '') +
        '已启用的相关阶段将在下次新开会话时生效，现有会话保留原版。</p>',
      '确认',
      async () => {
        await api(path, {
          changes: [
            { stage, version, revision: Number(revision), defaultRevision: base ? Number(base) : undefined },
          ],
        })
        return '已更新选用版本'
      },
    )
  },
  skillView: async (path, btn) => {
    const url = scope() + '/' + path
    const row = await api(url)
    if (!btn.isConnected || url !== scope() + '/' + path) return
    const editing = path.startsWith('drafts/')
    const files = row.files
    const paths = Object.keys(files).sort()
    const notes = [...row.issues, ...row.unused.map((p) => '未引用 ' + p)]
    if (editing) notes.push('相对来源版本的变更文件：' + (row.changed.join('、') || '无'))
    const changes = Object.create(null)
    const form = modal(
      caption() + ' · ' + labels[row.stage] + (editing ? ' · 草稿 #' : ' · 版本 #') + row.id,
      `<div class="sk-files"><div><label>文件<select aria-label="文件" size="12">${paths.map((p) => option(p, p, 'SKILL.md')).join('')}</select></label>
      <p class="muted">${notes.map(esc).join('<br>')}</p></div>
      <textarea aria-label="文件正文" spellcheck="false" ${editing ? '' : 'readonly'}></textarea></div>`,
      '保存草稿',
      editing
        ? async () => {
            if (!Object.keys(changes).length) throw Error('没有修改文件')
            await api(url + '/edit', { revision: row.revision, changes })
            return '草稿已保存'
          }
        : null,
      { cls: 'sk-dialog' },
    )
    const file = $('select', form),
      body = $('textarea', form)
    file.oninput = (event) => event.stopPropagation()
    file.onchange = () => {
      body.value = changes[file.value] ?? files[file.value]
    }
    body.oninput = () => {
      if (body.value === files[file.value]) delete changes[file.value]
      else changes[file.value] = body.value
    }
    file.onchange()
  },
}
