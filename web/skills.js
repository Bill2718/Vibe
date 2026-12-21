import { loadMethods, methodsPage, methodActions } from './methods.js'
import { mcpActions } from './mcp.js'
import { editPolicy, policySummary } from './policies.js'
import { $, api, button, esc, modal, date, option, route, state as s } from './ui.js'

const labels = { req: '需求分析', design: '方案设计', devDesign: '详细设计', dev: '代码开发', test: '系统测试' }
const scope = () => {
  if (!s.skillSystem) return 'skills'
  if (!s.system?.enabled) throw Error('请先选择已启用的系统')
  if (s.skillTarget !== s.system.id) throw Error('请先选择目标系统')
  return route('skills')
}
const caption = () => (scope() === 'skills' ? '平台默认' : s.system.name)
export async function loadSkills() {
  if (s.skillSystem && !s.skillTarget) return { choosing: true }
  if (s.skillSystem && !s.system?.enabled) return { unavailable: true }
  const [{ items, admin }, methods] = await Promise.all([api(scope()), loadMethods()])
  const runs = s.skillSystem && admin ? await history(route('skill-runs')) : undefined
  return { items, admin, methods, runs }
}

async function history(path) {
  const timeout = AbortSignal.timeout(8000)
  try {
    return await api(path, undefined, { signal: timeout })
  } catch (error) {
    if (error.status >= 500 || (!error.status && (error instanceof TypeError || timeout.aborted))) return null
    throw error
  }
}

export async function loadAISettings(tab) {
  if (tab === 'dictionary') return api(route('mcp'))
  if (tab === 'access') {
    const rows = await api(route('policies'))
    const kb = { name: s.system.knowledgeName }
    return { policies: Object.fromEntries(rows.map(r => [r.stage, r])), kb }
  }
  const [req, stages] = await Promise.all(['requirement-runs', 'stage-runs'].map(key => history(route(key))))
  return {
    missingRuns: [req === null && '需求分析', stages === null && '方案、开发和测试'].filter(Boolean),
    formal: [...(req ?? []).map(r => ({ ...r, stage: 'req' })), ...(stages ?? [])]
      .sort((a, b) => Date.parse(b.created) - Date.parse(a.created))
      .slice(0, 20),
  }
}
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
export function aiSettings(data) {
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
  return `<div class="panel sk-library">${formal}</div>`
}

export function skillPage(data) {
  const platform = !s.skillSystem
  const tabs =
    '<div class="sk-scope" role="group" aria-label="Skills 作用范围">' +
    button('平台默认', 'skillScope', 'platform', platform ? 'soft selected' : 'soft') +
    (s.systems.some(sys => sys.enabled) ? button('系统专属', 'skillScope', 'system', platform ? 'soft' : 'soft selected') : '') +
    '</div>'
  if (data.choosing) {
    $('#workspace').innerHTML = `<div class="sk-bar">${tabs}</div>
      <div class="panel sk-title" role="status"><h2>先选择目标系统</h2>
      <p>请在上方选择系统，再查看、上传或管理该系统的 Skills。上传只更新所选系统的对应阶段。</p></div>`
    $('#system')?.focus()
    return
  }
  if (data.unavailable) {
    $('#workspace').innerHTML = `<div class="sk-bar">${tabs}</div>
      <div class="panel sk-title" role="status"><h2>系统专属 Skills 暂不可用</h2>
      <p>请选择已启用的系统。查看或维护平台配置，请切换到「平台默认」。</p></div>`
    return
  }
  const rows = data.items.map(item => {
    const { stage, name, version, custom, revision, defaultRevision } = item
    const source = platform ? '平台默认' : custom ? '系统专属' : '跟随平台默认'
    const toggle =
        !platform && data.admin && item.runtimeAvailable && version
          ? button(
              (item.runtimeEnabled ? '暂停' : '启用') + labels[stage] + '试点',
              'skillRuntime',
              [stage, item.runtimeEnabled ? 0 : 1, item.runtimeRevision, version, custom ? 1 : 0].join(':'),
              item.runtimeEnabled ? 'link pause' : 'link',
            )
          : ''
    const status = item.runtimeEnabled ? '已启用' : item.runtimeAvailable ? '未启用' : '服务端未开放'
    return `<section class="sk-row"><div><h3>${labels[stage]}</h3><small>${esc(name)}</small></div>
      <div><span class="sk-version">${version ? source : '尚未上传'}</span>${platform ? '' : `<small> · ${status}</small>`}</div>
      <div class="sk-buttons">
        ${toggle}
        ${version ? button('查看', 'skillView', version) + button('下载', 'skillDownload', version + ':' + name) : ''}
        ${data.admin ? button('上传', 'skillUpload', [stage, revision, defaultRevision].join(':')) : ''}
      </div></section>`
  }).join('')
  $('#workspace').innerHTML = `<div class="sk-bar">${tabs}</div>
    <div class="panel sk-library"><div class="sk-title"><h2>${esc(caption())} · Skills</h2></div>${rows}
    ${!platform && data.admin ? `<section class="between"><h3>公共知识问答</h3>${button('编辑问答指令', 'skillPolicy', 'instructions')}</section>` : ''}
    </div>${methodsPage(data.methods)}
    ${data.runs !== undefined ? `<div class="panel sk-library">${trialHistory(data.runs)}</div>` : ''}`
}

