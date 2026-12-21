// Run against the checkout or an extracted universal package.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(process.argv[2] || '.')
const host = pathToFileURL(join(root, 'plugin/host.mjs'))
const original = process.cwd()
const temp = mkdtempSync(join(original, '.desktop-test-'))
const install = join(temp, 'GIE Harness')
const profile = join(temp, 'custom home/profiles/desktop')
const service = createServer((req, res) => {
  if (req.url === '/vibe/api/health')
    res.writeHead(200, {'content-type':'application/json'}).end('{"ok":true,"workbenchProtocol":5}')
  else res.writeHead(200, {'content-type':'text/html'}).end('<title>Vibe 研发管理</title>')
})
try {
  mkdirSync(profile, {recursive:true})
  mkdirSync(install)
  process.chdir(install)
  for (const name of ['DSH_HOME','VIBE_HOME','VIBE_ANALYSIS','VIBE_SESSIONS','VIBE_SERVER_URL','VIBE_WEB_PORT'])
    delete process.env[name]
  service.listen(0,'127.0.0.1')
  await once(service,'listening')
  const address = 'http://127.0.0.1:' + service.address().port
  const web = await import(host + '?web')
  assert.deepEqual(web.inject, ['webServer'])
  process.argv = ['node', join(install,'node_modules/@deepseek-ai/dsh-desktop-host/lib/index.js'), install, profile]
  const dsh = await import(host + '?dsh')
  process.argv = ['app.exe','--utility-sub-type=node.mojom.NodeService']
  process.versions.electron = 'test'
  assert.deepEqual((await import(host + '?no-parent')).inject, ['webServer'])
  process.parentPort = {}
  const gie = await import(host + '?gie')
  await assert.rejects(gie.apply({get:()=>undefined}), /无法确认桌面/)
  process.env.VIBE_HOME = temp
  assert.deepEqual((await import(host + '?explicit-web')).inject, ['webServer'])
  delete process.env.VIBE_HOME
  for (const plugin of [gie,dsh,web]) {
    const desktop = plugin !== web
    const server = createServer()
    const cleanup = []
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    const port = server.address().port
    const origin = 'http://127.0.0.1:' + port
    const url = origin+'/vibe/_desktop'
    const ctx = {
      get: name => ({desktopRuntime:{},profileContext:{dir:profile}})[name],
      effect(fn){cleanup.push(fn())},
      skills:{registerProvider(){}},tools:{register(){},guard(){}},
      webServer:{port,register({handler}){server.on('request',handler)}},
    }
    try {
      if (desktop) assert.deepEqual([...plugin.inject].sort(),['llm','skills','tools','webServer'])
      await plugin.apply(ctx)
      if (!desktop) {
        assert.equal((await fetch(url)).status,403)
        process.env.VIBE_WEB_PORT = String(port)
        assert.deepEqual(await (await fetch(url)).json(),{desktop:false})
        continue
      }
      const info = await (await fetch(url)).json()
      assert.equal(info.desktop,true)
      assert.equal(info.address,plugin === gie ? '' : address)
      ctx.webServer.port = port+1
      assert.equal((await fetch(url)).status,403)
      ctx.webServer.port = port
      if (plugin === gie) {
        const save = origin => fetch(url,{method:'POST',headers:{origin,cookie:'dsh=fixture',
          'x-vibe-config':'1','content-type':'application/json'},body:JSON.stringify({address,previous:''})})
        assert.equal((await save('https://example.invalid')).status,403)
        assert.equal((await save(origin)).status,200)
        assert.equal(readFileSync(join(profile,'.vibe/server-url'),'utf8').trim(),address)
      }
      assert.equal(existsSync(join(install,'.vibe')),false)
    } finally {
      for (const fn of cleanup) if (typeof fn === 'function') fn()
      server.close()
    }
  }
  console.log('PASS simulated Electron utility, DSH entry, native injection, custom profile, dynamic ports, cross-origin rejection and Web isolation')
} finally {
  service.close()
  process.chdir(original)
  rmSync(temp,{recursive:true,force:true})
}
