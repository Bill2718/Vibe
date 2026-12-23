import { registrationFields } from './commit-list.mjs'
import { assembleDraft, fullDraft, partField, revisionSummary } from './full-document.mjs'
import { recommendations } from './enterprise-skills.mjs'
import { knowledgePrompt } from './weknora.mjs'
import { mcpFields, queryMcp, presentSkill } from './skill-runtime.mjs'
import { enterStage,prepareStage } from './skill-runtime.mjs'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { randomUUID } from 'node:crypto'
import { submissionGuard } from './submission-intent.mjs'
import { template } from '../editor/templates.js'
import { repositoryContext, repositoryGuidance, sessionEvidence } from './repository-context.mjs'
const check = (ok, message) => { if (!ok) throw Error(message) }
const skill = readFileSync(new URL('./skills/vibe-development/SKILL.md', import.meta.url), 'utf8')
const detailSkill = readFileSync(new URL('./skills/vibe-detailed-design/SKILL.md', import.meta.url), 'utf8')
const path = (t) => 'systems/' + t.sid + '/'
const codingPrompt =
  '自主选择开发和测试工具。Git 提交、推送和 Vibe 登记分别按用户授权执行。仅登记时，直接使用本人提供的仓库和完整 SHA 整理多仓提交清单。只在明确要求登记时调用 submit。绑定仓库请提供实际 bindingId。多仓多笔按仓库分组一次登记，清单须含已绑定仓库的真实提交，受管模式须含首个绑定仓库。不要拆分、遗漏或虚构提交。可在授权范围核对实际提交，缺少必要信息时再询问。无需先回填自测。'
