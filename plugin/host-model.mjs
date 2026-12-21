// Use the model already selected by the DSH session or its default for legacy standalone tools.
export function hostModel(ctx, exec) {
  const active = exec?.agent?.session?.requestHeader?.()?.config ?? exec?.agent?.options
  const selection = active?.provider && active?.model ? active : ctx.get?.('agentDefaultModel')?.currentSelection?.()
  if (!selection?.provider || !selection?.model) throw Error('请先在 DSH 选择模型')
  return {
    provider: selection.provider,
    model: selection.model,
  }
}
