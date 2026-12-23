import { parseDocument } from 'yaml'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const sha = value => createHash('sha256').update(value).digest('hex')
const states = new WeakMap()
const downloads = new Map()
const check = (ok, message) => { if (!ok) throw Error(message) }
const stages = new Set(['req', 'design', 'devDesign', 'dev', 'test'])
const sameVersion = (a, b) => a?.key === b.key && a.version === b.version && a.digest === b.digest
const validItem = item => /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(item?.key) &&
  Number.isSafeInteger(item.version) && item.version > 0 && /^[a-f0-9]{64}$/.test(item.digest) &&
  typeof item.description === 'string' && item.description.trim() && ['system', 'platform'].includes(item.source)
const active = s => states.get(s.task) === s && !s.task.cancelled && s.task.uid === s.uid &&
  s.task.sid === s.sid && s.task.origin === s.origin && s.task.cookie === s.cookie &&
  (!s.task.started || Date.now() - s.task.started < 12 * 3600_000)
const pathFor = (s, part) => 'systems/' + s.sid + '/' + part

// Only the legacy composition runner understood these two callbacks. Match its
// entire final paragraph, never examples, attachments or custom instructions.
const legacyFooter = '仅使用本阶段已授权的 Vibe 上下文和工具。缺关键输入时先澄清，区分已知、假设与未验证项。将本步具体结论和对应交付字段、事实来源回填 method_result，按进度继续。工具或权限不足导致无法完成时用 method_fail。遵守内置阶段的交付格式、执行及确认要求。'
function nativeContent(body) {
  const text = body.trimEnd()
  if (!text.endsWith('\n' + legacyFooter)) return body
  return text.slice(0, -legacyFooter.length) +
    '遵守业务授权和交付格式，区分已知、假设与未验证项。按需采用上述方法，可与其他技能组合。结论和依据写入当前答复或成果，遇到权限或工具限制时如实说明。正式提交以用户授权为准。'
}

function checkedFiles(files, digest) {
  check(files && typeof files === 'object' && !Array.isArray(files) &&
    Object.values(files).every(value => typeof value === 'string'), '企业 Skill 文件结构无效')
  const ordered = Object.fromEntries(Object.keys(files).sort().map(key => [key, files[key]]))
  check(sha(JSON.stringify(ordered)) === digest, '企业 Skill 摘要校验失败')
  const texts = Object.fromEntries(Object.entries(ordered).filter(([key]) => /\.(md|txt|yaml|yml|json|toml)$/i.test(key)))
  const front = texts['SKILL.md']?.match(/^\uFEFF?---\r?\n([\s\S]+?)\r?\n---\r?\n([\s\S]+)$/)
  check(front?.[2].trim() && Buffer.byteLength(JSON.stringify({ files: texts })) <= 65536, '企业 Skill 正文缺失或超过限额')
  const document = parseDocument(front[1])
  check(!document.errors.length && !document.warnings.length, '企业 Skill 元数据无效')
  const header = document.toJS({ maxAliasCount: 0 })
  check(header && typeof header.name === 'string', '企业 Skill 名称无效')
  return {
    files: ordered,
    content: nativeContent(front[2]) + Object.entries(texts).filter(([key]) => key !== 'SKILL.md')
      .map(([key, text]) => '\n\n## ' + key + '\n' + text).join(''),
    invocation: {
      modelInvocable: !Object.hasOwn(header, 'disable-model-invocation') || header['disable-model-invocation'] === false,
      userInvocable: !Object.hasOwn(header, 'user-invocable') || header['user-invocable'] === true,
    },
  }
}

async function directory(s) {
  const result = await s.call(s.task, pathFor(s, 'methods'))
  // Listing methods does not start a composition. Managed runs still enforce
  // the server's protocol when they bind, independently of this directory.
  check(typeof result?.executionEnabled === 'boolean' && Array.isArray(result.items),
    '企业 Skills 目录协议不可核验，请联系管理员')
  check(result.items.every(validItem) && new Set(result.items.map(item => item.key)).size === result.items.length,
    '企业 Skill 目录无效，请联系管理员')
  return result.items
}

async function load(s, item) {
  const target = join(s.cache, item.digest + '.json')
  try {
    return checkedFiles(JSON.parse(await readFile(target, 'utf8')), item.digest)
  } catch {
    await rm(target, { force: true }).catch(() => {})
  }
  const identity = join(s.cache, String(item.version) + '-' + item.key + '-' + item.digest)
  let job = downloads.get(identity)
  if (!job) {
    job = (async () => {
      const detail = await s.call(s.task, pathFor(s, 'methods/' + item.key))
      if (!sameVersion(detail, item)) throw Object.assign(Error('企业 Skill 版本已变化'), { status: 409 })
      const file = checkedFiles(detail.files, item.digest)
      await mkdir(s.cache, { recursive: true, mode: 0o700 })
      const temp = target + '.' + randomUUID() + '.tmp'
      try {
        await writeFile(temp, JSON.stringify(file.files), { mode: 0o600, flag: 'wx' })
        await rename(temp, target)
      } finally { await rm(temp, { force: true }).catch(() => {}) }
      return file
    })()
    downloads.set(identity, job)
    job.finally(() => { if (downloads.get(identity) === job) downloads.delete(identity) }).catch(() => {})
  }
  return job
}

