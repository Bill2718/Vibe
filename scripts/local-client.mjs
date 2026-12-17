import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
export const home = process.env.VIBE_HOME
export const origin = 'http://127.0.0.1:' + process.env.VIBE_WEB_PORT
export const password = readFileSync(join(home, 'access.txt'), 'utf8').trim().split(' ').pop()
export const source = join(home, 'sources', 'eam')
export function client() {
  let cookie = ''
  return async (path, body, status = 200) => {
    const res = await fetch(origin + '/vibe/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { origin, cookie, 'x-vibe': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (res.headers.get('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0]
    if (!res.headers.get('content-type')?.startsWith('application/json')) {
      assert.equal(res.status, status, path)
      return Buffer.from(await res.arrayBuffer())
    }
    const json = await res.json()
    assert.equal(res.status, status, path + ' ' + (json?.error || ''))
    return json
  }
}

// DSH 0.2 issues a per-launch login URL. Exchange it in this test browser's
// own context, without including the URL in screenshots or error output.
export async function openWorkbench(page) {
  const prefix = origin + '/?token='
  const log = readFileSync(join(home, 'web.log'), 'utf8')
  const launch = log.split(/\s+/).find((part) => part.startsWith(prefix))
  if (launch) {
    const url = new URL(launch)
    assert.equal(url.origin, origin)
    const ok = await page.request.get(url.href, { maxRedirects: 0 })
      .then((response) => [200, 302, 303].includes(response.status()))
      .catch(() => false)
    assert.ok(ok, '无法使用当前隔离实例的 DSH 登录地址')
  }
  await page.goto(origin + '/?vibe=1')
}
