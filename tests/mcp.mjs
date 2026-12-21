import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { command } from './mcp-fixture.mjs'
export async function mcpTests({ api, member, mes, wms, client, db }) {
  const root = mes + '/mcp'
  const url = mes + '/requirement-runs'
  const other = await client('admin')
  const start = async () => {
    const sessionId = randomUUID()
    const run = await api(url, {
      sessionId,
      base: 0,
      skill: 'vibe-requirement',
      action: 'new',
      record: null,
    })
    const args = {
      sessionId,
      stage: 'req',
      runId: run.runId,
      alias: 'bom_dict',
      inputs: { field: 'required_qty' },
    }
    const call = (status = 200, extra = {}) => api(root + '/call', { ...args, ...extra }, status)
    const ack = async () => {
      const path = url + '/' + args.runId
      await api(path + '/requirement', { sessionId })
      return api(path + '/loaded', { sessionId, sha256: run.sha256, source: 'vibe-run-' + randomUUID() })
    }
    return { args, call, ack }
  }
  const before = await start()
  const bind = (extra = {}, status) => api(root + '/bind', { ...command, ...extra }, status)
  assert.deepEqual((await api(root)).items, [])
  await member(root + '/bind', command, 403)
  await bind({ confirmed:false },400)
  await bind({ url:'https://example.invalid/mcp' },400)
  await bind({ entries:[...command.entries,...command.entries] },400)
  await bind({ entries:[{ ...command.entries[0], meaning:'password=secret' }] },400)
  await bind({ stages:[] },400)
  const saved = await bind({ stages:['req'] })
  await bind({},409)
  await api(wms + '/mcp/pause',saved,409)
  assert.deepEqual((await api(wms + '/mcp')).items,[])
  const memberView = await member(root)
  assert.equal(memberView.items[0].entries,undefined)
  assert.equal(memberView.events,undefined)
  assert.equal((await before.ack()).mcp,undefined)
  await before.call(403)
  const t=await start()
  await t.call(409)
  const ack=await t.ack()
  assert.deepEqual(ack.mcp[0].inputs,{field:['required_qty']})
  assert(!JSON.stringify(ack).includes('BOM-QTY-026'))
  await other(root + '/call',t.args,404)
  await api(wms + '/mcp/call',t.args,404)
  await t.call(404,{sessionId:randomUUID()})
  await t.call(403,{alias:'wrong'})
  await t.call(400,{inputs:{field:'issued_qty'}})
  await t.call(400,{inputs:{field:'required_qty',sid:'2'}})
  const hit=await t.call()
  assert.equal(hit.state,'success')
  assert.equal(hit.data.dictionary,'BOM-QTY-026')
  const entries = [{ ...command.entries[0], dictionary:'NEW-REVISION' },{field:'other',dictionary:'hidden',meaning:'other-entry'}]
  const updated=await bind({...saved,entries})
  await bind(saved,409)
  await t.call(403)
  const fresh=await start()
  await fresh.ack()
  assert.deepEqual((await fresh.call()).data,{dictionary:'NEW-REVISION',meaning:command.entries[0].meaning})
  await member(root + '/pause',updated,403)
  const paused=await api(root + '/pause',updated)
  await api(root + '/pause',updated,409)
  assert.deepEqual((await member(root)).items,[])
  await fresh.call(403)
  const scoped=await bind({...paused,stages:['test']})
  const denied=await start()
  assert.equal((await denied.ack()).mcp,undefined)
  await denied.call(403)
  const restored=await bind(scoped)
  await fresh.call(403)
  await denied.call(403)
  const audit=await api(root)
  assert(!JSON.stringify(audit.events).includes('required_qty'))
  assert(!JSON.stringify(audit.events).includes('BOM-QTY-026'))
  for(const state of ['denied','invalid','success']) assert(audit.events.some(e=>e.state===state))
  const limited=await start()
  await limited.ack()
  for(let i=0;i<20;i++) await limited.call(403,{alias:'wrong'})
  await limited.call(429)
  assert.equal((await api(root)).events.length,20)
  const edits=await Promise.allSettled([bind(restored),bind(restored)])
  assert.equal(edits.filter(e=>e.status==='fulfilled').length,1)
  assert.match(edits.find(e=>e.status==='rejected').reason.message,/字典已变化/)
  const {rows}=await db.query('select entries from vibe_dictionaries where grant_id=$1 order by revision',[saved.id])
  assert.deepEqual(rows[0].entries,command.entries)
  assert.deepEqual(rows[1].entries,entries)
  assert.equal(rows.length,6)
  const log=await db.query("select detail from management_audit where action like 'mcp.%'")
  assert(!JSON.stringify(log.rows).includes('BOM-QTY-026'))
  console.log('PASS Vibe built-in dictionary, revisions, scope, login isolation, concurrent publication, revocation, limits and audit')
}