function applyDirectory(s, items) {
  const changed = items.length !== s.items.length || items.some(item => !s.items.some(previous => sameVersion(previous, item)))
  s.items = items
  for (const [key, file] of s.entries) {
    if (!items.some(item => sameVersion(item, file.item))) s.entries.delete(key)
  }
  if (changed) s.invalidate?.()
  const currentDigests = new Set(items.map(item => item.digest))
  readdir(s.cache).then(files => Promise.all(files.filter(file =>
    /^[a-f0-9]{64}\.json$/.test(file) && !currentDigests.has(file.slice(0, 64)) && active(s) &&
    !s.items.some(item => item.digest === file.slice(0, 64))
  ).map(file => rm(join(s.cache, file), { force: true })))).catch(() => {})
}

function issue(s, key, message) { s.issues.set(key, message) }

function registerName(s, key) {
  if (s.names.has(key)) return s.names.get(key)
  const base = 'vibe-ent-' + key.replace(/-+/g, '-')
  if (base.length <= 64 && !s.occupied.has(base)) return base
  for (let i = 0; ; i++) {
    const name = base.slice(0, 51).replace(/-+$/, '') + '-' + sha(key + ':' + i).slice(0, 12)
    if (!s.occupied.has(name)) return name
  }
}

function definition(s, file) {
  return {
    name: file.name, description: file.item.description, provider: s.provider, source: 'enterprise',
    rank: 100, locator: file.item.key + ':' + file.item.digest, invocation: file.invocation,
    metadata: { key: file.item.key, version: file.item.version, source: file.item.source, digest: file.item.digest },
  }
}

async function synchronize(s) {
  const todo = s.items.filter(item => !s.entries.has(item.key))
  await Promise.all(todo.map(async item => {
    try {
      const body = await load(s, item)
      if (!active(s) || s.entries.has(item.key) || !s.items.some(current => sameVersion(current, item))) return
      const name = registerName(s, item.key)
      s.occupied.add(name)
      s.names.set(item.key, name)
      s.entries.set(item.key, { ...body, item, name })
      s.issues.delete(item.key)
      s.invalidate?.()
    } catch (error) {
      if (active(s)) {
        issue(s, item.key, '企业 Skill ' + item.key + ' 暂不可用，请联系管理员或稍后重试')
        if ([401, 403].includes(error.status)) {
          if (states.get(s.task) === s) disposeSkills(s.task)
          return
        }
        if (!error.status || [404, 409, 429].includes(error.status) || error.status >= 500) s.retry = true
      }
    }
  }))
}

async function recommendationsFromServer(s) {
  try {
    const result = await s.call(s.task, pathFor(s, 'compositions/' + s.stage))
    check(Array.isArray(result?.items), '企业 Skill 推荐目录无效')
    if (active(s)) { s.keys = new Set(result.items.map(item => item.key)); s.issues.delete('recommendations') }
  } catch (error) {
    if (active(s)) {
      if ([401, 403].includes(error.status)) { if (states.get(s.task) === s) disposeSkills(s.task); return }
      s.retry = true
      s.keys = new Set()
      issue(s, 'recommendations', '暂未取得阶段技能推荐，稍后重试')
    }
  }
}

function schedule(s) {
  if (!active(s) || !s.retry || s.timer || s.retries >= 3) return
  s.retry = false
  s.timer = setTimeout(async () => {
    s.timer = null
    if (!active(s)) return
    try {
      await s.task.enterpriseAuthorize?.()
      const items = await directory(s)
      if (!active(s)) return
      applyDirectory(s, items)
      await Promise.all([synchronize(s), recommendationsFromServer(s)])
    } catch (error) {
      if (error.status === 401 || error.status === 403 || !error.status) {
        if (states.get(s.task) === s) disposeSkills(s.task)
      } else s.retry = true
    }
    schedule(s)
  },1000 * 2 ** s.retries++)
  s.timer.unref?.()
}

export async function prepareSkills(t, stage, home, call) {
  disposeSkills(t)
  check(stages.has(stage) && Number.isSafeInteger(t.uid) && Number.isSafeInteger(t.sid) &&
    typeof t.origin === 'string' && t.cookie, '企业 Skill 会话绑定无效')
  check(!t.cancelled, '企业 Skill 会话已失效')
  const s = {
    task: t, stage, call, uid: t.uid, sid: t.sid, origin: t.origin, cookie: t.cookie,
    cache: join(home, 'enterprise-skills', sha(t.origin), sha(String(t.uid)), String(t.sid)),
    items: [], entries: new Map(), occupied: new Set(), names: new Map(), issues: new Map(), keys: new Set(),
    retries: 0, provider: 'vibe-enterprise-' + randomUUID(),
  }
  states.set(t, s)
  try {
    const items = await directory(s)
    check(active(s), '企业 Skill 会话已失效')
    applyDirectory(s, items)
    // A cold list can have many remote requests. Cached entries publish first,
    // and in-flight downloads continue under the same lifetime.
    const work = Promise.all([synchronize(s), recommendationsFromServer(s)])
    let timeout
    await Promise.race([work, new Promise(resolve => { timeout = setTimeout(resolve, 1500) })])
    clearTimeout(timeout)
    check(active(s), '企业 Skill 会话授权已失效')
    work.then(() => schedule(s)).catch(() => {})
  } catch (err) {
    if (states.get(t) === s) disposeSkills(t)
    throw err
  }
}

