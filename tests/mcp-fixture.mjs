import assert from 'node:assert/strict'
const disabled = process.env.VIBE_TEST_NO_DICTIONARY === '1'
export const input = { alias: 'bom_dict', params: [{ key: 'field', value: 'required_qty' }] }
export const command = {
  revision: 0,
  alias: input.alias,
  purpose: '查询 BOM 字段的业务含义',
  stages: ['req', 'design', 'devDesign', 'dev', 'test'],
  entries: [{ field: 'required_qty', dictionary: 'BOM-QTY-026', meaning: 'BOM 工单需用数量，零用量指需用量为零。' }],
  confirmed: true,
}
export async function enableDictionary(api, root) {
  if (disabled) return assert.deepEqual((await api(root + '/mcp')).items, [])
  return api(root + '/mcp/bind', command)
}
export async function checkDictionary(context, act) {
  if (disabled) {
    assert.equal(context.mcp, undefined)
    await assert.rejects(act('mcp', input), /授权/)
    return
  }
  assert.equal(context.mcp.tools.length, 1)
  assert.equal(context.mcp.tools[0].alias, input.alias)
  await assert.rejects(act('mcp', { ...input, params: [{ key: 'field', value: 'issued_qty' }] }), /参数/)
  const reply = await act('mcp', input)
  assert.match(reply, /BOM-QTY-026/)
  assert.match(reply, /BOM 工单需用数量/)
}
export function checkToolSource(source) {
  if (disabled) assert.equal(source.tools?.length ?? 0, 0)
  else assert.equal(source.tools[0].alias, input.alias)
}
