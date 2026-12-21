// Internal CLI. The host supplies a frozen request on stdin, never in argv.
export async function requestVibe(origin, cookie, uid, path, body) {
  const response = await fetch(new URL('/vibe/api/' + path, origin), {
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
  const result = await response.json()
  if (!response.ok)
    throw Object.assign(new Error(result.error || 'Vibe 请求失败'), { status: response.status })
  return result
}

export async function submit({ origin, cookie, uid, sid, request }) {
  const path = 'systems/' + sid + '/'
  const call = (part, body) => requestVibe(origin, cookie, uid, path + part, body)
  let receipt
  try {
    receipt = await call(request.managed ? 'requirement-runs/'+request.managed.runId+'/submit' : 'records', request)
  } catch (error) {
    if (error.status < 500) throw error
    // Recheck the complete fingerprint and login on replay. The ordinary receipt only binds the operation id.
    if (request.stageProof) receipt = await call('records',request)
    else if (request.managed) receipt = await call('requirement-runs/'+request.managed.runId+'/submit',request)
    else receipt = (await call('receipts/' + request.requestId)).record
    if (!receipt) throw Error('暂未查到回执，请在原会话重试提交')
  }
  const { content } = await call('board/records/' + receipt.id)
  return { ...receipt, title: content.title }
}

if (import.meta.main) {
  let data = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) data += chunk
  try {
    console.log(JSON.stringify(await submit(JSON.parse(data))))
  } catch (error) {
    console.log(JSON.stringify({ error: error.message, status: error.status }))
  }
}