async function validateLoad(s, candidate, options) {
  check(active(s) && options?.scope === s.agent && s.agent?.session?.id === s.sessionId, '企业 Skill 会话已失效')
  try {
    await s.task.enterpriseAuthorize?.()
    const items = await directory(s)
    check(active(s), '企业 Skill 会话已失效')
    applyDirectory(s, items)
    if (s.items.some(item => !s.entries.has(item.key))) {
      synchronize(s).then(() => schedule(s)).catch(() => {})
    }
  } catch (error) {
    if (states.get(s.task) === s) disposeSkills(s.task)
    throw error
  }
  const file = [...s.entries.values()].find(entry => definition(s, entry).locator === candidate.locator && entry.name === candidate.name)
  check(file && candidate.provider === s.provider, '企业 Skill 版本或授权已变化，请重新获取')
  let body
  try {
    body = checkedFiles(JSON.parse(await readFile(join(s.cache, file.item.digest + '.json'), 'utf8')), file.item.digest)
  } catch (error) {
    s.entries.delete(file.item.key)
    s.invalidate?.()
    synchronize(s).then(() => schedule(s)).catch(() => {})
    throw Error('企业 Skill 缓存校验失败，正在重新同步')
  }
  check(active(s) && s.entries.get(file.item.key) === file, '企业 Skill 会话已失效')
  return { ...definition(s, file), content: body.content }
}

export function attachSkills(t, agent) {
  const s = states.get(t)
  if (!s || !active(s)) return
  if (s.agent === agent) return s.attached
  if (!s.items.length) return
  check(t.sessionId === agent?.session?.id && agent?.ctx?.inject, '企业 Skill 会话不匹配')
  // A restored session can have a new Agent object. Revoke the former exact
  // scope before installing the replacement without discarding verified data.
  if (s.agent) {
    s.dispose?.()
    s.binding?.dispose?.()
    s.dispose = null
    s.invalidate = null
  }
  s.agent = agent
  s.sessionId = agent.session.id
  // Query the inherited catalog before installing a provider. If a personal
  // skill already has a namespaced name, use a stable suffixed alternative.
  let ready
  let catalogResolved = false
  s.binding = agent.ctx.inject(['skills'], scoped => {
    const catalog = scoped.skills.list?.({ cwd: agent.session.header?.cwd, scope: agent }) ?? []
    ready = Promise.resolve(catalog).then(entries => {
      if (!active(s) || s.agent !== agent) return
      for (const entry of entries) s.occupied.add(entry.name)
      for (const file of s.entries.values()) {
        if (entries.some(entry => entry.name === file.name)) {
          s.names.delete(file.item.key)
          file.name = registerName(s, file.item.key)
          s.names.set(file.item.key, file.name)
          s.occupied.add(file.name)
        }
      }
      catalogResolved = true
      s.invalidate?.()
    })
    const dispose = scoped.skills.registerProvider(control => {
      s.invalidate = control?.invalidate
      return {
        name: s.provider,
        list: async options => {
          return catalogResolved && active(s) && s.agent === agent && options?.scope === agent ? [...s.entries.values()].map(file => definition(s, file)) : []
        },
        get: async (candidate, options) => {
          await ready
          check(s.agent === agent, '企业 Skill 会话已失效')
          return validateLoad(s, candidate, options)
        },
      }
    })
    if (active(s) && s.agent === agent) s.dispose = dispose
    else dispose()
  })
  s.attached = Promise.resolve(s.binding).then(() => ready)
  s.attached.catch(() => { if (states.get(t) === s && s.agent === agent) disposeSkills(t) })
  return s.attached
}

export function disposeSkills(t) {
  const s = states.get(t)
  if (!s) return
  states.delete(t)
  clearTimeout(s.timer)
  s.entries.clear()
  s.dispose?.()
  s.binding?.dispose?.()
}

export function recommendations(t) {
  const s = states.get(t)
  if (!s || !active(s)) return {}
  const names = [...s.keys].map(key => s.entries.get(key)).filter(file => file?.invocation.modelInvocable).map(file => file.name)
  const pending = s.items.some(item => !s.entries.has(item.key) && !s.issues.has(item.key))
  const notes = [...s.issues.values(), ...(pending ? ['部分企业 Skill 正在同步'] : [])]
  return {
    ...(names.length && { recommendedSkills: names }),
    ...(notes.length && { enterpriseSkillsNotice: notes }),
  }
}
