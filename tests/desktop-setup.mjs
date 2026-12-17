// Exercise the plugin host as a desktop profile, without requiring a running DSH.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const original = process.cwd()
const home = mkdtempSync(join(tmpdir(), 'vibe-setup-'))
const profile = join(home, 'profiles', 'desktop')
mkdirSync(profile, {recursive:true})
process.chdir(profile)
process.env.DSH_HOME = home
delete process.env.VIBE_HOME
delete process.env.VIBE_SERVER_URL
process.env.VIBE_ANALYSIS = process.env.VIBE_SESSIONS = '0'
const service = createServer((req, res) => {
  if (req.url === '/vibe/api/login') {
    return res.writeHead(200, {'set-cookie':'vibe_'+service.address().port+'=test; HttpOnly'}).end('{}')
  }
  if (req.url === '/vibe/api/me') {
    const local = req.headers['x-vibe-local-git'] === '1'
    assert.equal(req.headers.cookie, local ? 'vibe_'+service.address().port+'=test' : undefined)
    return res.writeHead(200, {'x-vibe-desktop-session':'ready'}).end('{"localGit":false}')
  }
  assert.equal(req.headers.cookie, undefined)
  if (req.url === '/vibe/api/health')
    res.writeHead(200, {'content-type':'application/json'}).end('{"ok":true,"workbenchProtocol":5}')
  else res.writeHead(200, {'content-type':'text/html'}).end('<title>Vibe 研发管理</title>')
})
const host = createServer()
const cleanups = []
try {
  const {apply} = await import('../plugin/host.mjs')
  await apply({
    effect(fn) { cleanups.push(fn()) },
    webServer: {register({handler}) {host.on('request',handler)}},
  })
  for (const server of [service,host]) {
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
  }
  const address = 'http://127.0.0.1:' + service.address().port
  const origin = 'http://127.0.0.1:' + host.address().port
  const cookie = 'dsh-auth-test=fixture'
  async function save(headers, status, previous='') {
    const reply = await fetch(origin + '/vibe/_desktop', {
      method:'POST', headers: {'content-type':'application/json','x-vibe-config':'1',...headers},
      body:JSON.stringify({address:address+'/vibe/',previous}),
    })
    assert.equal(reply.status,status,await reply.text())
  }
  await save({origin,cookie,'sec-fetch-site':'same-origin'},200)
  assert.equal(readFileSync(join(profile,'.vibe','server-url'),'utf8').trim(),address)
  await save({origin,cookie: cookie+'; vibe_'+service.address().port+'=old','sec-fetch-site':'same-origin'},200,address)
  await save({origin,cookie},200,address)
  await save({cookie},200,address)
  await save({origin},403,address)
  await save({origin,cookie:'vibe_'+service.address().port+'=old'},403,address)
  await save({origin:'http://example.invalid',cookie},403,address)
  await save({origin,cookie,'sec-fetch-site':'cross-site'},403,address)
  await save({origin,cookie,'x-vibe-config':'0'},403,address)
  const headers = {origin,cookie,'sec-fetch-site':'same-origin'}
  await fetch(origin+'/vibe/api/login',{method:'POST',headers})
  for (const [requestHeaders,status] of [[headers,'ready'],[{origin},'missing']]) {
    const reply = await fetch(origin+'/vibe/api/me',{headers:requestHeaders})
    assert.equal(reply.headers.get('x-vibe-desktop-session'),status)
  }
  console.log('PASS desktop first setup, same-origin metadata, persistence, stale Vibe cookies, missing session and cross-origin rejection')
} finally {
  for (const f of cleanups) if (typeof f === 'function') f()
  host.close()
  service.close()
  process.chdir(original)
  rmSync(home,{recursive:true,force:true})
}
