import { readList } from './commit-list.mjs'
import { repositoryContext, testRepositoryGuidance } from './repository-context.mjs'
import { assembleDraft, partField, normalizeDocument } from './full-document.mjs'
import { knowledgePrompt } from './weknora.mjs'
import { recommendations } from './enterprise-skills.mjs'
import { mcpFields, queryMcp, presentSkill } from './skill-runtime.mjs'
import { enterStage,prepareStage } from './skill-runtime.mjs'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { requireIntent } from './submission-intent.mjs'
import { template } from '../editor/templates.js'

const skill = readFileSync(new URL('./skills/vibe-testing/session.md', import.meta.url), 'utf8')
const ensure = (condition, message) => {
  if (!condition) throw Error(message)
}
const text = (value, max = 200000) => typeof value === 'string' && value.length <= max && !value.includes('\0')
const fields = (kind, content) =>
  kind === 'dev'
    ? [content.changes, content.self, content.notes]
        .filter((value) => typeof value === 'string')
        .join('\n')
    : template(kind, content)
        .flatMap(({ type, content }) =>
          type === 'table'
            ? (content?.rows ?? []).map(({ cells }) =>
                cells.map((cell) => inline(cell.content ?? cell)).join(' | '),
              )
            : [inline(content)],
        )
        .filter(Boolean)
        .join('\n')
const inline = (content) =>
  Array.isArray(content)
    ? content
        .map((value) => (typeof value === 'string' ? value : (value?.text ?? inline(value?.content))))
        .join('')
    : typeof content === 'string'
      ? content
      : ''

// The report document's test rows must agree with the structured observations
// checked by the testing tool. Other blocks can be organized by the author.
function validateTestReportDoc(doc, report, sid) {
  if (doc?.type !== 'blocknote' || doc.version !== 1 || !Array.isArray(doc.blocks) || !doc.blocks.length)
    throw Error('测试报告正文必须为完整的 BlockNote 文档')
  const observations = []
  const paragraphs = []
  const collect = (blocks) => {
    for (const block of blocks) {
      if (['image','file'].includes(block.type)) {
        if (!sid || !new RegExp('^/vibe/api/systems/'+sid+'/files/[a-f0-9-]{36}$').test(block.props?.url))
          throw Error('报告正文中的附件不属于当前系统或未上传')
      }
      if (block.type === 'table') {
        const rows = block.content.rows.slice(block.content.headerRows || 0)
        for (const row of rows) observations.push(row.cells.map(cell => inline(cell.content ?? cell)))
      } else if (Array.isArray(block.content)) paragraphs.push(inline(block.content))
      if (block.children?.length) collect(block.children)
    }
  }
  collect(doc.blocks)
  const expected = report.cases.map(row => JSON.stringify(row)).sort()
  // Unrelated report tables may have the same number of columns. Match all
  // structured rows, and reject unregistered rows carrying test verdicts.
  const expectedRows = new Set(expected)
  const observed = observations.filter(row => expectedRows.has(JSON.stringify(row)) ||
    (row.length === 6 && ['通过','未通过','阻塞','未执行'].includes(row[4]))).map(row => JSON.stringify(row)).sort()
  if (JSON.stringify(expected) !== JSON.stringify(observed) ||
      ('environment' in report && ![report.environment, report.issues].every(value => paragraphs.join('\n').includes(value))))
    throw Error('报告正文必须包含与本轮用例、环境和备注一致的内容')
  return doc
}

// The board summary omits binding IDs. Always use record details for lineage.
function registeredRepositories(content) {
  if (content?.repositories?.length) return content.repositories
  const list = readList(content)
  if (list) return list
  const git = content?.git
  if (!git?.sha) return []
  return [{bindingId:git.repoId, commits:[{sha:git.sha, branch:git.branch}]}]
}

