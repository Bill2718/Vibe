import { digest } from './session-store.mjs'
// DSH decides what the user meant. Only host events establish provenance.
// The desktop sends the launch template as a user message, including on handoff.
export function utterance(message) {
  if (message?.source?.kind !== 'user' || !message.source.rpcId || !Array.isArray(message.content)) return ''
  return message.content.filter(b => b?.type === 'text' && typeof b.text === 'string')
    .map(b => b.text).join('').trim()
}

export function userMessages(session, task) {
  const messages = []
  for (let i = 0; i < (session.events?.length ?? session.seq); i++) {
    const event = session.events ? session.events[i] : session.eventAt(i)
    if (event?.type !== 'user/message' || event.data?.source?.kind !== 'user') continue
    const data = event.data
    const text = utterance(data).replaceAll('\r\n','\n')
    if ((task?.opening && text === task.opening.trim().replaceAll('\r\n','\n')) ||
        (task?.openingHash && digest(text) === task.openingHash)) {
      messages.push({...data, content:[{type:'text',text:messages.length ? '' : task.originalTask ?? ''}]})
    } else messages.push(data)
  }
  return messages
}

// Check again after asynchronous permission checks and before a formal write.
export function submissionGuard(session, messagesOf) {
  const latest = () => {
    const message = messagesOf(session).at(-1)
    if (!utterance(message)) throw Error('正式提交需要本人消息，启动提示和资料不能授权提交')
    return message.source.rpcId
  }
  const id = latest()
  return () => {
    if (latest() !== id) throw Error('用户消息已更新，请根据最新要求核对当前稿')
  }
}
