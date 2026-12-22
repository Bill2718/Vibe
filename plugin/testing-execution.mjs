// The test owner may choose any authorized test environment.
export function testDirectoryError() {}

// DSH owns tool discovery, execution and approval. Keep the Vibe business
// tools bound to their original task, including when the agent changes phase.
export function usesHostTools(task) {
  return task && !task.trial && ((task.testing && !task.planOnly) ||
    (task.development && (!task.split || task.coding)))
}

export function hostToolAllowed(task, name) {
  return usesHostTools(task) && !task.cancelled && !task.local && !task.pending &&
    !task.stageSaved && (!task.development || !!task.plan) &&
    typeof name === 'string' && !name.startsWith('vibe_') && !name.startsWith('weknora_')
}
