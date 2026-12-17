import assert from 'node:assert/strict'
import { makeDraft } from '../plugin/session.mjs'

export async function seedContext(api, root) {
  const submit = (title, detail, base = 0) => api(root + '/records', {
    kind: 'req', base, ...(base ? { num: 1 } : {}),
    content: makeDraft(null, {
      action: 'draft', title, background: '合成演练', goal: '追踪维修', detail,
      cases: [{ scene: '验收', expected: '完成' }],
    }),
  })
  await submit('维修单归档', '保存七天')
  await submit('维修单归档复核', '保存九十天', 1)
  for (let n = 2; n <= 1000; n++) await submit('巡检任务' + n, '不应出现在概览')
  const list = (query = '') => api(root + '/board/requirement-context' + query)
  const first = await list()
  assert.equal(first.systemTotal, 1000)
  assert.deepEqual(first.items.map(x => x.num), [1000,999,998,997,996])
  assert.ok(!JSON.stringify(first).includes('不应出现在概览'))
  assert.equal((await list('?before=' + first.nextBefore)).items[0].num, 995)
  const result = await list('?keyword=' + encodeURIComponent('维修单'))
  assert.deepEqual(result.items.map(x => x.version), [2])
  assert.equal(result.nextBefore, null)
  const history = await list('?num=1')
  assert.match(history.items[0].excerpt, /九十天/)
  assert.match(history.items[1].excerpt, /七天/)
  console.log('PASS 1000 requirements, overview bytes', Buffer.byteLength(JSON.stringify(first)), 'pagination, search and history')
}
