import assert from 'node:assert/strict'
import { searchGraph, validateGraph } from '../server/graph-search.ts'

const node = (id, type, name, summary = '', rules = []) => ({ id, type, name, summary, tags: [], rules })
const edge = (source, target, type, order = 0, description = '') => ({
  source,
  target,
  type,
  order,
  description,
})
const raw = {
  nodes: [
    node('purchase', 'domain', '采购管理'),
    node('budget', 'domain', '预算管理'),
    node('submit', 'flow', '采购申请提交', '申请从草稿进入待审批', ['申请人只能提交本人的草稿。']),
    node('notify', 'step', '通知审批人', '生成审批待办'),
    node('check', 'step', '检查申请', '', ['余额不足时不能提交。']),
  ],
  edges: [
    edge('purchase', 'submit', 'contains_flow'),
    edge('submit', 'notify', 'flow_step', 2),
    edge('submit', 'check', 'flow_step', 1),
    edge('purchase', 'budget', 'cross_domain', 0, '提交后占用预算'),
  ],
}
const graph = validateGraph(JSON.parse(JSON.stringify(raw)))
assert.equal(searchGraph(graph, 'search', '采购申请提交').hits[0].id, 'submit')
assert.equal(searchGraph(graph, 'search', '请购单', { 采购申请: ['请购单'] }).hits[0].id, 'submit')
assert.deepEqual(searchGraph(graph, 'search', '星际导航').hits, [])
assert.match(searchGraph(graph, 'search', '星际导航').warnings[0], /未命中/)
assert.deepEqual(
  searchGraph(graph, 'workflow', 'submit').hits.map(({ id }) => id),
  ['submit', 'check', 'notify'],
)
assert.deepEqual(
  searchGraph(graph, 'workflow', 'notify').hits.map(({ id }) => id),
  ['submit', 'check', 'notify'],
)
assert.deepEqual(
  searchGraph(graph, 'rules', 'submit').hits.map(({ id }) => id),
  ['submit', 'check'],
)
assert.deepEqual(
  searchGraph(graph, 'related', 'submit').hits.find(({ id }) => id === 'budget'),
  {
    id: 'budget',
    type: 'domain',
    name: '预算管理',
    summary: '',
    relationship: 'cross_domain',
    description: '提交后占用预算',
    direction: 'outgoing',
    sourceId: 'purchase',
    targetId: 'budget',
  },
)
assert.equal(searchGraph(graph, 'related', 'budget').hits[0].direction, 'incoming')
assert.deepEqual(searchGraph(graph, 'workflow', '../../src/main.ts').hits, [])

for (const mutate of [
  (draft) => {
    draft.nodes[2].filePath = 'src/main.ts'
  },
  (draft) => {
    draft.nodes[2].summary = '位于 src/main.ts'
  },
  (draft) => {
    draft.nodes[2].summary = 'ｈｔｔｐｓ：／／secret.invalid'
  },
  (draft) => {
    draft.nodes[2].rules = ['POST /api/v1/orders']
  },
  (draft) => {
    draft.edges[3].description = 'password=example-value'
  },
  (draft) => {
    draft.nodes.push({ ...draft.nodes[0] })
  },
  (draft) => {
    draft.edges[0].target = 'missing'
  },
  (draft) => {
    draft.edges[0].source = 'notify'
  },
  (draft) => {
    draft.edges.push({ ...draft.edges[0] })
  },
  (draft) => {
    draft.edges.push(edge('budget', 'submit', 'contains_flow'))
  },
  (draft) => {
    draft.edges.splice(0, 1)
  },
]) {
  const draft = JSON.parse(JSON.stringify(raw))
  mutate(draft)
  assert.throws(() => validateGraph(draft))
}
console.log('Graph snapshot validation and retrieval passed')
