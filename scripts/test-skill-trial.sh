#!/usr/bin/env bash
# Interactive acceptance. Launch via bash scripts/test-skill-library.sh dsh.
set -euo pipefail
[[ $VIBE_HOME == /tmp/vibe-library.* && $PGDATABASE =~ ^vibe_skills_[0-9a-f]{20}$ ]]
export VIBE_PORT=49671 VIBE_WEB_PORT=49670 VIBE_ANALYSIS=0 VIBE_SESSIONS=1
export VIBE_SERVER_URL="http://127.0.0.1:$VIBE_PORT" DSH_HOME="$VIBE_HOME/dsh" VIBE_BUTTON_LOG="$VIBE_HOME/model.jsonl"
if [[ ${1:-} == live || ${1:-} == live-stages ]]; then live_key=${DEEPSEEK_API_KEY:?}; fi
unset DEEPSEEK_API_KEY OPENAI_API_KEY ANTHROPIC_API_KEY
VIBE_PACKAGE_OUT="$VIBE_HOME" node scripts/package-plugin.mjs
unzip -q "$VIBE_HOME"/Vibe-Plugin-*.zip -d "$VIBE_HOME/unpacked"
package=("$VIBE_HOME"/unpacked/*)
node "${package[0]}/check-desktop-package.mjs"
npm_config_offline=true dsh plugin --profile web add "link:${package[0]}/plugin"
profile="$DSH_HOME/profiles/web"
cp tests/skill-button/model.mjs "$profile/model.mjs"
cat > "$profile/cordis.patch.yml" <<'PATCH'
- id: llm-deepseek
  disabled: true
- id: llm-deepseek-account
  disabled: true
- id: llm-pi-ai
  disabled: true
- id: agent-default-model
  config:
    provider: vibe-button-test
    model: context-check
- insert:
    - id: trial-adapter
      name: './model.mjs'
PATCH
if [[ ${1:-} == live || ${1:-} == live-stages ]]; then echo '[]' > "$profile/cordis.patch.yml"; fi
node server/main.ts &
api_pid=$!
cleanup() {
  if [[ -n ${web_pid:-} ]]; then kill "$web_pid" 2>/dev/null || true; wait "$web_pid" || true; fi
  kill "$api_pid" 2>/dev/null || true
  wait "$api_pid" || true
}
trap cleanup EXIT
for i in {1..50}; do
  kill -0 "$api_pid"
  if curl -sf "$VIBE_SERVER_URL/vibe/api/health" >/dev/null; then break; fi
  sleep 0.2
done
node --input-type=module <<'NODE'
import {db} from './server/core.ts'
import assert from 'node:assert/strict'
assert.equal((await db.query('SELECT current_database() AS name')).rows[0].name,process.env.PGDATABASE)
const origin=process.env.VIBE_SERVER_URL
let cookie=''
async function api(route,body){
 const res=await fetch(origin+'/vibe/api/'+route,{method:body?'POST':'GET',headers:{cookie,origin,'x-vibe':'1','content-type':'application/json'},body:JSON.stringify(body)})
 if(!res.ok) throw Error(route)
 cookie=res.headers.get('set-cookie')?.split(';')[0]||cookie
 return res.json()
}
await api('login',{username:'admin',password:process.env.VIBE_ADMIN_PASSWORD})
for(const code of ['MES','WMS']) await api('systems',{code,name:code+' 试点',description:'合成系统'})
const path='systems/1/skills'
const {id}=await api(path+'/drafts',{version:(await api(path)).items[0].version})
await api(path+'/drafts/'+id+'/edit',{revision:1,changes:{'references/interview.md':process.env.VIBE_TEST_DICTIONARY==='1'?'本轮用合成数据验证物料字典。读取 context 后如有 bom_dict 授权，先使用 vibe_requirement 的 mcp 动作，alias 为 bom_dict，params 为 [{"key":"field","value":"required_qty"}]。请展示查询返回的字典编号和含义，再询问按订单还是工单检查齐套。没有授权时说明不能查字典，不推测答案。':'VB10-MES 齐套检查先问按订单还是工单。'}})
if(process.env.VIBE_REQUIREMENT_PILOT==='1'){
 const {version}=await api(path+'/drafts/'+id+'/publish',{revision:2})
 await api(path+'/select',{changes:[{version,stage:'req',revision:0}]})
 for(const sid of [1,2]){
   const p='systems/'+sid+'/skills'
   await api(p+'/runtime',{version:(await api(p)).items[0].version,enabled:true,revision:0})
 }
}
if(process.env.VIBE_STAGE_PILOT==='1'){
 const items=(await api(path)).items
 for (const stage of ['design','test']){
  const item=items.find(i=>i.stage===stage)
  const {id}=await api(path+'/drafts',{version:item.version})
  const file=stage==='design'?'references/verify.md':'prompts/session.md'
  const files=(await api(path+'/drafts/'+id)).files
  const rule=stage==='design'?'请在验证建议中写明“齐套例外复核”，覆盖零用量物料。':'第一条用例名为“TC-01 零用量复核”。零用量指 BOM 需用量为 0，已发量也为 0，预期缺口为 0。需用量为 10 且已发量为 0 的情形请另列用例。'
  await api(path+'/drafts/'+id+'/edit',{revision:1,changes:{[file]:files[file]+'\n'+rule}})
  const {version}=await api(path+'/drafts/'+id+'/publish',{revision:2})
  await api(path+'/select',{changes:[{stage,version,revision:0}]})
  await api(path+'/stages',{stage,version,enabled:true,revision:0})
 }
 const record=body=>api('systems/1/records',{base:0,...body})
 const {id:req}=await record({kind:'req',content:{title:'齐套提醒',background:'试点',goal:'开工前确认',detail:'班长点击工单按需用与已发数核对缺口，仅做提醒。',cases:[{scene:'要求10已发8',expected:'显示缺2'}],notes:''}})
 const {id:scheme}=await record({kind:'design',num:1,parent:req,content:{business:'开工前',technical:'按工单显示缺口',ui:'工单页',tasks:'实现',verify:'显示缺2'}})
 const {bindingId}=await api('systems/1/manage/bind',{source:'https://fixture.invalid/mes.git',branch:'main'})
 await record({kind:'dev',num:1,parent:scheme,content:{bindingId,sha:'a'.repeat(40),changes:'增加缺口',self:'合成数据，无实测',notes:''}})
 await record({kind:'req',content:{title:'齐套预警',background:'缺料',goal:'提醒',detail:'工单缺料时班长看到缺口。全部齐套时显示绿色。',cases:[{scene:'要求10已发8',expected:'缺2'}],notes:''}})
}
await db.end()
NODE
echo "Temporary profile: $VIBE_HOME"
echo "Temporary admin password: $VIBE_ADMIN_PASSWORD"
if [[ ${1:-} == live || ${1:-} == live-stages ]]; then export DEEPSEEK_API_KEY="$live_key"; fi
env -u VIBE_DATABASE_URL -u VIBE_ADMIN_PASSWORD -u PGDATABASE -u PGHOST -u PGUSER dsh --profile web --no-open --host 127.0.0.1 --port "$VIBE_WEB_PORT" >"$VIBE_HOME/web.log" 2>&1 &
web_pid=$!
wait "$web_pid" || { tail -25 "$VIBE_HOME/web.log"; exit 1; }
