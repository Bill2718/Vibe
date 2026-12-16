// Match named decimal inputs in baseline records. Display-only approximations are ignored.
export function precisionFindings(lines, basis) {
  const inputs = [...basis.matchAll(/"([a-zA-Z_]\w*)"\s*:\s*(-?\d+\.\d{8,})(?=\s*[,}])/g)]
  if (!inputs.length) return []
  const findings = []
  for (const [i,line] of lines.entries()) {
    if (/^\s*(?:#|```|~~~)/.test(line)) continue
    const flagged = new Set()
    for (const [,key,raw] of line.matchAll(/\b(\w+)\s*=\s*(-?\d+\.\d+)(?![\d.eE])/g)) {
      const digits = raw.split('.')[1].length
      if (digits > 100 || flagged.has(key)) continue
      const possibilities = new Set(inputs.filter(([,name,v])=>name===key &&
        (v.startsWith(raw) || Number(v).toFixed(digits)===raw)).map(m=>m[2]))
      if (possibilities.size!==1 || possibilities.has(raw)) continue
      const [exact]=possibilities
      if (Number(exact)===Number(raw)) continue
      flagged.add(key)
      findings.push({source:'precision',key,level:'fix',lines:[i+1],evidence:key+'='+raw+' 与基线 '+exact+' 不同',
        effect:'输入舍入可能改变断言结果',change:'使用 '+key+'='+exact+' 并重算该行的中间量和预期，注明容差。'})
    }
  }
  return findings
}
