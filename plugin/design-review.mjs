import { precisionFindings } from './precision.mjs'
import { sourceFindings } from './source-review.mjs'
import { Script } from 'node:vm'

// Compile self-contained JS examples without running any model-generated code.
// Pseudocode, modules and snippets needing an enclosing function are out of scope.
function syntaxFindings(lines) {
  const findings = []
  let example
  for (const [index, slot] of lines.entries()) {
    if (!example) {
      if (/^\s*```(?:js|javascript)\s*$/i.test(slot)) example = []
    } else if (/^\s*```\s*$/.test(slot)) {
      const source = example.map(row => row.text).join('\n')
      try {
        new Script(source, { filename: 'example.js' })
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error
        const location = Number(error.stack?.match(/^example\.js:(\d+)/)?.[1])
        const line = example[location - 1]?.line
        if (line && editable(lines[line-1]) && !/Illegal (return|break|continue)|outside a module|await is only valid|Unexpected end of input/.test(error.message)) {
          findings.push({ level: 'fix', lines: [line], evidence: 'JS 语法解析失败：' + error.message,
            effect: '该示例无法按 JavaScript 解析', change: '改为语法有效、符合原契约的代码，同步对应表述。不要省略表达式或使用可选链赋值。' })
        }
      }
      example = undefined
    } else {
      for (const row of slot.split('\n')) example.push({ line: index+1, text: row })
    }
  }
  return findings
}

// A line slot keeps its id even when a correction appends rows to it.
const text = value => typeof value === 'string' && value.trim().length > 0
const editable = line => text(line) && !/^\s*(?:#|\x60{3}|~~~|\|[\s:|-]+\|\s*$)/.test(line)
const check = (ok, reason) => { if (!ok) throw Error('技术设计评审无效：' + reason) }
const ids = body => new Set(body.match(/\b(?:AC|T|D)-\d+\b/g) ?? [])

export function designSession(draft, sourceFacts = [], basisText = '') {
  const lines = draft.split('\n')
  const seen = new Set([draft])
  let serial = 0
  let pending = []
  let edits = []
  const design = () => lines.join('\n')
  const editableLines = () => lines.flatMap((line, i) => editable(line) ? [i + 1] : [])
  const numbered = () => lines.map((line, i) => (i + 1) + ': ' + line.replaceAll('\n', '\n    ')).join('\n')
  const payload = basis => ({ basis, artifact: numbered(), ...(pending.length ? { pending, edits } : {}) })

  function revisionInput(basis) {
    const allowed = new Set(pending.flatMap(issue => issue.lines))
    return {
      basis, pending, context: design(),
      editable: [...allowed].sort((a,b) => a-b).map(line => ({line, text: lines[line-1]})),
    }
  }

  function review({ findings, checks, traces }, requiredAC) {
    if (requiredAC) {
      check(Array.isArray(traces) && traces.length > 0, '缺少业务用例推演')
      const covered = new Set()
      for (const trace of traces) {
        check(Array.isArray(trace?.ac) && trace.ac.every(text) &&
          [trace.input, trace.derivation, trace.expected, trace.mutant].every(text), '用例推演不完整')
        check(trace.expected.trim() !== trace.mutant.trim(), '错误实现与预期没有区分')
        for (const ac of trace.ac) covered.add(ac)
      }
      check(requiredAC.every(ac => covered.has(ac)), '用例推演遗漏验收项')
    }
    check(Array.isArray(findings) && Array.isArray(checks), '缺少问题或核销清单')
    check(checks.length === pending.length, '未逐项复核')
    const open = []
    for (const issue of pending) {
      const verdict = checks.find(row => row.id === issue.id)
      check(typeof verdict?.resolved === 'boolean' && text(verdict.reason), '缺少原问题结论')
      if (!verdict.resolved) open.push({ ...issue, retry: verdict.reason })
    }
    const notes = []
    for (const { level, lines: listed, evidence, effect, change } of findings) {
      check(['block','fix','note'].includes(level) && [evidence,effect,change].every(text), '分级或依据不完整')
      check(Array.isArray(listed) && listed.every(n => Number.isInteger(n) && n > 0 && n <= lines.length), '行号越界')
      // A review may cite a heading or whitespace as context. Do not grant edits there.
      const targets = [...new Set(listed)].filter(n => level === 'note' || editable(lines[n-1]))
      const issue = { id: 'R' + ++serial, level, lines: targets, evidence, effect, change }
      if (level === 'note') {
        notes.push(issue)
        continue
      }
      check(targets.length > 0, '无可修改位置，请指定可编辑的正文行，不能只标记标题、空行或围栏')
      check(targets.length <= 8, '单项问题超过 8 个修改位置，请按根因分组并标明各自的正文行')
      check(!pending.length || edits.some(edit => targets.includes(edit.line)), '新增问题未指向本轮改动')
      open.push(issue)
    }
    // The reviewer cannot close a diagnostic that is still reproducible.
    const diagnostics = [...syntaxFindings(lines), ...sourceFindings(lines, sourceFacts), ...precisionFindings(lines, basisText)]
    for (const diagnostic of diagnostics) {
      const same = issue => issue.source === (diagnostic.source ?? 'parser') && issue.key === diagnostic.key && issue.lines[0] === diagnostic.lines[0]
      if (open.some(same)) continue
      const previous = pending.find(same)
      if (previous) {
        const check = checks.find(item => item.id === previous.id)
        check.resolved = false
        check.reason = diagnostic.evidence
      }
      open.push({ source: 'parser', ...diagnostic, id: previous?.id ?? 'R' + ++serial })
    }
    pending = open
    return { checks, corrections: open, advisories: notes, ...(requiredAC ? { traces } : {}) }
  }

  function revise(changes) {
    check(Array.isArray(changes), '修订格式错误')
    const allowed = new Set(pending.flatMap(issue => issue.lines))
    const next = [...lines]
    const delta = []
    for (const { line, text: replacement } of changes) {
      check(allowed.delete(line) && text(replacement), '重复、越界或空替换')
      const before = lines[line - 1]
      if (before === replacement) continue
      check(replacement.split(/\r?\n/).every(row => !/^\s*(?:#\s|#{2,6}\s|\x60{3}|~~~)/.test(row)), '不得改动章节或围栏')
      next[line - 1] = replacement
      delta.push({ line, before, after: replacement })
    }
    const updated = next.join('\n')
    const remaining = ids(updated)
    check([...ids(design())].every(id => remaining.has(id)), '丢失验收或任务编号')
    if (!delta.length || seen.has(updated)) return false
    seen.add(updated)
    edits = delta
    for (const row of delta) lines[row.line - 1] = row.after
    return true
  }
  return { design, payload, editableLines, revisionInput, review, revise }
}