export async function loadTesting(t, call) {
  const path = 'systems/' + t.sid + '/board/'
  const { records } = await call(t, path + 'requirements/' + t.num)
  const latest = records.find(r => r.kind === 'test')
  t.base = latest?.version ?? 0
  const details = new Map()
  const detailFor = id => {
    if (!details.has(id)) details.set(id,call(t,path+'records/'+id).then(row=>row.content))
    return details.get(id)
  }
  const reportContent = async row => {
    const content = await detailFor(row.id)
    const parent = records.find(r => r.kind === 'dev' && r.id === row.parent)
    const original = parent && await detailFor(parent.id)
    const basis = []
    for (let record = parent; record; record = records.find(candidate => candidate.id === record.parent))
      basis.push({kind:record.kind,id:record.id,version:record.version})
    return {id:row.id, version:row.version, devId:row.parent, sha:original?.git?.sha,repositories:registeredRepositories(original),basis,
      content:{result:content.result,doc:{type:'blocknote',version:1,blocks:template('test',content)}}}
  }
  t.latestReport = latest ? await reportContent(latest) : null
  t.history = undefined
  if (t.retest) {
    const row = records.find(r=>r.kind==='test' && r.id===t.retest)
    ensure(row,'历史测试报告不匹配')
    t.history=await reportContent(row)
  }
  const validForm = t.form && t.form.base === t.base
  t.currentForm = !!validForm
  if (validForm) {
    ensure(t.form.doc?.type === 'blocknote' && t.form.doc.version === 1 && Array.isArray(t.form.doc.blocks) &&
      ['通过','未通过','未完成'].includes(t.form.result), '无效的当前测试表单')
  }
  t.current = validForm ? {doc:t.form.doc,result:t.form.result} : t.latestReport?.content ?? null
  const dev = records.find((row) => row.kind === 'dev' && row.id === t.record)
  const upstream = (row, kind) =>
    records.find((candidate) => candidate.id === row?.parent && candidate.kind === kind)
  const detail = upstream(dev, 'devDesign')
  const design = upstream(detail ?? dev, 'design')
  const requirement = upstream(design, 'req')
  ensure(dev && design && requirement, '没有可关联的开发记录或上游版本')
  const sources = await Promise.all(
    [requirement, design, detail, dev].filter(Boolean).map(async (row) => {
      const content = await detailFor(row.id)
      return { kind: row.kind, version: row.version, text: fields(row.kind, content),
        ...(row.kind === 'dev' ? {content} : {doc:{type:'blocknote',version:1,blocks:template(row.kind,content)}}) }
    }),
  )
  const development = await detailFor(dev.id)
  t.registeredRepositories = registeredRepositories(development)
  t.sha = development.git?.sha
  t.sources = sources
}

const planOnly = { status: 'plan_only', blocked: true, guidance: 'Web 仅支持用例设计，请用 plan 保存。' }
// Some models supply the three plan columns in cases and the full observations
// in doc. Use only a single, unambiguous six-column table. Validate its rows
// exactly as if the model supplied them directly. Never infer test results.
function reportRows(args) {
  if (!args.doc || (args.cases !== undefined && !(Array.isArray(args.cases) &&
      args.cases.every(row=>Array.isArray(row) && row.length===3)))) return args.cases
  const tables=[]
  function collect(blocks) {
    if (!Array.isArray(blocks)) return
    for (const block of blocks) {
      if (block?.type==='table' && Array.isArray(block.content?.rows)) {
        const rows=block.content.rows.slice(block.content.headerRows || 0)
        if (rows.length && rows.every(row=>row?.cells?.length===6))
          tables.push(rows.map(row=>row.cells.map(cell=>inline(cell.content ?? cell))))
      }
      collect(block?.children)
    }
  }
  collect(args.doc.blocks)
  if (tables.length!==1) return args.cases
  const rows=tables[0]
  if (args.cases?.length && (rows.length!==args.cases.length ||
      !rows.every((row,i)=>args.cases[i].every((v,j)=>v===row[j])))) return args.cases
  return rows
}

