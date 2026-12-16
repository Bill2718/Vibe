// A narrow check for simple JS calls. Never evaluate source or model output.
const requireFact = (ok, msg) => { if (!ok) throw Error('源码复核未完成：'+msg) }
const numeric = s => /^-?\d+(?:\.\d+)?$/.test(s)
const split = s => s.trim() ? s.split(',').map(t=>t.trim()) : []
const identifier = /^\w+(?:\.\w+)*$/

export function derive(checks, basis) {
  requireFact(Array.isArray(checks) && checks.length <= 10 && JSON.stringify(checks).length <= 40000,'检查范围无效')
  return checks.map(({sha,ac,scope,parameter,chain})=>{
    requireFact(/^[a-f0-9]{40}$/.test(sha) && basis.includes(sha) && /^AC-\d+$/.test(ac) &&
      basis.includes(ac) && typeof scope==='string' && scope.trim() && /^\w+$/.test(parameter) &&
      Array.isArray(chain) && chain.length>=2,'缺少对应基线、验收项或调用链')
    let previous, bindings=new Map()
    const path=[]
    for (const {call,file,start,code} of chain) {
      const name=call.split('.').at(-1)
      const signature=code.match(/^\s*function (\w+)\(([^()]*)\)\s*\{/)
      requireFact(identifier.test(call) && signature?.[1]===name && Number.isInteger(start) && start>0 && file,'函数定义不匹配')
      requireFact(!/['"`]|\/\*|\/\//.test(code),'含字符串或注释的调用链需单独核对')
      const params=split(signature[2]).map(p=>p.split(/\s*=\s*/))
      requireFact(params.every(p=>/^\w+$/.test(p[0]) && p.length<=2),'复杂形参需人工核对')
      let args=[]
      if(previous){
        const needle=call.replaceAll('.', '\\.')
        const calls=[...previous.matchAll(new RegExp('(?<![\\w.])'+needle+'\\s*\\(([^()]*)\\)','g'))]
        requireFact(calls.length && calls.length===previous.match(new RegExp('(?<![\\w.])'+needle+'\\s*\\(','g'))?.length,'调用缺失或存在嵌套实参')
        args=calls.map(m=>split(m[1]))
        requireFact(args.every(row=>row.every(s=>/^[\w. +\-*/]+$/.test(s))),'复杂实参需人工核对')
      }
      const next=new Map()
      for(const [i,[key,fallback]] of params.entries()){
        const values=args.map(row=>row[i]===undefined ? fallback : numeric(row[i]) ? row[i] : bindings.get(row[i]))
        if(values.length && numeric(values[0]) && values.every(v=>v===values[0])) next.set(key,values[0])
      }
      const body=code.slice(signature[0].length)
      for (const key of next.keys()) {
        const reassigned = new RegExp('\\b'+key+'\\s*(?:[+*/%-]?=(?!=)|\\+\\+|--)')
        requireFact(!reassigned.test(body),'传递参数被重新赋值')
      }
      bindings=next
      path.push({file,start,call,bindings:Object.fromEntries(bindings)})
      previous=code
    }
    const value=bindings.get(parameter)
    requireFact(value!==undefined,'实参不唯一或不能静态确定')
    requireFact(new RegExp('\\b'+parameter+'\\b').test(previous.slice(previous.indexOf('{')+1)),'末端函数未使用参数')
    const fields=[...previous.matchAll(/\.(\w+)\s*\+\s*(\w+)\b/g)].filter(m=>m[2]===parameter).map(m=>m[1])
    const alternatives=[...new Set([...basis.matchAll(/\.(\w+)\s*\+\s*(\d+(?:\.\d+)?)\b/g)]
      .filter(m=>fields.includes(m[1]) && Number(m[2])!==Number(value)).map(m=>m[2]))]
    const marker=path.at(-1).call+'('+parameter+'='+value+')'
    return {ac,scope,path,marker,fields,alternatives}
  })
}

export function sourceFindings(lines, facts) {
  return facts.flatMap(({ac,scope,marker,alternatives,path})=>{
    const conflicts=[]
    let anchor
    for(const [i,line] of lines.entries()){
      if(/^\s*(?:#|```|~~~|$)/.test(line))continue
      if(line.includes(ac))anchor=i+1
      if(line.split(/[。；\n]/).some(part=>part.includes(scope) &&
        [...part.matchAll(/\+\s*(\d+(?:\.\d+)?)\b/g)].some(m=>alternatives.includes(m[1])))) conflicts.push(i+1)
    }
    const cited=lines.some(line=>line.includes(marker) && line.includes(ac))
    if(!conflicts.length && cited)return []
    requireFact(anchor,'缺少可定位的 '+ac)
    const targets=conflicts.length ? conflicts : [anchor]
    return targets.map(line=>({source:'source',key:ac+marker,level:'fix',lines:[line],
      evidence:ac+' '+scope+' '+path.map(x=>x.file+':'+x.start+' '+x.call).join(' → ')+'，实际参数 '+marker,
      effect:conflicts.length?'同名字段的其他偏移量混入当前判定':'缺少可追溯的参数依据',
      change:'在此行保留 '+ac+' 并逐字写入 '+marker+'，按调用链复算正反例，移除其他路径的偏移量，不要复述错误公式。'}))
  })
}