export const skillActions = {
  ...methodActions,
  ...mcpActions,
  skillPolicy: editPolicy,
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
      s.system.name + ' · ' + title,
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
  skillScope: async (id) => {
    if (s.skillSystem !== (id === 'system')) s.skillTarget = null
    s.skillSystem = id === 'system'
    await s.refresh()
  },
  skillDownload: async (key) => {
    const [version, name] = key.split(':')
    const res = await fetch('/vibe/api/' + scope() + '/versions/' + version + '/export', {
      headers: { 'X-Vibe-User': String(s.user.id) },
    })
    if (!res.ok) throw Error((await res.json()).error || '下载失败')
    const a = document.createElement('a')
    a.href = URL.createObjectURL(await res.blob())
    a.download = name + '.zip'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 30000)
  },
  skillUpload: (key) => {
    const [stage, revision, base] = key.split(':')
    const target = scope()
    const title = caption() + (s.skillSystem ? '（' + s.system.code + '）' : '')
    const impact = s.skillSystem ? '仅更新该系统' : '更新平台默认及所有跟随默认的系统'
    modal(
      title + ' · 上传' + labels[stage],
      `<label>选择单个 Skill 的 ZIP 文件<input name="archive" type="file" accept=".zip" required></label>
       <p class="muted">不超过 5 MB。校验通过后${impact}的${labels[stage]} Skill，已有会话不变。</p>`,
      '确认上传',
      async ({ archive }) => {
        if (target !== scope()) throw Error('上传目标已变更，请重新选择系统和文件')
        if (archive.size > 5 * 1024 * 1024) throw Error('ZIP 超过 5 MB')
        await api(target + '/upload/' + stage + '?revision=' + revision + '&defaultRevision=' + base, archive)
        return labels[stage] + ' Skill 已更新'
      },
    )
  },
  skillView: async (version, btn) => {
    const target = scope()
    const row = await api(target + '/versions/' + version)
    if (!btn.isConnected || target !== scope()) return
    const paths = Object.keys(row.files).sort()
    const form = modal(
      caption() + ' · ' + labels[row.stage],
      `<div class="sk-files"><label>文件<select aria-label="文件" size="12">${paths.map(p => option(p, p, 'SKILL.md')).join('')}</select></label>
       <textarea aria-label="文件正文" spellcheck="false" readonly></textarea></div>`,
      '', null, { cls: 'sk-dialog' },
    )
    const file = $('select', form)
    file.onchange = () => { $('textarea', form).value = row.files[file.value] }
    file.onchange()
  },
}
