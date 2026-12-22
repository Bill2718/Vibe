// Internal CLI. The host supplies a frozen request on stdin, never in argv.
export async function requestVibe(origin, cookie, uid, path, body) {
  const step = path === 'me' ? '身份与权限校验' : path.includes('/receipts/') ? '查询提交回执' : path.includes('/board/') ? '读取业务记录' : path.endsWith('/prepare') ? '准备预览' : path.endsWith('/check') ? '运行校验' : body ? '业务请求' : '读取业务资料'
  let response, result
  try {
    response = await fetch(new URL('/vibe/api/' + path, origin), {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: {
        cookie,
        origin,
        'x-vibe-user': String(uid),
        'x-vibe': '1',
        'content-type': 'application/json',
      },
      body: body && JSON.stringify(body),
    })
    result = await response.json()
  } catch (error) {
    const code = error.cause?.code || error.name
    const reason = /^[A-Z0-9_]+$/.test(code) || code === 'TimeoutError' ? code : '网络或响应异常'
    throw Object.assign(Error(`${step}失败（${reason}）`), {step, code: 'network', status: response?.status >= 400 ? response.status : undefined})
  }
  if (!response.ok)
    throw Object.assign(new Error(result.error || 'Vibe 请求失败'), { status: response.status })
  return result
}

export async function submit({ origin, cookie, uid, sid, request, recovering = false }) {
  const path = 'systems/' + sid + '/'
  const call = (part, body) => requestVibe(origin, cookie, uid, path + part, body)
  let receipt
  const managed = !!(request.stageProof || request.managed)
  const write = () => call(request.managed ? 'requirement-runs/'+request.managed.runId+'/submit' : 'records', request)
  const lookup = async () => (await call('receipts/' + request.requestId)).record
  try {
    if (recovering) {
      const saved = await lookup()
      receipt = saved && !managed ? saved : await write()
    } else receipt = await write()
  } catch (error) {
    if (!recovering && error.status >= 400 && error.status < 500) throw Object.assign(error,{submissionState:'rejected'})
    try {
      // Recheck the complete fingerprint and login on replay. The ordinary receipt only binds the operation id.
      if (!recovering) {
        const saved = await lookup()
        if (saved) receipt = managed ? await write() : saved
      }
    } catch {}
  }
  if (!Number.isSafeInteger(receipt?.id) || !Number.isSafeInteger(receipt?.version)) {
    throw Object.assign(Error('提交结果未知，请在原会话核对原请求，勿新建提交'), {submissionState:'unknown'})
  }
  // Development receipts do not need a title. The record ID and version are authoritative.
  if (request.kind === 'devDesign') return receipt
  if (request.kind === 'dev') {
    if (receipt.repositoryCount !== undefined && receipt.commitCount !== undefined) return receipt
    try {
      const {content} = await call('board/records/'+receipt.id)
      if (Array.isArray(content.repositories)) return {
        ...receipt, repositoryCount:content.repositories.length,
        commitCount:content.repositories.reduce((total,repo)=>total+repo.commits.length,0)
      }
    } catch { /* A confirmed receipt is authoritative even if its detail read fails. */ }
    return receipt
  }
  try {
    const { content } = await call('board/records/' + receipt.id)
    return { ...receipt, title: content.title }
  } catch {
    return { ...receipt, title: request.content.title, detailPending: true }
  }
}

if (import.meta.main) {
  let data = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) data += chunk
  try {
    console.log(JSON.stringify(await submit(JSON.parse(data))))
  } catch (error) {
    console.log(JSON.stringify({ error: error.message, status: error.status, submissionState: error.submissionState, step: error.step }))
  }
}
