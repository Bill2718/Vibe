import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Keep only the business selector and editable state. Never serialize a task,
// its login, agent, skill bodies, source documents or checkout paths.
const pick = (t, names) => Object.fromEntries(names.split(' ').map(k => [k, t[k]]))
const selector = 'sessionId origin uid sid num record parent testing retest design development coding direct managedEntry withoutGit useRepositories knowledgeRevision'
const fields = 'form draft editRevision editFailed unsaved proposal proposalDocument proposalTrace proposedAt review report plan invalidReport invalidTestingDraft changeSummary'
export const digest = text => createHash('sha256').update(text).digest('hex')

export function basis(t) {
  const repos = t.system.repos ?? [t.system.repo].filter(Boolean)
  return {
    base: t.base, devBase: t.coding ? t.devBase : null,
    knowledge: t.system.knowledgeRevision ?? null,
    protocol: t.testing || t.design || t.development ? null : t.system.requirementSkillProtocol ?? null,
    scope: t.design || (t.development && !t.coding) ? t.scope?.scope ?? null : null,
    repositories: !t.withoutGit && (t.design || t.development || t.testing)
      ? repos.map(r => digest(JSON.stringify([r.bindingId,r.source,r.branch]))).sort() : [],
  }
}

function snapshot(t) {
  const request = t.testing ? t.reportRequest : t.draft
  const receipt = t.stageSaved || (!t.draft && !t.unsaved && t.saved)
  const state = t.pending ? {pending:request} : receipt ? {receipt} : {
    draft: {
      ...pick(t, fields),
      latest: t.testingDraft === t.report ? 'report' : 'plan',
      incomplete: !!t.multipart,
    },
  }
  return {
    version:1, binding:pick(t,selector), basis:basis(t), ...state,
    openingHash:t.openingHash ?? digest(t.opening.trim().replaceAll('\r\n','\n')),
    stageRun:t.stageRun && pick(t.stageRun,'runId sessionId stage sid uid version sha256'), skillRun:t.skillRun,
    skill: t.baseSkill?.version, split:t.split,
  }
}

export function sessionStore(home) {
  const dir = join(home,'sessions')
  const keyPath = join(dir,'.key')
  // Profile-level protection, not a boundary against the same OS user.
  function key(create) {
    if (create && !existsSync(keyPath)) {
      try { writeFileSync(keyPath, randomBytes(32), {flag:'wx',mode:0o600,flush:true}) }
      catch (e) { if (e.code !== 'EEXIST') throw e }
    }
    return readFileSync(keyPath)
  }
  const path = id => join(dir,id+'.json')
  const valid = id => typeof id === 'string' && /^session-[a-f0-9-]{36}$/.test(id)
  const has = id => valid(id) && existsSync(path(id))
  function read(id) {
    if (!has(id)) return
    try {
      const {iv,tag,data} = JSON.parse(readFileSync(path(id),'utf8'))
      const cipher = createDecipheriv('aes-256-gcm',key(false),Buffer.from(iv,'base64'),{authTagLength:16})
      cipher.setAAD(Buffer.from(id))
      cipher.setAuthTag(Buffer.from(tag,'base64'))
      const saved = JSON.parse(Buffer.concat([cipher.update(data,'base64'), cipher.final()]))
      if (saved.version === 1 && saved.binding.sessionId === id) return saved
    } catch {}
    throw Error('本地 Vibe 会话文件损坏、密钥丢失或版本不兼容，已停止恢复并保留原文件')
  }
  function save(t) {
    const id = t.sessionId
    if (!valid(id) || t.trial || t.cancelled) throw Error('会话已结束，未保存本次操作')
    const tmp = path(id)+'.'+randomUUID()+'.tmp'
    try {
      mkdirSync(dir,{recursive:true,mode:0o700})
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm',key(true),iv)
      cipher.setAAD(Buffer.from(id))
      const data = Buffer.concat([cipher.update(JSON.stringify(snapshot(t))),cipher.final()])
      const file = {iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),data:data.toString('base64')}
      writeFileSync(tmp,JSON.stringify(file),{mode:0o600,flag:'wx',flush:true})
      renameSync(tmp,path(id))
    } catch {
      rmSync(tmp,{force:true})
      throw Error('Vibe 本地会话保存失败，请检查磁盘和目录权限。涉及提交时请先核对回执')
    }
  }
  return {has,read,save,remove(id){ if (valid(id)) rmSync(path(id),{force:true}) }}
}
