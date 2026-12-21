import { $, api, button, date, esc, modal, route, state as s } from './ui.js'

const labels = {
  req: '需求分析',
  design: '方案设计',
  devDesign: '详细设计',
  dev: '代码开发',
  test: '系统测试',
}
const statuses = {
  pending: '等待执行',
  selected: '已选用',
  reading: '读取中',
  omitted: '可选未采用',
  loaded: '已加载',
  running: '执行中',
  completed: '已完成',
  done: '已完成',
  failed: '失败',
  skipped: '已跳过',
  waiting: '等待澄清',
}
let runs = []

export const methodProgressButton = () =>
  s.system?.compositionProtocol === 1 && s.system.enabled
    ? button('Skill 执行记录', 'methodProgress', '', 'soft')
    : ''

const detail = (step) =>
  [
    ['执行结果', step.summary],
    ['采用决定', step.decision],
    ['失败原因', step.reason],
    ['跳过原因', step.skipReason],
  ]
    .filter(([, value]) => value)
    .map(([label, value]) => '<p><span>' + label + '</span>' + esc(value) + '</p>')
    .join('')
function renderRun(run) {
  return (
    '<section class="method-run"><h3>' +
    esc(labels[run.stage] || run.stage) +
    ' · ' +
    (run.active ? '进行中' : '历史记录') +
    '</h3><small>' +
    esc(date(run.created, true)) +
    ' · ' +
    (run.source === 'system'
      ? '系统组合 R' + esc(run.revision)
      : '平台组合 R' + esc(run.defaultRevision ?? 0)) +
    ' · ' +
    esc(run.runId) +
    '</small>' +
    run.steps
      .map(
        (step) =>
          '<div class="method-edit-row"><i>' + esc(step.position) + '</i><div><b>' +
          esc(step.key) +
          '</b> · ' +
          (step.required ? '必选' : '可选') +
          '<small>' +
          esc(statuses[step.status] || step.status) +
          ' · 第 ' +
          esc(step.attempt) +
          ' 次 · 版本 ' +
          esc(step.version) +
          (step.sha256 ? ' · Vibe 工具加载' : '') +
          '</small>' +
          detail(step) +
          (step.evidence
            ? '<details><summary>查看依据</summary><ul>' +
              step.evidence.map(item => '<li>'+esc(item)+'</li>').join('') +
              '</ul></details>'
            : '') +
          '</div>' +
          (run.active && step.status === 'failed' && step.confirmation
            ? button('本次跳过', 'methodSkip', run.runId + ':' + step.position, 'soft')
            : '') +
          '</div>',
      )
      .join('') +
    '</section>'
  )
}
export const methodProgressActions = {
  methodProgress: async () => {
    const sid = s.system.id
    const result = await api(route('method-runs'))
    if (s.system?.id !== sid) return
    runs = result.items
    modal(
      'Skill 执行记录',
      '<p class="muted">当前账号的运行与历史记录。失败步骤可在原会话重试，或由本人在此确认本次跳过。</p>' +
        (runs.map(renderRun).join('') || '<p>暂无运行记录。</p>'),
      '',
      null,
      { cls: 'sk-dialog' },
    )
  },
  methodSkip: (id) => {
    const [runId, position] = id.split(':'),
      run = runs.find((i) => i.runId === runId)
    const step = run?.steps.find((i) => String(i.position) === position)
    if (!run?.active || step?.status !== 'failed' || !step.confirmation)
      throw Error('该步骤状态已变化，请重新查看')
    const sid = s.system.id
    modal(
      '确认本次跳过',
      '<p>' +
        esc(step.key) +
        ' 未成功完成。' +
        esc(step.reason || '') +
        '</p><p>跳过仅对本次运行有效，缺失项将保留在执行记录中。</p><label>跳过原因<textarea name="reason" maxlength="500" required></textarea></label>',
      '确认本次跳过',
      async ({ reason }) => {
        if (s.system?.id !== sid) throw Error('系统已切换，请重新操作')
        await api(route('method-runs/' + encodeURIComponent(runId) + '/skip'), {
          position: step.position,
          attempt: step.attempt,
          confirmation: step.confirmation,
          reason: reason.trim(),
        })
        return '本次跳过已记录'
      },
    )
  },
}
