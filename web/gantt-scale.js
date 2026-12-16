import { days, shift } from './calendar.js'

const monday = (date) => shift(date, -((new Date(date).getUTCDay() + 6) % 7))

// Only numbered requirements influence the shared axis. A wide range changes tick
// spacing, never the duration of a bar or the number of DOM nodes per day.
export function extent(times, now) {
  let first, last
  for (const t of times) {
    if (!t.num || t.canceled) continue
    for (const date of [t.ps, t.pe, t.started, t.finished || (t.started && now)]) {
      if (!date) continue
      if (!first || date < first) first = date
      if (!last || date > last) last = date
    }
  }
  const start = monday(first || shift(now, -14))
  const weeks = Math.max(5, 1 + days(start, monday(last || now)) / 7)
  return { start, weeks }
}

export function scale(bounds, now, mode, offset) {
  const fit = mode === 'fit'
  const weeks = fit ? bounds.weeks : mode === 'week' ? 10 : 3
  const count = weeks * 7
  const base = fit ? bounds.start : shift(monday(now), -7 * Math.floor((weeks - 1) / 2))
  const start = shift(base, offset * 7)
  const step = weeks <= 5 ? 1 : Math.ceil(weeks / 10) * 7
  const ticks = []
  for (let i = 0; i < count; i += step) {
    const date = shift(start, i)
    const length = Math.min(step, count - i)
    ticks.push({
      date,
      length,
      weekend: step === 1 && i % 7 >= 5,
      active: now >= date && days(date, now) < length,
    })
  }
  const end = shift(start, count - 1)
  return { start, end, count, step, ticks, todayIndex: days(start, now) }
}

// All endpoints are inclusive. An unknown start is a completion marker, never
// inferred from the plan. Do not extend unfinished work beyond today.
export function segments(t, now, axis) {
  const list = []
  function add(type, a, b, open = false) {
    if (!a || !b || b < a || b < axis.start || a > axis.end) return
    const x = Math.max(0, days(axis.start, a))
    const right = Math.min(axis.count, days(axis.start, b) + 1)
    list.push({ type, x, length: right - x, open: open && b <= axis.end })
  }
  add('plan', t.ps, t.pe)
  if (t.started) {
    const end = t.finished || now
    if (t.pe && end > t.pe) {
      add('actual', t.started, t.pe)
      add('over', t.started > t.pe ? t.started : shift(t.pe, 1), end, !t.finished)
    } else add('actual', t.started, end, !t.finished)
  } else if (t.finished) add('marker', t.finished, t.finished)
  return list
}

export function matchesStage(t, filter, now) {
  const { pe, started, finished } = t || {}
  switch (filter) {
    case 'late':
      return !!pe && !finished && pe < now
    case 'due':
      return !finished && pe === now
    case 'behind':
      return !!pe && !!finished && finished > pe
    case 'early':
      return !!pe && !!finished && finished < pe
    case 'ok':
      return !!pe && finished === pe
    case 'running':
      return !!started && !finished
    case 'future':
      return !!pe && !started && !finished
    case 'none':
      return !pe
    default:
      return true
  }
}
