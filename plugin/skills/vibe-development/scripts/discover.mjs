import ts from 'typescript'
import {execFileSync} from 'node:child_process'
import {posix} from 'node:path'
import {pathToFileURL} from 'node:url'
import {readFileSync} from 'node:fs'

// The compiler sees only approved files from the selected commit.
function snapshot(repo,sha,dirs) {
  if (!/^[a-f0-9]{40}$/.test(sha) || !Array.isArray(dirs) || !dirs.length ||
      dirs.some(d=>!/^([\w.-]+\/)*[\w.-]+$/.test(d) || d.split('/').includes('..'))) throw Error('请指定完整提交和授权目录')
  const git=(...args)=>execFileSync('git',['--literal-pathspecs',...args],{cwd:repo,encoding:'utf8',maxBuffer:8*1024*1024})
  const files=git('ls-tree','-rz','--name-only',sha,'--',...dirs).split('\0')
    .filter(f=>/\.[cm]?js$/.test(f) && !/(^|\/)(node_modules|dist|vendor)\//.test(f))
  if (!files.length || files.length>500) throw Error('请核对或缩小授权目录')
  const contents=new Map()
  let bytes=0
  for (const file of files) {
    const text=git('show',sha+':'+file)
    if ((bytes+=Buffer.byteLength(text))>16*1024*1024) throw Error('请缩小源码范围')
    contents.set('/'+file,text)
  }
  const opts={allowJs:true,checkJs:true,noLib:true,types:[],target:ts.ScriptTarget.Latest,
    module:ts.ModuleKind.ESNext,moduleResolution:ts.ModuleResolutionKind.Bundler}
  const host={
    fileExists:f=>contents.has(f), readFile:f=>contents.get(f),
    getSourceFile:(f,v)=>contents.has(f)?ts.createSourceFile(f,contents.get(f),v,true):undefined,
    getCurrentDirectory:()=> '/',getCanonicalFileName:f=>posix.normalize(f),
    getDefaultLibFileName:()=>'',useCaseSensitiveFileNames:()=>true,getNewLine:()=>'\n',writeFile:()=>{}
  }
  return ts.createProgram([...contents.keys()],opts,host)
}

function walk(node,visit) {
  if (visit(node)!==false) ts.forEachChild(node,n=>walk(n,visit))
}

export function discover(repo,sha,{dirs,proposal,ac,scope}) {
  const program=snapshot(repo,sha,dirs)
  const checker=program.getTypeChecker()
  const writes=new Map(), roots=[]
  const references=proposal.split('\n')
  function assign(node,value){
    const symbol=checker.getSymbolAtLocation(node)
    if(symbol) writes.set(symbol,writes.has(symbol)?null:value)
  }
  for(const file of program.getSourceFiles()) walk(file,n=>{
    if(ts.isVariableDeclaration(n)&&n.initializer) assign(n.name,n.initializer)
    if(ts.isBinaryExpression(n)&&ts.isAssignmentExpression(n,false)) assign(n.left,n.right)
    if(ts.isFunctionDeclaration(n)&&n.name&&n.body&&references.some(row=>
      row.includes(file.fileName.slice(1)) && row.split(/[^\w$]+/).includes(n.name.text)))roots.push(n)
  })
  function target(call) {
    const expr=call.expression
    if(ts.isPropertyAccessExpression(expr)&&ts.isIdentifier(expr.expression)){
      const symbol=checker.getSymbolAtLocation(expr.expression)
      const init=writes.get(symbol)
      if(init===null)return
      if(init){
        const type=checker.getTypeAtLocation(init)
        const member=type.getProperty(expr.name.text)
        if(!member)return
        const signatures=checker.getTypeOfSymbolAtLocation(member,init).getCallSignatures()
        return signatures.length===1 ? signatures[0].declaration : undefined
      }
    }
    return checker.getResolvedSignature(call)?.declaration
  }
  const results=new Map()
  let remaining=5000
  function follow(fn,call,chain,known) {
    if(--remaining<0)throw Error('调用图过大，请缩小范围')
    const f=fn.getSourceFile(), start=f.getLineAndCharacterOfPosition(fn.getStart()).line+1
    const file=f.fileName.slice(1)
    if(chain.length>=6||chain.some(x=>x.file===file&&x.start===start))return
    const path=[...chain,{file,call,start,code:fn.getText(f)}]
    const forwarded=new Set()
    walk(fn.body,node=>{
      if(ts.isFunctionLike(node))return false
      if(!ts.isCallExpression(node))return
      const dest=target(node)
      if(!dest||!ts.isFunctionDeclaration(dest)||!dest.body)return
      const name=node.expression.getText(f)
      if(!/^\w+(?:\.\w+)*$/.test(name)||dest.name?.text!==name.split('.').at(-1))return
      const next=new Set(), passed=[]
      for(const [i,p] of dest.parameters.entries()){
        const arg=node.arguments[i]??p.initializer
        if(arg && ts.isNumericLiteral(arg))next.add(p.name.getText())
        if(node.arguments[i] && ts.isIdentifier(arg) && known.has(arg.text)){
          next.add(p.name.getText())
          passed.push([arg.text,p.name.getText()])
        }
      }
      const used=follow(dest,name,path,next)
      for(const [source,target] of passed)if(used?.has(target))forwarded.add(source)
    })
    const used=new Set(forwarded)
    for(const parameter of known){
      if(forwarded.has(parameter)||!fn.body.getText().split(/[^\w$]+/).includes(parameter))continue
      used.add(parameter)
      const key=path.map(n=>n.file+':'+n.start).join('>')+':'+parameter
      results.set(key,{sha,ac,scope,parameter,chain:path})
    }
    return used
  }
  for(const fn of roots)follow(fn,fn.name.text,[],new Set())
  const matches=[...results.values()]
  if(!matches.length)throw Error('没有定位到可验证的数值调用链，请核对方案引用及授权范围')
  return matches
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  const [repo,sha]=process.argv.slice(2)
  console.log(JSON.stringify(discover(repo,sha,JSON.parse(readFileSync(0,'utf8'))),null,2))
}
