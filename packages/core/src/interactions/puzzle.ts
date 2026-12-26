import type { ActionDefinition } from '@traitverse/schema/content'
import { EffectSchema, PredicateSchema } from '@traitverse/schema/rules'
import { ContentIdSchema, LIMITS, NameSchema } from '@traitverse/schema/shared'
import { overlapsObject } from './geometry'
import type { ActorState, InteractionRuleIssue, InteractionWorldState, WorldObjectState } from './types'

// V1 persists action IDs and object bindings across configuration parsing and replay.
// These two opt-in families carry the additional commit-time checks through that boundary.
export const teamSwitchPrefix = 'team-switch--'
const passagePrefix = 'timed-passage--'

export interface PassageWindow {
  periodTicks: number
  openTicks: number
}

export type TimedObjectKind = 'passage' | 'gate' | 'resource' | 'hazard'

export interface TimedObjectSpec {
  readonly objectId: string
  readonly actionId: string | null
  readonly kind: TimedObjectKind
  readonly periodTicks: number
  readonly openTicks: number
  readonly phaseOffsetTicks: number
  readonly respawnCooldownTicks: number
}

export interface TimedObjectWindow {
  readonly cycleIndex: number
  readonly cycleStartTick: number
  readonly openStartTick: number
  readonly openEndTick: number
  readonly cycleEndTick: number
  readonly isOpen: boolean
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

/** Validate a declarative timed-object schedule (bounded integer ticks, valid phase offset, safe IDs). */
export function validateTimedObjectSpec(
  spec: TimedObjectSpec,
  knownObjectIds?: ReadonlySet<string>,
  knownActionIds?: ReadonlySet<string>,
): { readonly ok: true; readonly spec: TimedObjectSpec } | { readonly ok: false; readonly issues: readonly InteractionRuleIssue[] } {
  const issues: InteractionRuleIssue[] = []
  if (!ContentIdSchema.safeParse(spec.objectId).success) {
    issues.push({ path: ['objectId'], message: `Invalid objectId '${spec.objectId}'` })
  } else if (knownObjectIds && !knownObjectIds.has(spec.objectId)) {
    issues.push({ path: ['objectId'], message: `Unknown objectId '${spec.objectId}'` })
  }
  if (spec.actionId !== null) {
    if (!ContentIdSchema.safeParse(spec.actionId).success) {
      issues.push({ path: ['actionId'], message: `Invalid actionId '${spec.actionId}'` })
    } else if (knownActionIds && !knownActionIds.has(spec.actionId)) {
      issues.push({ path: ['actionId'], message: `Unknown actionId '${spec.actionId}'` })
    }
  }
  if (spec.kind !== 'passage' && spec.kind !== 'gate' && spec.kind !== 'resource' && spec.kind !== 'hazard') {
    issues.push({ path: ['kind'], message: `Unsupported timed object kind '${String(spec.kind)}'` })
  }
  if (!Number.isSafeInteger(spec.periodTicks) || spec.periodTicks < 1 || spec.periodTicks > LIMITS.tick) {
    issues.push({ path: ['periodTicks'], message: `periodTicks must be an integer in 1..${LIMITS.tick}` })
  }
  if (!Number.isSafeInteger(spec.openTicks) || spec.openTicks < 1 || spec.openTicks > spec.periodTicks) {
    issues.push({ path: ['openTicks'], message: 'openTicks must be an integer with 1 <= openTicks <= periodTicks' })
  }
  if (!Number.isSafeInteger(spec.phaseOffsetTicks) || spec.phaseOffsetTicks < 0 ||
    (Number.isSafeInteger(spec.periodTicks) && spec.periodTicks >= 1 && spec.phaseOffsetTicks >= spec.periodTicks)) {
    issues.push({ path: ['phaseOffsetTicks'], message: 'phaseOffsetTicks must be an integer in 0..periodTicks-1' })
  }
  if (!Number.isSafeInteger(spec.respawnCooldownTicks) || spec.respawnCooldownTicks < 0 || spec.respawnCooldownTicks > LIMITS.tick) {
    issues.push({ path: ['respawnCooldownTicks'], message: `respawnCooldownTicks must be an integer in 0..${LIMITS.tick}` })
  }
  if (issues.length > 0) return { ok: false, issues }
  return { ok: true, spec }
}

/** Phase position in [0, periodTicks - 1] with deterministic offset wrapping. */
export function timedObjectPhase(spec: Pick<TimedObjectSpec, 'periodTicks' | 'phaseOffsetTicks'>, tick: number): number {
  if (!Number.isSafeInteger(spec.periodTicks) || spec.periodTicks < 1) return -1
  if (!Number.isSafeInteger(spec.phaseOffsetTicks) || spec.phaseOffsetTicks < 0 || spec.phaseOffsetTicks >= spec.periodTicks) return -1
  if (!Number.isSafeInteger(tick) || tick < 0) return -1
  return (tick + spec.phaseOffsetTicks) % spec.periodTicks
}

export function isTimedObjectOpen(
  spec: Pick<TimedObjectSpec, 'periodTicks' | 'openTicks' | 'phaseOffsetTicks'>,
  tick: number,
): boolean {
  if (!validWindow(spec)) return false
  const phase = timedObjectPhase(spec, tick)
  return phase >= 0 && phase < spec.openTicks
}

export function timedObjectWindowAt(
  spec: Pick<TimedObjectSpec, 'periodTicks' | 'openTicks' | 'phaseOffsetTicks'>,
  tick: number,
): TimedObjectWindow | null {
  if (!validWindow(spec) || !Number.isSafeInteger(tick) || tick < 0) return null
  if (!Number.isSafeInteger(spec.phaseOffsetTicks) || spec.phaseOffsetTicks < 0 || spec.phaseOffsetTicks >= spec.periodTicks) {
    return null
  }
  const shifted = tick + spec.phaseOffsetTicks
  const cycleIndex = Math.floor(shifted / spec.periodTicks)
  const cycleStartShifted = cycleIndex * spec.periodTicks
  const cycleStartTick = cycleStartShifted - spec.phaseOffsetTicks
  const openEndTick = cycleStartTick + spec.openTicks
  const cycleEndTick = cycleStartTick + spec.periodTicks
  const phase = shifted - cycleStartShifted
  return {
    cycleIndex,
    cycleStartTick,
    openStartTick: cycleStartTick,
    openEndTick,
    cycleEndTick,
    isOpen: phase < spec.openTicks,
  }
}

export function nextTimedObjectOpenTick(
  spec: Pick<TimedObjectSpec, 'periodTicks' | 'openTicks' | 'phaseOffsetTicks'>,
  fromTick: number,
): number | null {
  const win = timedObjectWindowAt(spec, fromTick)
  if (!win) return null
  if (win.isOpen) return fromTick
  return win.cycleEndTick <= LIMITS.tick ? win.cycleEndTick : null
}

/** Strict validator for authored ActionDefinition records, including timed-passage and team-switch invariants. */
export function validateActionDefinitionAuthoring(
  action: ActionDefinition,
  knownObjectIds?: ReadonlySet<string>,
  objects?: readonly Pick<WorldObjectState, 'contentId' | 'kind' | 'actionIds'>[],
): { readonly ok: true; readonly action: ActionDefinition } | { readonly ok: false; readonly issues: readonly InteractionRuleIssue[] } {
  const issues: InteractionRuleIssue[] = []
  if (!ContentIdSchema.safeParse(action.id).success) {
    issues.push({ path: ['id'], message: `Invalid action ID '${action.id}'` })
  }
  if (!NameSchema.safeParse(action.name).success) {
    issues.push({ path: ['name'], message: 'Action name must be 1–80 characters' })
  }
  if (action.handler !== 'move' && action.handler !== 'interact' && action.handler !== 'rest' && action.handler !== 'wait') {
    issues.push({ path: ['handler'], message: `Unsupported handler '${String(action.handler)}'` })
  }
  if (!Number.isInteger(action.durationTicks) || action.durationTicks < 1 || action.durationTicks > 3600) {
    issues.push({ path: ['durationTicks'], message: 'durationTicks must be an integer in 1..3600' })
  }
  if (!Number.isFinite(action.energyCost) || action.energyCost < 0 || action.energyCost > 1) {
    issues.push({ path: ['energyCost'], message: 'energyCost must be a finite number in [0, 1]' })
  }
  const predParsed = PredicateSchema.safeParse(action.precondition)
  if (!predParsed.success) {
    for (const issue of predParsed.error.issues) {
      issues.push({ path: ['precondition', ...issue.path], message: issue.message })
    }
  } else if (knownObjectIds) {
    const checkObj = (node: ReturnType<typeof PredicateSchema.parse>, path: readonly (string | number)[]): void => {
      if ('objectId' in node && !knownObjectIds.has(node.objectId)) {
        issues.push({ path: [...path, 'objectId'], message: `Unknown object '${node.objectId}'` })
      }
      if (node.op === 'not') checkObj(node.child, [...path, 'child'])
      if (node.op === 'all' || node.op === 'any') {
        node.children.forEach((child, idx) => checkObj(child, [...path, 'children', idx]))
      }
    }
    checkObj(predParsed.data, ['precondition'])
  }
  if (action.effects.length > LIMITS.effects) {
    issues.push({ path: ['effects'], message: `Effect count exceeds limit ${LIMITS.effects}` })
  } else {
    action.effects.forEach((effect, idx) => {
      const parsed = EffectSchema.safeParse(effect)
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          issues.push({ path: ['effects', idx, ...issue.path], message: issue.message })
        }
      } else if (parsed.data.op === 'setObjectActive' && knownObjectIds && !knownObjectIds.has(parsed.data.objectId)) {
        issues.push({ path: ['effects', idx, 'objectId'], message: `Unknown object '${parsed.data.objectId}'` })
      }
    })
  }
  const win = passageWindow(action.id)
  if (win !== null && !validWindow(win)) {
    issues.push({ path: ['id'], message: `Timed passage action '${action.id}' has an invalid window (expected 0 < openTicks <= periodTicks)` })
  }
  if (action.id.startsWith(teamSwitchPrefix) && objects) {
    const plates = objects.filter(o => o.kind === 'switch' && o.actionIds.includes(action.id))
    if (plates.length !== 2) {
      issues.push({ path: ['id'], message: `Team switch action '${action.id}' must be bound to exactly 2 switches (found ${plates.length})` })
    }
  }
  if (issues.length > 0) return { ok: false, issues }
  return { ok: true, action }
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
