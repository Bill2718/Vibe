import { createHash } from 'node:crypto'

const header = '【Vibe 提交清单 v1】'
const digest = text => createHash('sha256').update(text).digest('hex')
const check = (ok, message) => { if (!ok) throw Error(message) }
const valid = s => typeof s === 'string' && !!s.trim() && !s.includes('\0')

// Persist only reporting metadata. URLs and checkout paths are never taken from a saved list.
function normalize(repositories, bindings) {
  const seen = new Set()
  return repositories.map(repo => {
    check(valid(repo.name) && Array.isArray(repo.commits) && repo.commits.length, '请提供仓库名称和提交清单')
    const name = repo.name.trim()
    check(!name.includes('://') && !name.includes('@'), '仓库名称请使用显示名，不要填写远程地址')
    const matches = bindings.filter(r => repo.bindingId ? r.bindingId === repo.bindingId :
      repo.url ? r.source === repo.url : name === r.name)
    check(matches.length <= 1, '仓库名称有歧义，请提供 bindingId')
    const bindingId = matches[0]?.bindingId ?? repo.bindingId
    check(bindingId === undefined || valid(bindingId), '仓库标识无效')
    const key = bindingId ? 'id:'+bindingId : 'name:'+name
    check(!seen.has(key), '仓库重复，请按仓库合并提交清单')
    seen.add(key)
    const hashes = new Set()
    const commits = repo.commits.map(c => {
      check(valid(c.sha) && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(c.sha.trim()), '请提供每笔提交的完整 SHA')
      const sha = c.sha.trim().toLowerCase()
      check(!hashes.has(sha), '同一仓库提交 SHA 重复，请核对清单')
      hashes.add(sha)
      const entry = {sha}
      for (const field of ['branch','message','author','time']) {
        if (c[field] === undefined) continue
        check(typeof c[field] === 'string', '提交信息格式无效')
        entry[field] = c[field]
      }
      if (c.files !== undefined) {
        check(Array.isArray(c.files) && c.files.every(valid), '提交文件清单无效')
        entry.files = c.files
      }
      return entry
    })
    return {name, ...(bindingId && {bindingId}), commits}
  })
}

export function registrationFields(system, repositories, changes, managed, baseline) {
  const bindings = system.repos ?? [system.repo].filter(Boolean)
  const list = normalize(repositories, bindings)
  // A design snapshot is comparison metadata, not an extra delivered change.
  // Keep single-commit backfills and unrelated repositories independent.
  for (const repo of list) {
    if (!repo.bindingId || repo.commits.length < 2 || !baseline) continue
    const base = baseline.commits?.find(b => b.bindingId === repo.bindingId)?.sha ??
      (!baseline.commits && bindings.length === 1 && repo.bindingId === bindings[0].bindingId ? baseline.sha : undefined)
    check(!base || !repo.commits.some(c => c.sha === base.toLowerCase()),
      '本仓库清单混入了开发设计基线 ' + base + '。请核对基线之后的实际交付提交，基线已单独保存，无需重新执行 Git 操作。')
  }
  const count = list.reduce((n,r)=>n+r.commits.length,0)
  const anchor = list.find(r => r.bindingId && bindings.some((b,i) =>
    (!managed || i === 0) && r.bindingId === b.bindingId))
  check(!changes.includes(header), '变更说明已含提交清单标记，请只填写正文')
  // Without an eligible binding only a server with native list support can accept the request.
  if (!anchor && bindings.length && (managed || count > 1))
    throw Error(managed ? '未登记。受管清单须包含首个绑定仓库的真实提交' : '未登记。清单须包含已绑定仓库的真实提交')
  if (!anchor) return {changes}
  const [{sha,message}] = anchor.commits
  if (count > 1) {
    const body = JSON.stringify(list,null,2)
    check(!body.includes(header), '提交信息包含保留的清单标记，请核对')
    changes = changes.trim()+'\n\n'+header+'\n'+body+'\n【清单校验 '+digest(body)+'】'
  }
  check(changes.trim().length <= 40000, '未登记。变更说明和提交清单合计超过 40000 字符，请精简说明或可选字段，保留全部提交')
  return {changes,bindingId:anchor.bindingId,sha,...(message && {message:message.slice(0,500)})}
}

export function readList(content) {
  const changes = content?.changes
  if (typeof changes !== 'string' || !changes.includes(header)) return
  try {
    const [,block,...extra] = changes.replaceAll('\r\n','\n').split(header+'\n')
    const end = block.lastIndexOf('\n【清单校验 ')
    const body = block.slice(0,end)
    check(!extra.length && block.slice(end) === '\n【清单校验 '+digest(body)+'】')
    const list = normalize(JSON.parse(body),[])
    check(content.git?.repoId && list.some(r=>r.bindingId === content.git.repoId && r.commits.some(c=>c.sha === content.git.sha)))
    return list
  } catch {
    throw Error('提交清单不完整或与登记提交不符，请核对原开发记录，不能仅按单笔提交测试')
  }
}