export async function authorizeDev(t, call, home) {
  const { records } = await call(t, path(t) + 'board/requirements/' + t.num)
  const latest = (k) => records.find((r) => r.kind === k)
  const td = latest('devDesign')
  if (t.coding && t.started && !t.local && !t.pending)
    check((latest('dev')?.version ?? 0) === t.devBase, '已有新的开发记录，请核对后再继续')
  if (t.record === undefined) t.record = td?.id ?? null
  if (!t.pending) check(t.record === (td?.id ?? null), '开发设计已更新，请重新进入')
  t.parent ??= td?.parent ?? latest('design')?.id
  const design = records.find((r) => r.kind === 'design' && r.id === t.parent)
  const req = records.find((r) => r.kind === 'req' && r.id === design?.parent)
  check(design && req, '请先提交对应方案')
  if (t.coding) {
    check(td, '请先提交开发设计')
    const previous = latest('dev')
    t.previousDev = previous?.parent === td.id ? previous : undefined
    Object.assign(t, {
      oldParent: td.parent, designRow: design, reqRow: req,
      number: t.system.code + '-' + String(t.num).padStart(4, '0'),
      base: td.version, devBase: t.devBase ?? latest('dev')?.version ?? 0,
      latestReq: latest('req').version, latestDesign: latest('design').version,
    })
    return
  }
  const scope = await call(t, path(t) + 'development-session?useRepositories=1')
  check(!t.scope || scope.scope === t.scope.scope, '开发仓库已变化')
  if (!t.scope) {
    t.repositories = await repositoryContext({...t,scope},home)
    Object.assign(t, {
      scope,
      oldParent: td?.parent,
      designRow: design,
      reqRow: req,
      number: t.system.code + '-' + String(t.num).padStart(4, '0'),
      base: td?.version ?? 0,
      devBase: latest('dev')?.version ?? 0,
      latestReq: latest('req').version,
      latestDesign: latest('design').version,
    })
  }
}
export async function loadDev(t, call, preview) {
  async function load(id, kind) {
    const { content } = await call(t, path(t) + 'board/records/' + id)
    const doc = {type:'blocknote', version:1, blocks:template(kind, content)}
    return { content, object: { ...(content.title ? {title:content.title}:{}), doc }, text: preview({ title: content.title, doc }) }
  }
  const req = await load(t.reqRow.id, 'req')
  const design = await load(t.parent, 'design')
  const td = t.record && (await load(t.record, 'devDesign'))
  t.title = req.content.title
  if (t.coding) {
    // Managed 22 checks the saved design baseline, not the post-coding HEAD.
    const trace = td?.content.developmentSession
    if (trace?.sha) t.designBaseline = {scope:trace.scope,sha:trace.sha,...(trace.commits && {commits:trace.commits})}
    t.document = td?.text
    t.documentObject = td?.object
    t.ready = !!td
    t.info = { 编号:t.number, 系统:t.system.name, 需求全文:req.object, 方案全文:design.object, 版本:t.base }
    if (t.previousDev) {
      const {id,version} = t.previousDev
      const {content} = await call(t, path(t) + 'board/records/' + id)
      t.info.上次登记 = {id,version,changes:content.changes,self:content.self,notes:content.notes,
        git:content.git,repositories:content.repositories,说明:'同一设计下的历史登记，仅供核对，以当前任务及实际 Git 为准。'}
    }
    return
  }
  t.document = td?.text
  t.documentObject = td?.object
  t.ready = !!td
  t.info = {
    编号: t.number,
    系统: t.system.name,
    需求版本: t.reqRow.version,
    最新需求: t.latestReq,
    需求: req.text,
    需求全文: req.object,
    方案版本: t.designRow.version,
    最新方案: t.latestDesign,
    方案: design.text,
    方案全文: design.object,
  }
}
// Preserve the reviewed text. Only convert structurally unambiguous Markdown blocks.
export function developmentDocument(text) {
  const lines = text.split('\n'),
    blocks = []
  const inline = (text) => (text ? [{ type: 'text', text, styles: {} }] : [])
  const cells = (line) =>
    line
      .trim()
      .slice(1, -1)
      .split(/(?<!\\)\|/)
      .map((x) => x.trim().replaceAll('\\|', '|'))
  const row = (line) => /^\s*\|.*\|\s*$/.test(line)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line.trim()) continue
    if (/^\x60{3}[\w+-]*$/.test(line)) {
      const end = lines.indexOf('\x60\x60\x60', i + 1)
      if (end > i) {
        blocks.push({
          type: 'codeBlock',
          props: { language: line.slice(3) || 'text' },
          content: inline(lines.slice(i + 1, end).join('\n')),
        })
        i = end
        continue
      }
    }
    if (row(line) && row(lines[i + 1]) && cells(lines[i + 1]).every((x) => /^:?-{2,}:?$/.test(x))) {
      let end = i + 2
      while (row(lines[end])) end++
      const rows = [cells(line), ...lines.slice(i + 2, end).map(cells)]
      if (
        rows.length >= 2 &&
        rows.length <= 500 &&
        rows[0].length <= 40 &&
        rows.every((r) => r.length === rows[0].length)
      ) {
        blocks.push({
          type: 'table',
          content: {
            type: 'tableContent',
            headerRows: 1,
            rows: rows.map((r) => ({
              cells: r.map((v) => ({ type: 'tableCell', props: {}, content: inline(v) })),
            })),
          },
        })
        i = end - 1
        continue
      }
    }
    const heading = /^#{1,6} /.test(line)
    blocks.push({
      type: heading ? 'heading' : 'paragraph',
      ...(heading ? { props: { level: 2 } } : {}),
      content: inline(line.replace(/^#{1,6} /, '')),
    })
  }
  return { doc: { type: 'blocknote', version: 1, blocks } }
}
// The reviewed text is derived from the same rich document that will be saved.
export function prepareDevelopmentDocument(args) {
  if (args.doc === undefined) {
    check(typeof args.design === 'string' && args.design.trim() && args.design.length <= 120000,
      '请传入完整开发设计')
    return {document:developmentDocument(args.design), text:args.design}
  }
  check(args.design === undefined && args.doc?.type === 'blocknote' && args.doc.version === 1 &&
    Array.isArray(args.doc.blocks) && args.doc.blocks.length && Buffer.byteLength(JSON.stringify(args.doc)) < 510 * 1024,
    '请传入完整 BlockNote 开发设计文档')
  const plain = segments => (segments ?? []).map(part =>
    typeof part.text === 'string' ? part.text : plain(part.content)).join('')
  const lines = []
  function visit(blocks) {
    for (const block of blocks) {
      if (block.type === 'table') {
        for (const row of block.content.rows) lines.push('| ' + row.cells.map(cell=>plain(cell.content)).join(' | ')+' |')
      } else if (block.type === 'image' || block.type === 'file') {
        lines.push('附件：'+(block.props?.name ?? block.props?.caption ?? ''))
      } else if (block.type === 'codeBlock') {
        lines.push('```'+(block.props?.language ?? ''),plain(block.content),'```')
      } else {
        const text=plain(block.content)
        lines.push((block.type === 'heading' ? '#'.repeat(block.props?.level ?? 2)+' ' : '')+text)
      }
      if (block.children?.length) visit(block.children)
    }
  }
  visit(args.doc.blocks)
  return {document:{doc:structuredClone(args.doc)}, text:lines.join('\n')}
}
export function registerDev(ctx, { tasks, resume, authorize, refreshDocument, call, commit, home, messagesOf }) {
  const str = { type: 'string' }
  ctx.tools.register({
    name: 'vibe_dev',
    timeoutMs: 600000,
    description:
      '仅限已绑定的开发会话。普通对话用 vibe_connect 的 action=develop 转交。context 读取业务资料、授权仓库及本机路径。DSH 自主选择仓库，使用原生工具搜索、计划、编辑和测试。design 生成开发设计，save 提交设计。test 可选回填自测，submit 登记实际仓库及提交清单。',
    parameters: {
      type: 'object',
      required: ['action'],
      additionalProperties: false,
      properties: {
          ...mcpFields,
          part:partField,
        action: {
          type: 'string',
          enum: ['context', 'mcp', 'design', 'save', 'test', 'submit'],
        },
        changes: { type: 'string', description: '实际完成的变更说明' },
        self: { type: 'string', description: 'DSH 实际自测情况，包括失败、阻塞或未执行。不要发送敏感内容。' },
        notes: { type: 'string', description: '风险及未验证范围' },
        citations: { type: 'array', items: { type: 'object', required: ['title'], properties: { title: str, document: str, location: str, usage: str } } },
        design: { type: 'string', description: '兼容完整 Markdown 设计' },
        doc: { type:'object', description:'完整 BlockNote 开发设计文档。可按要求调整附件、样式、表格。与 design 二选一。' },
        review: {
          type: 'object',
          required: ['findings','checks','traces'],
          properties: {
            findings: { type:'array', items:{ type:'object', required:['level','lines','evidence','effect','change'], properties:{level:{type:'string',enum:['block','fix','note']}, lines:{type:'array',items:{type:'integer'}},evidence:str,effect:str,change:str} } },
            checks: { type:'array',items:{ type:'object', properties:{id:str,resolved:{type:'boolean'},reason:str} } },
            traces: { type:'array',items:{type:'object',required:['ac','input','derivation','expected','mutant'],properties:{ac:{type:'array',items:str},input:str,derivation:str,expected:str,mutant:str}} },
          },
        },
        repositories: { type:'array', items:{ type:'object', required:['name','commits'], properties:{
          name:str, url:str, bindingId:str, commits:{type:'array',items:{type:'object',required:['sha'],properties:{
            sha:str,branch:str,message:str,author:str,time:str,files:{type:'array',items:str}
          }}}
        }}, description:'实际仓库及提交清单，只列本次交付，不要把对比基线作为额外提交。每仓一组，提供准确的 bindingId、完整 SHA、分支及修改说明。' },
        sha: {type:'string',description:'旧版提交字段，请使用 repositories 提供完整提交清单。'},
      },
    },
    output: { schema: str, render: (_, text) => [{ type: 'text', text }] },
    async execute(args, exec) {
      const session = exec.agent.session,
        t = tasks.get(session.id) ?? await resume?.(exec.agent)
      if (t?.readOnly) return t.readOnly
      check(t?.development, '请先进入 Vibe 开发会话')
      check(!t.busy, '上一次开发操作尚未完成，请稍后重试')
      t.busy = true
      try {
        const { action } = args
        const n = messagesOf(session).length
        const verify = ['save','submit'].includes(action) ? submissionGuard(session, messagesOf) : null
        if (action === 'design' && !t.coding && !t.pending && !t.stageSaved)
          t.proposedAt = undefined
        try {
          await authorize(t)
        } catch(error) {
          if (error.code === 'network' || error.message === 'fetch failed') {
            throw Error((t.pending ? '此前提交结果待核实。' : '本次未发出正式提交。') + error.message)
          }
          throw error
        }
        if(t.split) {
          if(t.pending) check(action===(t.coding?'submit':'save'),'请重试原提交')
          const allowedActions=t.coding?['context','test','submit']:['context','design','save']
          check(action==='mcp' || allowedActions.includes(action),t.coding?'请另开详细设计会话修订设计':'请从工作台另开编码与自测会话')
          if(t.stageSaved) {
            if(action === 'submit' && args.repositories) check(isDeepStrictEqual(t.local?.repositories,args.repositories), '已登记其他提交，请重新进入')
            return t.stageSaved
          }
        }
        await enterStage(ctx,exec,t,call,action==='context')
        if (action === 'mcp') return await queryMcp(t,args,call)
        const cited = () => t.system.knowledgeAllowed?.[t.coding ? 'dev' : 'devDesign'] !== false && t.system.knowledgeRevision && args.citations?.length ? {revision:t.system.knowledgeRevision,citations:args.citations} : undefined
        if (action === 'context') {
          if (t.coding && !t.withoutGit) t.scope = await call(t, path(t) + 'development-session?useRepositories=1')
          t.repositories = await repositoryContext(t,home)
          const shown = presentSkill(t,exec.agent,args,t.stageContext ?? {skill:t.coding ? skill : detailSkill, skillSource:t.bundledSource})
          return JSON.stringify({
            ...t.info,
            ...(t.report && {自测草稿:t.report, 修改内容:t.changeSummary}),
            ...(t.coding && t.designBaseline && !t.withoutGit && {
              设计基线: {sha:t.designBaseline.sha, commits:t.designBaseline.commits, 说明:'仅用于对比，不计入本次新增提交。'},
            }),
            代码查询: t.withoutGit ? '本次不调查源码。' : repositoryGuidance,
            开发设计: t.proposal ?? t.document,
            开发设计全文: t.proposalDocument ?? t.documentObject,
            repositories: t.repositories ?? [],
            知识参考: knowledgePrompt(t.system, t.coding ? 'dev' : 'devDesign'),
            版本: t.base,
            技能: shown.skill, skillReused:shown.skillReused,
            ...recommendations(t),
            mcp:t.stageContext?.mcp,
            skillSource:shown.skillSource,
            说明: (t.coding && t.ready
                ? '按需参考已提交的开发设计和本轮知识依据。' + codingPrompt
                : '依据用户要求和项目约定组织完整设计，调用 design 传入完整 BlockNote doc（兼容 design 文本）。可按需调查授权源码和评审。本人明确要求提交时调用 save。'),
          })
        }
        async function save(kind, parent, base, content) {
          const knowledge = kind === 'devDesign' ? t.review?.knowledge : t.codeCitations
          t.draft ??= {
            requestId: randomUUID(),
            ...(knowledge && { knowledge }),
            kind,
            num: t.num,
            parent,
            base,
            content,
            ...(kind === 'devDesign' && {developmentSession:t.proposalTrace}),
            ...(kind === 'dev' && t.stageRun && t.designBaseline && {developmentSession:t.designBaseline}),
          }
          check(t.draft.kind === kind, '请先完成待提交操作')
          if (t.stageRun && !t.draft.stageProof) {
            try { t.draft.stageProof = await prepareStage(t,call,t.draft) }
            catch (error) {
              t.draft = null
              if (kind === 'dev') {
                t.local = null
                t.localReport = null
                if (error.message === '缺少开发会话依据')
                  throw Error('旧版受管登记要求开发设计包含仓库基线。请先核对开发设计，未登记。')
              }
              throw error
            }
          }
          try { verify() } catch (error) {
            if (!t.pending) { t.draft = null; t.local = null; t.localReport = null }
            throw error
          }
          t.recovering = !!t.pending
          t.pending = true
          t.persist?.()
          const result = await commit(t)
          if (result?.error) {
            if (result.submissionState === 'rejected' || (result.status >= 400 && result.status < 500 && result.submissionState !== 'unknown')) {
              t.pending = false
              t.draft = null
              if (kind === 'dev') { t.local = null; t.localReport = null }
            }
            if (kind === 'dev' && !t.pending && result.error === '开发会话提交与编码目标仓库不符')
              throw Error('未登记。旧版受管清单须包含首个绑定仓库的真实提交。请保留真实仓库和提交，不要改填其他仓库。')
            if (kind === 'dev' && !t.pending && !content.sha && result.status === 400 && result.error.includes('（sha）'))
              throw Error('未登记。旧版清单至少需要一笔已绑定仓库的提交，请核对 bindingId 和完整 SHA。不要自动拆分或省略提交。')
            throw Error(
              (t.local ? '提交清单已保留，登记未确认。' : '') +
                result.error,
            )
          }
          check(Number.isSafeInteger(result?.id) && result.id > 0 && result.num === t.num &&
            result.version === base + 1, '提交回执未知，请在原会话重试')
          t.pending = false
          t.draft = null
          return result
        }
        if (action === 'save') {
          check(!t.multipart && (!t.proposal || t.proposedAt !== undefined), '请先完成开发设计整稿')
          if (!t.proposal && t.ready) return '已提交开发设计 V' + t.base
          check(t.proposal && !t.multipart, '请先完成开发设计整稿')
          if (t.stageRun && !t.proposalTrace && !t.pending) {
            t.repositories = await repositoryContext(t,home)
            t.proposalTrace = sessionEvidence(t)
            check(t.proposalTrace, '当前服务端要求受管开发设计附完整仓库版本。请核对缺失的本机路径，草稿已保留，无需修改这些仓库。')
          }
          const row = await save('devDesign', t.parent, t.base, t.proposalDocument ?? developmentDocument(t.proposal))
          t.record = row.id
          t.base = row.version
          t.ready = true
          t.review = null
          t.document = t.proposal
          t.documentObject = t.proposalDocument ?? developmentDocument(t.proposal)
          t.proposal = null
          t.proposalDocument = null
          return t.stageSaved=t.number+' 已提交开发设计 V'+t.base+'。请从工作台另开编码与自测会话。'
        }
        if (action === 'submit') {
          check(t.coding && t.ready, '请在编码与自测阶段登记已有提交')
          if (!t.local) {
            check(args.repositories?.length, '请提供实际仓库及提交清单')
            check(args.changes?.trim() || t.changeSummary, '请提供实际修改内容')
            const fields = registrationFields(t.system,args.repositories,args.changes?.trim() || t.changeSummary,!!t.stageRun,t.designBaseline)
            t.local = {...fields, repositories:structuredClone(args.repositories)}
            t.localReport = {

              self:args.self ?? t.report?.self ?? '',
              notes:args.notes ?? t.report?.notes ?? '',
            }
            t.codeCitations = cited() ?? t.codeCitations
          }
          if (args.repositories) check(isDeepStrictEqual(t.local.repositories,args.repositories), '待登记提交清单已变化，请重试原登记')
          const row = await save('dev', t.record, t.devBase, {
            ...t.local,
            ...t.localReport,
          })
          const total = t.local.repositories.reduce((n,r)=>n+r.commits.length,0)
          const counts = Number.isSafeInteger(row.repositoryCount) && Number.isSafeInteger(row.commitCount)
            ? '，' + row.repositoryCount + ' 个仓库，' + row.commitCount + ' 笔提交。'
            : t.local.sha ? '，' + t.local.repositories.length + ' 个仓库，' + total + ' 笔提交。' : '。提交清单已登记，数量待同步。'
          t.receipt = t.number + ' 已登记第 ' + row.version + ' 次开发，开发设计 V' + t.base + counts
          t.stageSaved=t.receipt
          return t.receipt
        }
        check(!t.pending && !t.local, '请重试原提交或打开新会话')
        if (action === 'design') {
          check(!t.coding, '请从开发设计会话修订设计')
          t.proposedAt = undefined
          const knowledge = cited()
          const assembled = assembleDraft(t,args,n)
          if (assembled.pending) return JSON.stringify(assembled)
          args = assembled.args
          const prepared = prepareDevelopmentDocument(args)
          const document = fullDraft({...t,design:true},{action:'draft',doc:prepared.document.doc})
          check(Buffer.byteLength(JSON.stringify(document)) < 510 * 1024, '开发设计正文过长，请精简')
          check(prepared.text.replace(/^#+\s*$/gm,'').trim(), '请提供有效的开发设计正文')
          prepared.document = document
          const changes = revisionSummary(t.proposalDocument ?? t.documentObject,prepared.document)
          t.ready = false
          t.review = knowledge ? { knowledge } : null
          t.proposalTrace = sessionEvidence(t)
          t.proposal = prepared.text
          t.proposalDocument = prepared.document
          t.proposedAt = n
          t.feedback = null
          return JSON.stringify({status:'draft-ready',design:t.proposal,doc:t.proposalDocument.doc,changes,...(args.review ? {review:args.review} : {})})
        }
        if (t.coding) {
          if (action === 'test') {
            t.report = { self:args.self ?? '', notes:args.notes ?? '' }
            t.changeSummary = args.changes ?? t.changeSummary
            return JSON.stringify({...t.report, 提示:codingPrompt})
          }
        }
        throw Error('未知开发操作')
      } catch(error) {
        if (['save','submit'].includes(args.action) && (error.code === 'network' || error.message === 'fetch failed')) {
          throw Error((t.pending ? '此前提交结果待核实。' : '本次未发出正式提交。') + error.message)
        }
        if (refreshDocument) return await refreshDocument(t,error)
        throw error
      } finally {
        t.busy = false
        if (!t.cancelled && !['context','mcp','verify_delivery'].includes(args.action)) t.persist?.()
      }
    },
  })
}
