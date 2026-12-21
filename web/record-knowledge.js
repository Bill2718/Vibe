import { esc } from './ui.js'

function upstream(prior, label = '需求') {
  if (!prior) return ''
  return (
    '<div class="kb-prior"><b>依据' +
    label +
    '的知识参考</b>' +
    (prior.references.length
      ? prior.references
          .map(
            (r) =>
              '<p>' +
              label +
              ' ' +
              esc(r.ref) +
              ' · ' +
              esc(r.target) +
              ' · ' +
              esc(r.state) +
              (r.current ? ' → 本轮 ' + esc(r.current) : '') +
              '<br>' +
              esc(r.note) +
              '</p>',
          )
          .join('')
      : '<p>' +
        (prior.status === 'empty' ? '当时未命中' : '当时未核验') +
        ' · ' +
        esc(prior.reason) +
        '</p>') +
    '</div>'
  )
}
function historyOf(review, kind) {
  if (kind === 'dev' || kind === 'test')
    return (
      upstream(review.requirementPrior) +
      upstream(review.prior, '方案') +
      upstream(review.developmentPrior, '开发设计') +
      upstream(review.codingPrior, '编码与自测')
    )
  return kind === 'devDesign'
    ? upstream(review.requirementPrior) + upstream(review.prior, '方案')
    : upstream(review.prior)
}
export function knowledgeSummary(review, kind) {
  if (!review) return ''
  if (Array.isArray(review.citations)) {
    return '<section class="req-knowledge"><strong>知识参考 · ' + esc(review.name || '配置') + ' R' + esc(review.revision) + '</strong>' +
      review.citations.map(c => '<p><b>' + esc(c.title) + '</b>' +
        (c.document ? ' · 文档 ' + esc(c.document) : '') +
        (c.location ? '<br>位置　' + esc(c.location) : '') +
        (c.usage ? '<br>采用内容　' + esc(c.usage) : '') + '</p>').join('') +
      '</section>'
  }
  const status = { found: '已核对', empty: '未命中', failed: '检索失败 · 人工例外' }[review.status]
  return (
    '<section class="req-knowledge"><strong>知识参考 · ' +
    status + (review.policyRevision == null ? '' : ' · 配置 R' + review.policyRevision) +
    '</strong>' +
    historyOf(review, kind) +
    (review.references || review.decisions || [])
      .map(
        (d) =>
          '<p>' +
          esc(d.ref) +
          '　' +
          esc(d.target || '待核对') +
          (d.cases ? ' · ' + esc(d.cases.join('、')) : '') +
          '　' +
          esc(d.note) +
          (review.references
            ? '　<span class="muted">历史引用，请在 DSH 查询原文</span>' +
              (d.document ? '<br>文档 ID　' + esc(d.document) : '') +
              (d.chunk ? ' · 片段 ID　' + esc(d.chunk) : '') + '</p>'
            : '</p>'),
      )
      .join('') +
    (review.reason ? '<p>' + esc(review.reason) + '</p>' : '') +
    '</section>'
  )
}