export function validateTestingDraft(t, args) {
  const report = args.action === 'report'
  if (report) args = {...args, cases:reportRows(args)}
  ensure(
    Array.isArray(args.cases) && args.cases.length > 0 && args.cases.length <= 499,
    '请提供 1 至 499 条用例',
  )
  const cases = args.cases.map((row) => {
    ensure(
      Array.isArray(row) &&
        row.length === (report ? 6 : 3) &&
        row.every((value) => text(value)) &&
        row.slice(0, 3).every((value) => value.trim()),
      '用例需要名称、步骤和预期',
    )
    if (report) {
      const [, , , actual, result, evidence] = row
      ensure(['通过', '未通过', '阻塞', '未执行'].includes(result) && evidence.trim(), '实测报告需要证据或原因')
      if (['通过', '未通过'].includes(result))
        ensure(actual.trim(), '请提供实际观测')
      if (result === '未执行') ensure(!actual.trim(), '未执行用例不得填写实际结果')
    }
    return row
  })
  const draft = { devId: t.record, ...(t.sha ? {sha: t.sha} : {}), cases }
  if (report) {
    ensure(
      text(args.environment) && args.environment.trim() && text(args.issues) && args.issues.trim(),
      '请填写测试环境和问题备注',
    )
    // The generated form sometimes ends with a standalone draft receipt.
    // Only strip a standalone trailing receipt from the issues field and its exact paragraph.
    const issues = args.issues.replace(
      /(^|[。！\n])\s*(?:本(?:次|轮)仅保存(?:了)?(?:测试)?报告草稿[，,]未正式提交|本报告仅为未提交草稿[，,]最终结论待测试人员指定)[。.]?\s*$/u, '$1',
    ).trim()
    let note=issues || '无其他备注'
    if (args.doc && note!==args.issues) {
      const doc=structuredClone(args.doc)
      const runs=doc.blocks?.filter(b=>b.type==='paragraph')?.flatMap(b=>b.content ?? [])
        .filter(run=>run.type==='text' && run.text===args.issues)
      if (runs?.length===1) {
        runs[0].text=note
        args.doc=doc
      } else note=args.issues
    }
    Object.assign(draft, { environment: args.environment, issues: note })
  }
  if (args.doc !== undefined) draft.doc = validateTestReportDoc(normalizeDocument(args.doc),draft,t.sid)
  ensure(JSON.stringify(draft).length <= 200000, '报告超过回填限制，请精简证据')
  return draft
}

function reportDocument(draft) {
  const runs = value => value ? [{type:'text',text:value,styles:{}}] : []
  const blocks = template('test',{environment:draft.environment,issues:draft.issues,cases:[]})
  const rows = [['测试项','操作步骤','预期结果','实际结果','结论','证据或原因'],...draft.cases]
  blocks.splice(2,0,{type:'heading',props:{level:2},content:runs('测试项')},
    {type:'table',content:{type:'tableContent',headerRows:1,rows:rows.map(row=>({
      cells:row.map(value=>({type:'tableCell',props:{},content:runs(value)}))
    }))}})
  return {type:'blocknote',version:1,blocks}
}

function explicitResult(user,result) {
  const text=user.replace(/“[^”]*”|「[^」]*」|『[^』]*』|‘[^’]*’|"[^"]*"|`[^`]*`/gs,' ')
  const explicit = [...text.matchAll(/(?:(?:结论|测试结果)(?:为|是|选择|选|设为|定为|写为)?[：:\s]*|按|以|测试)(未通过|未完成|通过)/g)].map(match=>match[1])
  ensure(['通过','未通过','未完成'].includes(result) && explicit.length && explicit.every(value=>value===result),
    '请测试人员明确本次整份报告的最终结论（通过、未通过、未完成）')
}

function checkEvidence(t,draft) {
  ensure(draft.devId===t.record && (!draft.sha || draft.sha===t.sha), '测试报告关联开发记录不符')
  ensure(draft.cases.every(row=>['阻塞','未执行'].includes(row[4]) || (row[3].trim() && row[5].trim())), '已执行的测试项必须有实际观测和证据')
}

async function reportReceipt(t,call) {
  const saved=t.reportSavedDetail
  if(!saved) return t.stageSaved
  try {
    const {content}=await call(t,'systems/'+t.sid+'/board/records/'+saved.id)
    if (!isDeepStrictEqual(content?.doc,saved.content.doc) || content?.result!==saved.content.result)
      return t.stageSaved+'（回读正文或结论与提交稿不一致，请查看记录）'
    t.reportSavedDetail=undefined
    return t.stageSaved
  } catch { return t.stageSaved+'（已提交，详情待同步）' }
}

