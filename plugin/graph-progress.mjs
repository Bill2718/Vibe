// Only fixed labels and numeric counters cross the desktop bridge. Never forward
// Git output, model messages, tool arguments, leases or workspace paths.
const gitLabels = {
  'Receiving objects': '接收对象', 'Resolving deltas': '合并差异',
  'Updating files': '写入文件', 'Checking out files': '检出文件',
  'Counting objects': '统计对象', 'Compressing objects': '压缩对象',
  'Filtering content': '过滤文件',
}

export function gitProgress(report) {
  let partial = ''
  return chunk => {
    const lines = (partial + chunk).split(/[\r\n]/)
    partial = lines.pop().slice(-512)
    for (const line of lines) {
      const match = /^(?:remote: )?([A-Za-z ]+):\s*(\d{1,3})%\s*\((\d+)\/(\d+)\)/.exec(line)
      if (!match || !Object.hasOwn(gitLabels, match[1]) || +match[2] > 100 || +match[3] > +match[4] ||
          !Number.isSafeInteger(+match[4]) || !+match[4]) continue
      const transfer = /, (\d+(?:\.\d+)? (?:bytes|[KMG]iB)) \| (\d+(?:\.\d+)? (?:bytes|[KMG]iB)\/s)/.exec(line)
      report({ label: gitLabels[match[1]], size: transfer?.[1], speed: transfer?.[2], percent: +match[2], count: +match[3], total: +match[4] })
    }
  }
}

const stages = {
  prepare: '准备建库环境', sync: '下载代码', checkout: '检出代码', analysis: '分析代码结构',
  domain: '生成业务图谱', validate: '校验图谱', upload: '上传并发布',
}
const tools = {
  read: '正在读取文件', glob: '正在查找文件', grep: '正在搜索代码', edit: '正在编辑分析产物',
  bash: '正在运行命令', write: '正在写入文件', skill: '正在加载技能', subagent: '正在启动子任务',
  wait_agent: '等待子任务完成', todo_write: '正在更新分析计划',
}
const events = {
  'turn/start': '原生会话已启动', 'step/start': '等待模型响应', 'assistant/message': '收到模型回复',
  'tool/call': '正在执行分析工具', 'tool/result': '分析工具已返回', 'turn/end': '模型本轮结束',
}

// Renewal follows useful work, never the lease heartbeat or repeated polling.
export function buildDeadline(data, minutes = Number(process.env.VIBE_GRAPH_MAX_MINUTES)) {
  const limit = Number.isInteger(minutes) && minutes >= 90 && minutes <= 1440 ? minutes : 480
  data.cap = data.start + limit * 60000
  const controller = new AbortController()
  const check = (now = Date.now()) => {
    const window = data.stage === 'sync' || data.stage === 'checkout' ? 30 : 45
    data.deadline = Math.min(data.cap, data.progressAt + window * 60000)
    if (now >= data.deadline) controller.abort(new DOMException('建库超时', 'TimeoutError'))
  }
  check(data.start)
  return { signal: controller.signal, check }
}

