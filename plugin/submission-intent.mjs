// DSH selects the action. Verify independent evidence of an imperative in
// the current user's text, never a tool argument or a document's approval.
const targets = {
  req: ['需求', /^(需求|需求说明书)$/],
  design: ['方案', /^(方案|设计方案)$/],
  devDesign: ['开发设计', /^(开发设计|详细设计|设计)$/],
  dev: ['开发登记', /^(代码|开发|开发记录|开发登记|交付)$/],
  test: ['测试报告', /^(系统测试报告|测试报告|测试结果|报告)$/],
}

export function requireIntent(user, kind, sameTurn = false, task = {}) {
  const [label, allowed] = targets[kind] ?? ['成果', /^$/]
  const fail = () => { throw Error('未确认本次提交目标，请用自然语言说明是否提交当前'+label+'。草稿仍保留。') }
  if (typeof user !== 'string' || !user.trim() || !targets[kind]) fail()
  const number = task.number ?? (task.num && task.system?.code ? task.system.code + '-' + String(task.num).padStart(4,'0') : '')
  const clean = user.replace(/“[^”]*”|「[^」]*」|『[^』]*』|‘[^’]*’|"[^"]*"|`[^`]*`/gs,' ')
  // Unclosed quotations, Markdown block quotes and code fences cannot be user authorization.
  if (/[“”「」『』‘’"`]/u.test(clean) || /^\s*>|^\s*[-*]\s|^\s*#{1,6}\s/m.test(clean)) fail()
  const ids = clean.match(/\b[A-Z][A-Z0-9_-]*-\d{4,}\b/gi) ?? []
  if (ids.some(id => id.toUpperCase() !== number.toUpperCase())) fail()
  const text = clean.replace(/\b[A-Z][A-Z0-9_-]*-\d{4,}\b/gi,'').replace(/\s+/g,'').replace(/[。！!]+$/,'')
  const segments = text.split(/[，,。；;！？?]+/).filter(Boolean)
  const clauses = segments.filter(s=>/提交|交上去|登记/.test(s))
  // A cancellation can revoke a submission request. Other constraints on
  // editing, code, testing and subsequent actions do not revoke it.
  if (segments.some(s => /^(?:算了|只是讨论|仅讨论|先等等|先别(?:执行|提交)|暂缓(?:执行|提交)?|撤回(?:提交)?|取消(?:提交)?|别执行|不执行|暂时不做|暂时不提交)$/.test(s))) fail()
  // Examine the clause containing the requested business action. Negation,
  // reported speech and conditional phrasing in that clause are not authority.
  if (clauses.some(s=> /(?:不要|不必|无需|不用|不能|别|不允许|禁止|暂不|先不|不)[^，。；;]{0,6}(?:提交|交上去|登记)|(?:如果|假如|假设|假定|要是|除非|是否|能否|如何|怎么|为什么|示例|例如|引用|口令|转述|有人让|文档要求|请解释|请输出|我说的是|这段话|只是举例|模拟|讨论|考虑)/.test(s))) fail()
  // A multi-clause conditional still qualifies its final action. An unrelated
  // earlier sentence (such as an acceptance criterion) does not.
  const sentence = clean.split(/[。；;！!\n]+/).find(s=>/提交|交上去|登记/.test(s)) ?? ''
  if (/(?:如果|假如|假设|假定|要是|除非)[^。]*(?:提交|交上去|登记)/.test(sentence) ||
      /(?:提交|交上去|登记)[^，,。？?]*[？?]/.test(sentence) ||
      segments.some(s=>/^(?:请)?(?:先|暂时)?(?:不要|不用|别|不必|不需要)(?:执行|操作|处理|做了?)$/.test(s))) fail()
  if (segments.some((s,i) => /(?:我没说|只是例子|只是示例|说过|说的是|他说|她说|领导说|用户说|模拟一下|假定|假定我们已经完成|假设|我考虑过|我还没决定|我不同意)$/.test(s) && clauses.includes(segments[i+1]))) fail()
  if (/[?？]/.test(clean.trim().slice(-1)) && clauses.includes(segments.at(-1))) fail()
  if (clauses.length !== 1) fail()
  let clause = clauses[0]
  if (kind === 'test') clause = clause.replace(/(?:并将|并把|并)?(?:最终|测试)?结论(?:为|是|选择|选|设为|定为|写为)?[：:]?(?:未通过|未完成|通过)/g,'')
  const mutation = /生成|起草|修改|调整|改成|改为|改完|改好|改一下|补充|修订|完善|写完|新增|删除|更新|替换|优化|修正/.test(text)
  if (mutation && !sameTurn && kind !== 'dev')
    throw Error('请先完成本轮修改后再提交，不能提交上一稿。')
  if (mutation || sameTurn) clause = clause.replace(/^.*?(?:然后|并且|并|之后|好后|完后|后|改完|改好|写完)(?=(?:请|帮我|直接|立即|马上|再)*(?:提交|交上去|登记))/, '')
  const prefix = /^(?:请|按照|保存并|麻烦|帮我|帮忙|给我|替我|正式|直接|立即|现在|马上|可以了|就|按|把|将|再|然后|并|这一次|这一版|这版|这个版本|当前版本|当前|这个|这份|本次|最终|的|刚才的|最新|已经确认的|这次|到|Vibe)*/i
  clause = clause.replace(prefix,'').replace(/(?:到|至)(?:Vibe|系统|工作台)/ig,'').replace(/(?:一下|吧|了吧)$/,'')
  // Only normalize confirmation immediately before an action. Keep the
  // original target for stage validation and reject a bare confirmation.
  clause = clause.replace(/^(?:我)?确认(?=提交|登记)/, '')
  // Bound file names, user-supplied SHA and other content cannot choose a
  // different stage. Registration of Git changes must name the registration.
  if (kind === 'dev') {
    // A local Git commit and explicit Vibe registration can share one clause.
    clause = clause.replace(/^(?:仅|只)?(?:在)?(?:本机|本地)?提交(?:本次|这次|当前)?(?:变更|代码|修改)并(?:在Vibe)?(?=登记)/i, '')
      .replace(/^在Vibe(?=登记)/i, '')
    if (/^(?:提交|代码|开发|开发记录|开发内容|开发成果|这次开发|本次开发)登记$/.test(clause)) return
    if (/^提交(?:本次|当前|这次)?(?:开发登记|开发记录|开发成果)$/.test(clause)) return
    if (!/^登记(?:本次|这次|当前)?(?:开发记录|开发成果|开发内容|开发|代码|交付|修改|变更)(?:[:：]?[0-9a-f]{40,64})?$/.test(clause)) fail()
    return
  }
  const parts = clause.split(/提交|交上去/)
  if (parts.length !== 2) fail()
  const object = parts.map(s=>s.replace(prefix,'')).join('')
  if (object && !allowed.test(object) && !/^(文档|稿件|草稿|成果)$/.test(object)) fail()
}
