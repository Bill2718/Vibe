// DSH owns the endpoint and credentials. Never mix identifiers from different connections.
function modelPair(config) {
  const { provider, model } = config ?? {}
  if (typeof provider === 'string' && provider.trim() && typeof model === 'string' && model.trim())
    return { provider, model }
}

export function hostModel(ctx, exec) {
  const agent = exec?.agent
  const selection = modelPair(agent?.session?.requestHeader?.()?.config)
    ?? modelPair(agent?.options)
    ?? modelPair(ctx.get?.('agentDefaultModel')?.currentSelection?.())
  if (!selection) throw Error('请先在 DSH 选择模型')
  return selection
}
