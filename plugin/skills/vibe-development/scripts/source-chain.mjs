// Local, read-only collection by the project session. Never invoked by the model tool.
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

export function collect(repo, sha, specs) {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw Error('需要完整 Git SHA')
  return specs.map(({ ac, scope, parameter, chain }) => ({
    sha, ac, scope, parameter,
    chain: chain.map(({file, call}) => {
      if (!/^[\w./-]+\.[cm]?js$/.test(file) || file.includes('..') || file.startsWith('/') ||
          !/^\w+(?:\.\w+)*$/.test(call)) throw Error('仅支持明确的相对路径与命名函数')
      const rows = execFileSync('git',['show',sha+':'+file],{cwd:repo,encoding:'utf8'}).split('\n')
      const name = call.split('.').at(-1)
      const hits = rows.flatMap((row,i)=>row.trimStart().startsWith('function '+name+'(')?[i]:[])
      if (hits.length !== 1) throw Error('函数缺失或不唯一：'+call)
      const i=hits[0], end=rows.indexOf(rows[i].match(/^\s*/)[0]+'}',i+1)
      if (end<0 || end-i>80) throw Error('请人工核对函数范围：'+call)
      return {file,call,start:i+1,code:rows.slice(i,end+1).join('\n')}
    })
  }))
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [repo,sha,specs]=process.argv.slice(2)
  console.log(JSON.stringify(collect(repo,sha,JSON.parse(specs)),null,2))
}