export function trackBuild({ system, job, model }, now = Date.now) {
  const start = now()
  const data = {
    id: job.id, sid: system.id, name: system.name || system.code || '系统 ' + system.id,
    trigger: job.trigger, model: model?.model, start, progressAt: start, last: start, contact: start,
    status: 'running', steps: Object.entries(stages).map(([id, label]) => ({ id, label })),
    repos: job.repos?.length || 1, commands: [], events: [], tools: 0, replies: 0,
  }
  let current
  const samples = []
  let transfer
  function advance() { data.progressAt = now() }
  function activity(text, kind = text) {
    if (data.end) return
    data.last = now()
    if (data.events[0]?.kind === kind) data.events.shift()
    data.events.unshift({ time: data.last, text, kind })
    data.events.length = Math.min(data.events.length, 40)
  }
  function stage(id) {
    if (data.end || current?.id === id) return
    if (current) current.end = now()
    current = data.steps.find(step => step.id === id)
    current.start = now()
    data.stage = id
    advance()
    delete data.git
    activity(current.label)
  }
  let sequence = 0, taskId = 0
  function begin(text, info = {}) {
    const row = { text, time: now(), stage: data.stage, seq: ++sequence, ...info }
    data.commands.unshift(row)
    if (data.commands.length > 30) {
      // Keep the outer native session visible while many short tools run.
      const done = data.commands.findLastIndex(item => item.end != null)
      if (done >= 0) data.commands.splice(done, 1)
    }
    if (row.task) {
      data.tasks ??= []
      data.tasks.unshift(row)
      if (data.tasks.length > 30) {
        const old = data.tasks.findLastIndex(item => item.end != null)
        if (old >= 0) data.tasks.splice(old, 1)
      }
      activity(row.text + ' · 已启动')
    }
    data.last = row.time
    return (outcome, code) => {
      if (row.end || data.end) return
      row.end = data.last = now()
      row.outcome = outcome
      if (Number.isInteger(code)) row.code = code
      if (row.task) {
        if (outcome === 'ok') advance()
        activity(row.text + ' · ' + ({ ok:'已完成', error:'失败', stopped:'已停止' }[outcome] || '结束状态未知'))
      }
      for (const list of [data.commands, data.tasks]) {
        if (list?.length > 30) list.splice(list.findLastIndex(item => item.end != null), 1)
      }
    }
  }
  begin.nextTask = () => ++taskId
  stage('prepare')
  return {
    data, activity, stage, begin,
    inventory(total) {
      data.files = total
      advance()
      activity('扫描完成 · ' + total + ' 个文件')
    },
    plan(total, batches, files, done) {
      data.files = total
      data.batch = { total, batches, files, done, reused: done }
      advance()
      activity((done ? '已复用 ' + done + ' 批，' : '') + '共 ' + batches + ' 批 · ' + total + ' 个文件')
    },
    batchStart(size) {
      const b = data.batch
      b.size = size
      b.start = now()
      activity('正在分析第 ' + (b.done + 1) + ' / ' + b.batches + ' 批 · ' + size + ' 个文件')
    },
    batchDone(size) {
      const b = data.batch
      samples.push({ size, time: Math.max(1, now() - b.start) })
      if (samples.length > 6) samples.shift()
      b.files += size
      b.done++
      b.size = 0
      if (samples.length >= 2) {
        b.eta = now() + Math.round((b.total - b.files) * samples.reduce((n,s) => n + s.time, 0) /
          samples.reduce((n,s) => n + s.size, 0))
      }
      advance()
      activity('第 ' + b.done + ' 批已校验 · 累计 ' + b.files + ' 个文件')
    },
    async trace(text, invoke) {
      const finish = begin(text)
      try {
        const result = await invoke()
        finish('ok')
        return result
      } catch (error) {
        finish('error', error.status ?? error.code)
        throw error
      }
    },
    contact(ok) {
      if (data.end) return
      if (ok) data.contact = now()
      data.disconnected = !ok
    },
    repository(index) {
      data.repo = index
      delete data.git
      activity('开始下载仓库 ' + index + ' / ' + data.repos)
    },
    git(progress) {
      if (data.git?.label !== progress.label || progress.count > data.git.count || progress.size !== data.git?.size) advance()
      if (!data.git || data.git.label !== progress.label || data.git.total !== progress.total || progress.count < data.git.count)
        transfer = { time: now(), count: progress.count }
      const elapsed = now() - transfer.time
      if (elapsed >= 3000 && progress.count > transfer.count && progress.count < progress.total)
        progress.eta = now() + elapsed * (progress.total - progress.count) / (progress.count - transfer.count)
      data.git = progress
      activity(progress.label + ' ' + progress.count + ' / ' + progress.total, 'git-' + progress.label)
    },
    event(type, name) {
      if (type === 'tool/start') return activity((Object.hasOwn(tools, name) ? tools[name] : '正在调用工具') + ' · ' + name)
      if (type === 'tool/call') return
      if (!Object.hasOwn(events, type)) return
      if (type === 'tool/result' || type === 'assistant/message') advance()
      if (type === 'tool/result') data.tools++
      if (type === 'assistant/message') data.replies++
      activity(events[type])
    },
    finish(status, message) {
      if (data.end) return
      activity(message)
      for (const row of data.commands) if (!row.end) {
        row.end = now()
        row.outcome = 'stopped'
      }
      data.status = status
      data.message = message
      current.end = data.end = now()
    },
  }
}
