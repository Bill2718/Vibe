// DSH owns execution. Only the available Vibe record actions differ by client.
export function testingActions(planOnly) {
  return planOnly ? ['context', 'mcp', 'plan'] : ['context', 'mcp', 'plan', 'report', 'submit']
}
