// All values are business dates, not browser-local instants.
export const days = (a, b) => (Date.parse(b) - Date.parse(a)) / 86400000
export const shift = (d, n) => new Date(Date.parse(d) + 86400000 * n).toISOString().slice(0, 10)
export const duration = (a, b) => (a && b ? days(a, b) + 1 + ' 天' : '—')
export const difference = (n) => (n === 0 ? '按期' : (n > 0 ? '晚 ' : '早 ') + Math.abs(n) + ' 天')
export function progress(t, now, hasRecord = false) {
  const { pe, ps, started, finished } = t || {}
  if (!pe)
    return [
      'quiet',
      finished ? '无计划已完成' : started ? '未排期 · 进行中' : hasRecord ? '时间未登记' : '未排期',
    ]
  const n = days(pe, finished || now)
  if (finished) return [n > 0 ? 'late' : 'ok', difference(n)]
  if (n > 0) return ['late', '逾期 ' + n + ' 天']
  if (!n) return ['soon', '今日到期']
  if (n >= -2) return ['soon', '剩 ' + -n + ' 天']
  if (!started && ps < now) return ['soon', '待核实开工']
  return ['quiet', started ? '进行中' : '未开始']
}
export function intersects(t, field, from, to, today) {
  if (!from && !to) return true
  let a = t?.[field],
    b = a
  if (field === 'plan') {
    a = t?.ps
    b = t?.pe
  }
  if (field === 'actual') {
    a = t?.started || t?.finished
    b = t?.finished || today
  }
  return !!(a && (!from || b >= from) && (!to || a <= to))
}
export function initialPlanResult(t, today, from, to) {
  if (t.canceled || !t.num) return '已撤销或未绑定'
  if (!t.initial_end) return '无首次计划'
  if ((from && t.initial_end < from) || (to && t.initial_end > to)) return '区间外'
  if (t.initial_end > today) return '尚未到期'
  if (t.finished && t.planned_on > t.finished) return '事后补录'
  if (!t.finished) return '到期未完'
  return t.finished <= t.initial_end ? '按期完成' : '延期完成'
}
export function punctuality(rows, today, from, to) {
  let due = 0,
    onTime = 0,
    lateEntry = 0
  for (const row of rows) {
    const result = initialPlanResult(row, today, from, to)
    if (result === '事后补录') lateEntry++
    if (result === '按期完成') onTime++
    if (['到期未完', '按期完成', '延期完成'].includes(result)) due++
  }
  return { due, onTime, lateEntry, rate: due ? Math.round((onTime / due) * 100) + '%' : '—' }
}
