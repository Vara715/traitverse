import type { RunRecord } from '@traitverse/analytics/types'

export function pairedOutcomes(baseline: readonly RunRecord[], variant: readonly RunRecord[], agentId: string) {
  const key = (row: RunRecord) => JSON.stringify([row.scenario.id, row.seed, row.rotation,
    row.startAssignments.map(a => [a.templateId, a.position.x, a.position.y])])
  const other = new Map(variant.map(row => [key(row), row]))
  let pairs = 0
  let baseFinishes = 0
  let testFinishes = 0
  let tickDelta = 0
  let matchedFinishes = 0
  for (const row of baseline) {
    const match = other.get(key(row))
    if (!row.terminal || !match?.terminal || row.partial || match.partial ||
        row.cancelled || row.failed || match.cancelled || match.failed) continue
    const before = row.agents.find(a => a.agentId === agentId)
    const after = match.agents.find(a => a.agentId === agentId)
    if (!before || !after) continue
    pairs++
    if (before.finishTick !== null) baseFinishes++
    if (after.finishTick !== null) testFinishes++
    if (before.finishTick !== null && after.finishTick !== null) {
      tickDelta += after.finishTick - before.finishTick
      matchedFinishes++
    }
  }
  return { pairs, baseFinishes, testFinishes, matchedFinishes, meanTickDelta: matchedFinishes ? tickDelta / matchedFinishes : null }
}
