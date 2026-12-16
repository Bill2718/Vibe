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
export function punctuality(rows, today, from, to) {
  const due = rows.filter(
    (t) =>
      !t.canceled &&
      t.num &&
      t.initial_end &&
      t.initial_end <= today &&
      (!from || t.initial_end >= from) &&
      (!to || t.initial_end <= to),
  )
  const eligible = due.filter((t) => !t.finished || t.planned_on <= t.finished)
  const onTime = eligible.filter((t) => t.finished && t.finished <= t.initial_end)
  return {
    due: eligible.length,
    lateEntry: due.length - eligible.length,
    onTime: onTime.length,
    rate: eligible.length ? Math.round((onTime.length / eligible.length) * 100) + '%' : '—',
  }
}
