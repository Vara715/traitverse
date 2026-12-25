import { overlapsObject } from './geometry'
import type { ActorState, InteractionWorldState, WorldObjectState } from './types'

// V1 persists action IDs and object bindings across configuration parsing and replay.
// These two opt-in families carry the additional commit-time checks through that boundary.
export const teamSwitchPrefix = 'team-switch--'
const passagePrefix = 'timed-passage--'

export interface PassageWindow {
  periodTicks: number
  openTicks: number
}

function validWindow({ periodTicks, openTicks }: PassageWindow) {
  return Number.isSafeInteger(periodTicks) && Number.isSafeInteger(openTicks) &&
    openTicks > 0 && openTicks <= periodTicks
}

export function timedPassageId(name: string, window: PassageWindow) {
  if (!validWindow(window)) throw new RangeError('Expected 0 < openTicks <= periodTicks')
  return passagePrefix + window.periodTicks + '--' + window.openTicks + '--' + name
}

export function passageWindow(id: string): PassageWindow | null {
  if (!id.startsWith(passagePrefix)) return null
  const match = /^timed-passage--(\d+)--(\d+)--[a-z][a-z0-9_-]*$/.exec(id)
  // A malformed reserved ID has an empty window.
  return { periodTicks: Number(match?.[1]), openTicks: Number(match?.[2]) }
}

export function passageIsOpen(window: PassageWindow, tick: number) {
  return validWindow(window) && Number.isSafeInteger(tick) && tick >= 0 &&
    tick % window.periodTicks < window.openTicks
}

type Circle = Pick<ActorState, 'position' | 'radius'>
type Plate = Pick<WorldObjectState, 'position' | 'width' | 'height' | 'kind' | 'actionIds'>

/** Bind one action ID to exactly two switches. Either participant can activate it. */
export function occupiesTeamSwitch(actionId: string, actor: Circle, partners: readonly Circle[], objects: readonly Plate[]) {
  const plates = objects.filter(object => object.kind === 'switch' && object.actionIds.includes(actionId))
  if (plates.length !== 2) return false
  return plates.some((plate, i) => overlapsObject(actor.position, actor.radius, plate) &&
    partners.some(partner => overlapsObject(partner.position, partner.radius, plates[1 - i]!)))
}

export function puzzleGuardFailure(actionId: string, actor: ActorState, world: InteractionWorldState,
  target: WorldObjectState | null, authoritative: boolean): string | null {
  const window = passageWindow(actionId)
  if (window && (!passageIsOpen(window, world.tick) || !target || !overlapsObject(actor.position, actor.radius, target))) {
    return 'Timed passage requires contact during its open window'
  }
  if (actionId.startsWith(teamSwitchPrefix)) {
    if (!authoritative || target?.kind !== 'switch') return 'Team switch requires a current switch contact'
    const participant = world.actors.find(a => a.agentId === actor.agentId && a.status === 'active')
    if (!participant || !overlapsObject(participant.position, participant.radius, target)) return 'Activator is off the switch'
    const partners = world.actors.filter(a => a.agentId !== participant.agentId &&
      a.status === 'active' && a.teamId === participant.teamId)
    if (!occupiesTeamSwitch(actionId, participant, partners, world.objects)) return 'Both switches require simultaneous occupancy'
  }
  return null
}
