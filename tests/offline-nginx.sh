#!/bin/bash
# The database, application and HTTP client all run on a network without internet routing.
set -euo pipefail
image=${VIBE_IMAGE:?Set VIBE_IMAGE to the local Linux AMD64 image}
name=vibe-offline-$$
cleanup() {
  docker rm -fv "$name-app" "$name-pg" >/dev/null 2>&1 || true
  docker network rm "$name" >/dev/null
}
docker network create --internal "$name"
trap cleanup EXIT
export POSTGRES_PASSWORD=$(openssl rand -hex 24)
export VIBE_ADMIN_PASSWORD=$(openssl rand -hex 18)
export VIBE_DATABASE_URL="postgresql://postgres:$POSTGRES_PASSWORD@db:5432/vibe?sslmode=disable"
docker run --pull never -d --name "$name-pg" --network "$name" --network-alias db \
  -e POSTGRES_PASSWORD -e POSTGRES_DB=vibe postgres:18.6-bookworm -c ssl=off
for i in {1..60}; do
  if docker exec "$name-pg" pg_isready -h 127.0.0.1 -U postgres >/dev/null; then break; fi
  sleep 1
done
docker run --pull never --platform linux/amd64 -d --name "$name-app" --network "$name" --network-alias vibe \
  --cap-drop ALL --security-opt no-new-privileges -e VIBE_ADMIN_USERNAME=ops -e VIBE_ADMIN_PASSWORD \
  -e VIBE_TRUST_GATEWAY=1 -e VIBE_PUBLIC_ORIGIN=https://vibe.example.com -e VIBE_DATABASE_URL "$image"
docker run --rm -i --pull never --network "$name" -e VIBE_ADMIN_PASSWORD node:24.14.1-bookworm-slim node --input-type=module <<'JS'
import http from 'node:http'
import assert from 'node:assert/strict'
import {setTimeout as sleep} from 'node:timers/promises'
function request(path, data, host='vibe.example.com') {
  return new Promise((resolve,reject) => {
    const req = http.request({hostname:'vibe',port:4671,path,method:data?'POST':'GET',
      headers:{host,origin:'https://vibe.example.com','x-vibe':'1','content-type':'application/json'}}, res => {
      let body=''
      res.on('data', chunk=>body+=chunk)
      res.on('end',()=>resolve({headers:res.headers, status:res.statusCode, body}))
    })
    req.on('error',reject)
    req.setTimeout(5000,()=>req.destroy(new Error('timeout')))
    req.end(data && JSON.stringify(data))
  })
}
// The AMD64 image may be running under emulation. Use a bounded readiness
// check and log the real cold start, without printing response bodies.
const started=Date.now()
let last='not connected'
while(true){
  try {
    const health=await request('/vibe/api/health')
    last='HTTP '+health.status
    if(health.status===200 && JSON.parse(health.body).ok) break
  } catch (error) { last=error.code || error.name }
  if(Date.now()-started>=180000) throw Error('health check failed after 180s: '+last)
  await sleep(1000)
}
console.log('API ready after '+(Date.now()-started)+' ms of probes')
const page=await request('/vibe/')
assert.equal(page.status,200)
assert.match(page.headers.server,/nginx/)
assert.match(page.body,/Vibe/)
assert.ok(!page.body.includes('VIBE_STYLE_NONCE'))
assert.ok(page.headers['content-security-policy'].includes(page.body.match(/nonce="([^"]+)"/)[1]))
for(const file of ['app.js','editor.bundle.js','editor.bundle.css']){
  const result=await request('/vibe/'+file)
  assert.equal(result.status,200)
  assert.ok(result.body.length>100)
}
assert.equal((await request('/vibe/api/health',null,'invalid.example.com')).status,403)
assert.equal((await request('/dist/server/main.ts')).status,404)
const login=await request('/vibe/api/login',{username:'ops',password:process.env.VIBE_ADMIN_PASSWORD})
assert.equal(login.status,200)
assert.match(login.headers['set-cookie'][0],/HttpOnly.*Secure/)
console.log('Internal network: nginx, HTML nonce, editor JS/CSS, Host checks, API and login OK')
JS
docker exec "$name-pg" psql -U postgres -d vibe -Atc 'SELECT count(*) FROM schema_migrations'
docker stop -t 15 "$name-app" >/dev/null
test "$(docker inspect -f '{{.State.ExitCode}}' "$name-app")" = 0