const str = { type: 'string' }
export function registerTesting(ctx, { tasks, authorize, refreshDocument, call, home, messagesOf, utterance, commit }) {
  ctx.tools.register({
    name: 'vibe_test',
    description: 'context 读取系统测试依据，按需使用 DSH 原生工具核对相关仓库与提交，plan 和 report 回填用例和报告，submit 按测试人员明确要求正式提交整份报告及其最终结论。直接使用 DSH 原生工具执行测试与判断结果。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
          ...mcpFields,
          part:partField,
        action: {
          type: 'string',
          enum: ['context', 'mcp', 'plan', 'report', 'submit'],
        },
        cases: { type: 'array', description:'plan 每行三项，report 每行六项 [用例名,步骤,预期,实际,结论,证据或原因]。每项均为字符串。', items: { type: 'array', items: str } },
        doc: {type:'object',description:'完整 BlockNote 报告正文，可自由组织。测试表格各行必须完整对应 cases；正文须包含 environment 和 issues。'},
        result: {type:'string',enum:['通过','未通过','未完成'],description:'仅 submit 使用，测试人员明确指定的整份报告最终结论'},
        environment: str,
        issues: {type:'string',description:'仅记录发现、覆盖范围和未测事项。草稿或提交状态由工具回执展示，勿写入报告。'},
        citations: { type: 'array', items: { type: 'object', required: ['title'], properties: { title: str, document: str, location: str, usage: str } } },
      },
    },
    output: { schema: str, render: (_, output) => [{ type: 'text', text: output }] },
    async execute(args, exec) {
      const t = tasks.get(exec.agent?.session?.id)
      ensure(t?.testing && !t.busy, '请从 Vibe 系统测试工作台打开会话')
      t.busy = true
      try {
        if (!t.pending && ['plan','report'].includes(args.action)) {
          t.invalidTestingDraft=true
          if (args.action==='report') t.invalidReport=true
        }
        await authorize(t)
        ensure(!t.planOnly || ['context','plan','mcp'].includes(args.action),'Web 只支持用例设计，请从原生桌面执行')
        if (t.stageSaved) return reportReceipt(t,call)
        if (t.pending) ensure(args.action === 'submit','此前提交结果待核实，请重试原提交')
        if (!t.pending && !t.stageRun && ['context','plan','report','submit'].includes(args.action)) {
          const {records} = await call(t,'systems/'+t.sid+'/board/requirements/'+t.num)
          ensure((records.find(r=>r.kind==='test')?.version ?? 0) === t.base,'此记录已有新版本')
        }
        if (!t.pending) await enterStage(ctx,exec,t,call,args.action==='context')
        if (args.action === 'submit') {
          const user=utterance?.(messagesOf?.(exec.agent.session)?.at(-1)) ?? ''
          requireIntent(user,'test',t.reportTurn === messagesOf(exec.agent.session).length,t)
          explicitResult(user,args.result)
          ensure(commit && !t.invalidReport && !t.reportParts?.multipart && t.report?.draft.environment && t.report.base===t.base, '请先生成完整测试报告')
          if (!t.pending) {
            const {draft,doc,knowledge}=t.report
            checkEvidence(t,draft)
            const content={result:args.result,doc:validateTestReportDoc(doc,draft,t.sid)}
            const stageProof=t.stageRun ? await prepareStage(t,call) : undefined
            t.reportRequest={kind:'test',requestId:randomUUID(),num:t.num,parent:t.record,base:t.base,content,
              ...(knowledge && {knowledge}),...(stageProof && {stageProof})}
          } else ensure(t.reportRequest?.content.result===args.result,'待核实提交的最终结论不能变更')
          const recovering=!!t.pending
          t.pending=true
          const result=await commit({...t,draft:t.reportRequest,recovering})
          if(result.error) {
            if(result.submissionState==='rejected' || (result.status>=400 && result.status<500 && result.submissionState!=='unknown')) {
              t.pending=false
              t.reportRequest=undefined
            }
            throw Error(result.error)
          }
          ensure(Number.isSafeInteger(result.id) && result.num===t.num && result.version===t.base+1,'提交回执未知，请在原会话重试')
          t.pending=false
          t.base=result.version
          t.reportSavedDetail={id:result.id,content:t.reportRequest.content}
          t.reportRequest=undefined
          t.report=undefined
          t.testingDraft=undefined
          t.stageSaved='已提交系统测试报告 V'+result.version+'，记录 '+result.id+'，结论 '+args.result
          return reportReceipt(t,call)
        }
        if (args.action === 'mcp') return await queryMcp(t,args,call)
        if (args.action === 'context')
          return JSON.stringify({
            repositories: await repositoryContext(t,home),
            registeredRepositories: t.registeredRepositories,
            delivery: t.planOnly ? planOnly : {status:'optional', guidance:testRepositoryGuidance},
            execution: t.planOnly ? planOnly.guidance : '用 DSH 原生工具执行项目测试并判断结果。按实际情况回填通过、未通过、阻塞和未执行，不能把开发自测当作系统测试。',
            ...presentSkill(t,exec.agent,args,t.stageContext ?? {skill}),
            ...recommendations(t),
            history:t.history,
            latestReport:t.latestReport,
            current:t.report ? {...t.report.draft,...(t.report.doc && {doc:t.report.doc})} : t.current,
            plan:t.plan ? {...t.plan.draft,...(t.plan.doc && {doc:t.plan.doc})} : null,
            reportNeedsRevision:!!t.invalidReport,
            formStale:!!t.form && !t.currentForm,
            base:t.base,
            planOnly:t.planOnly,
            system: t.system.name,
            sha: t.sha,
            basis: t.sources,
            knowledge: knowledgePrompt(t.system, 'test'),
          })
        // Older clients can read delivery status only. No checkout or sandbox changes.
        if (args.action === 'verify_delivery') {
          if (t.registeredRepositories?.some(r=>r.commits.length>1) || t.registeredRepositories?.length>1)
            return JSON.stringify({status:'optional', guidance:'服务端单笔交付状态不能代表整份清单，请按 registeredRepositories 逐笔核对。'})
          const status = t.sha ? (await call(t,'systems/'+t.sid+'/delivery/'+t.record)).status : 'optional'
          return JSON.stringify({status, guidance:testRepositoryGuidance})
        }
        ensure(['plan', 'report'].includes(args.action), '无效测试操作')
        const isReport=args.action==='report'
        const partsKey=isReport?'reportParts':'planParts'
        const parts=t[partsKey] ??= {base:t.base}
        parts.base=t.base
        const assembled = assembleDraft(parts,args,messagesOf?.(exec.agent.session)?.length)
        if (assembled.pending) return JSON.stringify(assembled)
        args = assembled.args
        if (isReport) {
          args = {...args,cases:reportRows(args)}
          if (Array.isArray(args.cases) && args.cases.some(row=>row?.length===3)) {
            return JSON.stringify({status:'needs_observations',message:'已收到用例计划，尚缺实测列。请按实际记录传入六项数组 [名称,步骤,预期,实际,单项结论,证据或原因]，不要重复提交三列计划。未执行时实际填空字符串，并提供原因。'})
          }
        }
        const draft = validateTestingDraft(t, args)
        const knowledge = t.system?.knowledgeAllowed?.test !== false && t.system?.knowledgeRevision && args.citations?.length ? {revision:t.system.knowledgeRevision,citations:args.citations} : undefined
        if (args.action === 'report') checkEvidence(t,draft)
        const doc = draft.doc ?? (args.action==='report' ? reportDocument(draft) : undefined)
        if (doc && args.action==='report') validateTestReportDoc(doc,draft,t.sid)
        ensure(!doc || Buffer.byteLength(JSON.stringify(doc))<510*1024,'报告正文超过提交限制，请精简证据')
        // Keep the existing Web form's strict structured payload. The complete
        // rich document is retained separately for native preview and submission.
        delete draft.doc
        const proof=t.stageRun ? await prepareStage(t,call) : undefined
        const saved = {draft,doc,base:t.base,...(knowledge && {knowledge}),revision:randomUUID(),...(proof && {stageProof:proof})}
        if (isReport) {
          t.invalidReport=false
          t.reportTurn=messagesOf?.(exec.agent.session)?.length
          t.report=saved
        } else t.plan=saved
        t.testingDraft=saved
        t.invalidTestingDraft=false
        return JSON.stringify({
          draft, doc,
          status: isReport ? '测试报告草稿已保存。用户明确要求正式提交且指定最终结论时，可在本轮调用 submit。' :
            '测试计划已保存，可在原工作台回填。完整测试报告单独保存，测试计划不能作为正式测试报告提交。',
        })
      } catch(error) {
        if (refreshDocument) return await refreshDocument(t,error)
        throw error
      } finally {
        t.busy = false
      }
    },
  })
}
