import assert from 'node:assert/strict'
import { duration, shift, days, difference, progress, punctuality, intersects } from '../web/calendar.js'
const d = '2026-12-31',
  dt = (i) => shift(d, i)
assert.equal(duration(d, d), '1 天')
assert.equal(days('2024-02-28', '2024-03-01'), 2)
assert.equal(dt(1), '2027-01-01')
assert.equal(difference(-1), '早 1 天')
const t = { num: 1, ps: dt(-4), pe: d, planned_on: dt(-5), initial_end: d }
assert.equal(progress(t, d)[1], '今日到期')
assert.equal(progress(t, dt(1))[1], '逾期 1 天')
assert.equal(progress({ ...t, finished: dt(-1) }, dt(2))[1], '早 1 天')
assert.equal(progress({ ...t, finished: d }, d)[1], '按期')
assert.equal(progress({ ...t, pe: dt(4) }, d)[1], '待核实开工')
assert.equal(progress(undefined, d, true)[1], '时间未登记')
assert.equal(intersects(t, 'plan', dt(-7), dt(-4), d), true)
assert.equal(intersects({ ...t, started: dt(-1) }, 'actual', dt(1), dt(2), d), false)
assert.equal(intersects(t, 'pe', d, d, d), true)
assert.equal(punctuality([], d).rate, '—')
assert.deepEqual(
  punctuality(
    [
      t,
      { ...t, canceled: true },
      { ...t, num: null },
      { ...t, finished: d },
      { ...t, finished: dt(-2), planned_on: dt(-1) },
      { ...t, initial_end: dt(3) },
    ],
    d,
  ),
  { due: 2, onTime: 1, lateEntry: 1, rate: '50%' },
)
console.log('PASS calendar boundaries, today, overlap, overdue and original-plan denominator')
