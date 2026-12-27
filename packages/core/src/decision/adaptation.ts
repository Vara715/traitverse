import type { AgentId, Observation, WorldObject } from '@traitverse/schema/index'
import type { RegisteredAction } from '../actions/registry'
import type { SocialActionEntry } from '../actions/social'
import type { CapabilityValues } from '../personality/types'
import type { MessageWorldView } from '../social/types'

export function buildActionContextKey(actionId: string, energy: number, targetKind?: string | null): string {
  const bucket = energy < 0.35 ? 'low' : energy < 0.7 ? 'medium' : 'high'
  return `${actionId}|${targetKind ?? 'none'}|${bucket}`
}

// All energy in the rule language is normalized. A bigger reserve makes a
// given effort use a smaller fraction. Duration and cost share one definition
// across feasibility, scoring, planning and eventual execution.
export function tuneActions(
  registry: readonly RegisteredAction[],
  socialEntries: ReadonlyMap<string, SocialActionEntry> | undefined,
  abilities: CapabilityValues | undefined,
  known: readonly WorldObject[],
) {
  if (!abilities || (abilities.maxEnergy === 0.5 && abilities.interactionSkill === 0.5 &&
      abilities.puzzleProficiency === 0.5)) return { registry, socialEntries }

  const reserve = 0.75 + 0.5 * abilities.maxEnergy
  const social = socialEntries ? new Map(socialEntries) : undefined
  const actions = registry.map(entry => {
    const action = entry.definition
    const puzzle = action.handler === 'interact' && known.some(o => o.kind === 'puzzle' && o.actionIds.includes(action.id))
    const skill = puzzle ? abilities.puzzleProficiency : abilities.interactionSkill
    const efficiency = action.handler === 'interact' ? 0.75 + 0.5 * skill : 1
    const energyCost = Math.min(1, action.energyCost / (reserve * efficiency))
    const durationTicks = Math.min(3600, Math.max(1, Math.round(action.durationTicks / efficiency)))
    if (action.energyCost === energyCost && action.durationTicks === durationTicks) return entry
    const definition = { ...action, energyCost, durationTicks }
    const socialEntry = social?.get(action.id)
    if (socialEntry) social?.set(action.id, { ...socialEntry, definition })
    return { ...entry, definition }
  })
  return { registry: actions, socialEntries: social }
}

// Candidate generation cannot use the authoritative locations of unfamiliar
// peers. The social runtime still validates range at the moment of dispatch.
export function observedPeers(self: AgentId, world: MessageWorldView, neighbors: readonly Observation[], tick: number): MessageWorldView {
  const positions = new Map<AgentId, { x: number; y: number }>()
  const origin = world.positions.get(self)
  if (origin) positions.set(self, origin)
  for (const neighbor of neighbors) {
    if (neighbor.tick !== tick || neighbor.source.type !== 'sight' || !neighbor.subject.startsWith('agent:')) continue
    const id = neighbor.subject as AgentId
    if (world.activeAgents.has(id)) positions.set(id, neighbor.position)
  }
  return { positions, activeAgents: new Set(positions.keys()) }
}
