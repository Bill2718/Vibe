import assert from 'node:assert/strict'
import { shift } from '../web/calendar.js'
import { extent, scale, segments, matchesStage } from '../web/gantt-scale.js'

const now = '2026-12-16'
const d = (n) => shift(now, n)
const t = { num: 1, ps: d(-8), pe: d(-2), started: d(-7) }
const bounds = extent([t, { num: null, ps: '2020-01-01' }, { num: 2, canceled: true, pe: '2030-11-01' }], now)
assert.deepEqual(bounds, { start: '2026-12-07', weeks: 5 })
const axis = scale(bounds, now, 'fit', 0)
assert.equal(axis.end, '2027-01-10')
assert.equal(axis.ticks.filter((t) => t.weekend).length, 10)
assert.equal(axis.ticks.find((t) => t.active).date, now)
assert.deepEqual(segments(t, now, axis), [
  { type: 'plan', x: 1, length: 7, open: false },
  { type: 'actual', x: 2, length: 6, open: false },
  { type: 'over', x: 8, length: 2, open: true },
])
const day = scale(bounds, now, 'day', 1)
assert.equal(day.count, 21)
assert.deepEqual(segments({ ...t, started: d(-1) }, now, day), [
  { type: 'plan', x: 0, length: 1, open: false },
  { type: 'over', x: 1, length: 2, open: true },
])
assert.deepEqual(segments({ finished: now }, now, day), [{ type: 'marker', x: 2, length: 1, open: false }])
assert.deepEqual(segments({ started: now }, now, day), [{ type: 'actual', x: 2, length: 1, open: true }])
assert.deepEqual(segments({ started: d(-40) }, now, scale(bounds, now, 'day', -3)), [
  { type: 'actual', x: 0, length: 21, open: false },
])
assert.deepEqual(segments({ ps: d(50), pe: d(51) }, now, day), [])
assert.equal(scale(bounds, now, 'week', 0).ticks.length, 10)
assert.equal(scale(extent([], now), now, 'fit', 0).ticks.length, 35)
const wide = scale(extent([{ num: 1, ps: '1999-01-01', pe: '2099-12-31' }], now), now, 'fit', 0)
assert.ok(wide.ticks.length <= 10 && wide.start <= '1999-01-01' && wide.end >= '2099-12-31')
assert.equal(
  wide.ticks.reduce((sum, t) => sum + t.length, 0),
  wide.count,
)
assert.equal(matchesStage(t, 'late', now), true)
assert.equal(matchesStage({ ...t, finished: now }, 'late', now), false)
assert.equal(matchesStage({ ...t, finished: now }, 'behind', now), true)
assert.equal(matchesStage({ ...t, finished: t.pe }, 'ok', now), true)
assert.equal(matchesStage({ ...t, finished: d(-3) }, 'early', now), true)
assert.equal(matchesStage({ ...t, pe: now }, 'due', now), true)
assert.equal(matchesStage(null, 'none', now), true)
console.log(
  'PASS Gantt calendar, span clipping, missing dates, year boundaries, bounded ticks and variance filters',
)
