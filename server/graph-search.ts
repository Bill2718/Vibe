import { z } from 'zod'

const graphId = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/)
const technicalContent =
  /(?:https?:\/\/|file:\/\/|(?:^|\s)(?:\.{1,2}\/|\/(?:[\w.-]+\/)+|[a-z]:\\)|(?:[\w.-]+\/)*[\w.-]+\.(?:tsx?|jsx?|py|java|sql|go|rs|env|php|rb|cpp|cs|yaml|toml)\b|\b(?:GET|POST|PUT|PATCH|DELETE)\s+\/|-----BEGIN [A-Z ]*(?:KEY|CERTIFICATE)-----|\b(?:gh[pousr]_|github_pat_|sk-|AKIA)[A-Za-z0-9_-]{16,}|\b(?:password|secret|token|api[_-]?key)\s*[:=]\s*\S|\bSELECT\s+.+\s+FROM\b|```|<\/?(?:script|iframe|img)\b)/iu
const safeText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine(
      (value) =>
        !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value) &&
        !/\b[a-z]+[A-Z][a-zA-Z0-9]*\b|\b[a-z]+_[a-z_]+\b|\b(?:function|const|let|class|def|return)\s+[a-zA-Z_$]|=>|[{}]/.test(
          value.normalize('NFKC'),
        ) &&
        !technicalContent.test(value.normalize('NFKC')),
      '业务字段含受限内容',
    )
const nodeSchema = z.strictObject({
  id: graphId,
  type: z.enum(['domain', 'flow', 'step']),
  name: safeText(160).refine(Boolean),
  summary: safeText(1600),
  tags: z.array(safeText(100).refine(Boolean)).max(24),
  rules: z.array(safeText(800).refine(Boolean)).max(32),
})
const edgeSchema = z.strictObject({
  source: graphId,
  target: graphId,
  type: z.enum(['contains_flow', 'flow_step', 'cross_domain']),
  order: z.number().finite().min(0).max(100000),
  description: safeText(800),
})
const graphSchema = z.strictObject({
  nodes: z.array(nodeSchema).min(1).max(12000),
  edges: z.array(edgeSchema).max(36000),
})

export type Graph = z.infer<typeof graphSchema>
type GraphNode = Graph['nodes'][number]
type GraphEdge = Graph['edges'][number]
type QueryAction = 'search' | 'workflow' | 'rules' | 'related'
type Hit = { id: string; [key: string]: unknown }
type Result = { hits: Hit[]; warnings: string[] }

const normalize = (value: string) => value.normalize('NFKC').toLowerCase().trim()

export function validateGraph(input: unknown): Graph {
  const validated = graphSchema.safeParse(input)
  if (!validated.success) throw new Error('业务图谱的结构或字段不符合发布要求')
  const graph = validated.data
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]))
  if (nodes.size !== graph.nodes.length) throw new Error('业务图谱存在重复节点编号')
  const keys = new Set<string>()
  const parents = new Set<string>()
  for (const edge of graph.edges) {
    const source = nodes.get(edge.source)
    const target = nodes.get(edge.target)
    if (!source || !target || source.id === target.id) throw new Error('业务图谱包含无效关系')
    const pair = [source.type, target.type].join(':')
    const allowed = { contains_flow: 'domain:flow', flow_step: 'flow:step', cross_domain: 'domain:domain' }
    if (pair !== allowed[edge.type]) throw new Error('节点类型与业务关系不匹配')
    const key = [edge.source, edge.target, edge.type].join(':')
    if (keys.has(key)) throw new Error('业务图谱存在重复关系')
    keys.add(key)
    if (edge.type !== 'cross_domain') {
      if (parents.has(edge.target)) throw new Error('业务节点存在多个上级')
      parents.add(edge.target)
    }
  }
  if (
    !graph.nodes.some((node) => node.type === 'flow') ||
    graph.nodes.some((node) => node.type !== 'domain' && !parents.has(node.id))
  )
    throw new Error('业务图谱缺少流程或存在无上级的流程和步骤')
  return graph
}

function tokenize(text: string): string[] {
  const tokens = new Set<string>()
  for (const match of normalize(text).matchAll(/\p{Script=Han}+|[a-z0-9]+/gu)) {
    const word = match[0]
    if (!/^\p{Script=Han}/u.test(word)) {
      tokens.add(word)
      continue
    }
    const chars = [...word]
    if (chars.length === 1) tokens.add(word)
    for (let index = 1; index < chars.length; index++) tokens.add(chars[index - 1] + chars[index])
  }
  return [...tokens]
}

function makeIndex(graph: Graph) {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]))
  const adjacency = new Map<string, GraphEdge[]>()
  const documents = new Map<string, string>()
  const postings = new Map<string, Array<{ id: string; weight: number }>>()
  for (const edge of graph.edges) {
    for (const id of [edge.source, edge.target]) {
      if (!adjacency.has(id)) adjacency.set(id, [])
      adjacency.get(id)!.push(edge)
    }
  }
  for (const node of graph.nodes) {
    documents.set(node.id, normalize([node.name, ...node.tags, node.summary, ...node.rules].join(' ')))
    const weights = new Map<string, number>()
    for (const [field, weight] of [
      [node.name, 4],
      [node.tags.join(' '), 2],
      [node.summary, 1],
      [node.rules.join(' '), 1],
    ] as const) {
      for (const term of tokenize(field)) weights.set(term, (weights.get(term) ?? 0) + weight)
    }
    for (const [term, weight] of weights) {
      if (!postings.has(term)) postings.set(term, [])
      postings.get(term)!.push({ id: node.id, weight })
    }
  }
  return { nodes, adjacency, documents, postings }
}

// Each immutable snapshot has one lazily built index. Evicted snapshots and indexes can be collected.
const indexes = new WeakMap<Graph, ReturnType<typeof makeIndex>>()
const HIT_LIMIT = 15
const EXPAND_LIMIT = 32
const NOT_FOUND = '当前知识未命中，不能据此判断功能或规则不存在。'
const TRUNCATED = '部分结果因检索上限未展开。请使用更具体的业务问题继续查询。'
const INFERRED = '业务知识来自代码分析。线上运行情况和未覆盖例外仍需核实。'

function limited(result: Result): Result {
  let remaining = 7500
  const hits: Hit[] = []
  for (const hit of result.hits) {
    const size = JSON.stringify(hit).length
    if (size > remaining) break
    hits.push(hit)
    remaining -= size
  }
  const warnings =
    hits.length === result.hits.length ? result.warnings : [...new Set([...result.warnings, TRUNCATED])]
  return { hits, warnings }
}

function queryTerms(query: string, aliases: Record<string, string[]>) {
  const text = normalize(query.slice(0, 500))
  const expansions = new Set<string>()
  for (const [name, values] of Object.entries(aliases).slice(0, 500)) {
    const group = [name, ...values.slice(0, 24)].map(normalize).filter(Boolean)
    if (group.some((term) => text.includes(term))) {
      for (const term of group) expansions.add(term)
    }
  }
  const phrases = [text, ...[...expansions].slice(0, 32)].filter(Boolean)
  return { phrases, terms: [...new Set(phrases.flatMap(tokenize))].slice(0, 180) }
}

function search(
  index: ReturnType<typeof makeIndex>,
  query: string,
  aliases: Record<string, string[]>,
): Result {
  const scores = new Map<string, number>()
  const { phrases, terms } = queryTerms(query, aliases)
  for (const term of terms) {
    const matches = index.postings.get(term) ?? []
    const rarity = Math.log(1 + (index.nodes.size - matches.length + 0.5) / (matches.length + 0.5))
    for (const { id, weight } of matches) scores.set(id, (scores.get(id) ?? 0) + weight * rarity)
  }
  for (const [id, document] of index.documents) {
    for (const phrase of phrases) {
      if (!document.includes(phrase)) continue
      const boost = normalize(index.nodes.get(id)!.name).includes(phrase) ? 14 : 6
      scores.set(id, (scores.get(id) ?? 0) + boost)
    }
  }
  const ranked = [...scores].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
  return {
    hits: ranked.slice(0, HIT_LIMIT).map(([id]) => {
      const { type, name, summary, tags } = index.nodes.get(id)!
      return { id, type, name, summary, tags, match: '关键词或业务别名' }
    }),
    warnings: ranked.length ? [INFERRED, ...(ranked.length > HIT_LIMIT ? [TRUNCATED] : [])] : [NOT_FOUND],
  }
}

function queryGraph(
  graph: Graph,
  action: QueryAction,
  query: string,
  aliases: Record<string, string[]> = {},
): Result {
  let index = indexes.get(graph)
  if (!index) {
    index = makeIndex(graph)
    indexes.set(graph, index)
  }
  if (action === 'search') return search(index, query, aliases)
  const node = index.nodes.get(query)
  if (!node) return { hits: [], warnings: [NOT_FOUND] }
  const incident = index.adjacency.get(node.id) ?? []
  if (action === 'workflow') {
    const parent = incident.find((edge) => edge.type === 'flow_step' && edge.target === node.id)
    const flow = parent ? index.nodes.get(parent.source)! : node
    if (flow.type !== 'flow') return { hits: [], warnings: ['请选择具体的业务流程。'] }
    const steps = (index.adjacency.get(flow.id) ?? [])
      .filter((edge) => edge.type === 'flow_step' && edge.source === flow.id)
      .sort((left, right) => left.order - right.order)
    return {
      hits: [
        { id: flow.id, type: flow.type, name: flow.name, summary: flow.summary },
        ...steps.slice(0, EXPAND_LIMIT).map((edge) => {
          const { id, type, name, summary } = index.nodes.get(edge.target)!
          return { id, type, name, summary, order: edge.order }
        }),
      ],
      warnings: [
        INFERRED,
        ...(steps.length > EXPAND_LIMIT ? [TRUNCATED] : []),
        ...(!steps.length ? ['当前图谱未提供该流程的步骤。'] : []),
      ],
    }
  }
  if (action === 'rules') {
    const result = [
      node,
      ...incident
        .filter((edge) => edge.type !== 'cross_domain')
        .map((edge) => index!.nodes.get(edge.source === node.id ? edge.target : edge.source)!),
    ].filter(({ rules }) => rules.length)
    return {
      hits: result
        .slice(0, EXPAND_LIMIT)
        .flatMap(({ id, type, name, rules }) => rules.map((rule) => ({ id, type, name, rules: [rule] }))),
      warnings: result.length
        ? [INFERRED, ...(result.length > EXPAND_LIMIT ? [TRUNCATED] : [])]
        : [NOT_FOUND],
    }
  }
  const flowId =
    node.type === 'step'
      ? incident.find((edge) => edge.type === 'flow_step' && edge.target === node.id)?.source
      : node.id
  const domainId =
    node.type === 'domain'
      ? node.id
      : (index.adjacency.get(flowId ?? '') ?? []).find(
          (edge) => edge.type === 'contains_flow' && edge.target === flowId,
        )?.source
  const crossDomain = (domainId && domainId !== node.id ? (index.adjacency.get(domainId) ?? []) : []).filter(
    (edge) => edge.type === 'cross_domain',
  )
  const edges = [...crossDomain, ...incident]
  return {
    hits: edges.slice(0, EXPAND_LIMIT).map((edge) => {
      const from = edge.source === node.id || edge.source === domainId
      const related = index!.nodes.get(from ? edge.target : edge.source)!
      return {
        id: related.id,
        type: related.type,
        name: related.name,
        summary: related.summary,
        relationship: edge.type,
        description: edge.description,
        direction: from ? 'outgoing' : 'incoming',
        sourceId: edge.source,
        targetId: edge.target,
      }
    }),
    warnings: edges.length ? [INFERRED, ...(edges.length > EXPAND_LIMIT ? [TRUNCATED] : [])] : [NOT_FOUND],
  }
}

export function searchGraph(
  graph: Graph,
  action: QueryAction,
  query: string,
  aliases: Record<string, string[]> = {},
): Result {
  return limited(queryGraph(graph, action, query, aliases))
}
