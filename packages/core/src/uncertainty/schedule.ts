import type { AgentId, Effect, ObjectId, RunId, WorldObject } from '@traitverse/schema/index'
import type { Immutable } from '@traitverse/schema/boundary'
import type { UncertaintyKind, UncertaintySettings } from '@traitverse/schema/uncertainty'

const categories = {
  temporaryRoute: 'environment', resourceChange: 'environment', obstacleVariation: 'environment',
  discovery: 'opportunity', interactionOpportunity: 'opportunity', minorSetback: 'setback',
} as const satisfies Record<UncertaintyKind, string>

const presets = {
  low: { probability: 0.025, severity: 0.25, durationTicks: 120, cooldownTicks: 300 },
  moderate: { probability: 0.08, severity: 0.5, durationTicks: 180, cooldownTicks: 180 },
  high: { probability: 0.2, severity: 0.75, durationTicks: 240, cooldownTicks: 90 },
}

type Settings = Immutable<UncertaintySettings>
type WorldEffect = Extract<Effect, { op: 'setObjectActive' }>
export interface UncertaintyEvent {
  readonly runId: RunId
  readonly tick: number
  readonly sequence: number
  readonly startTick: number
  readonly expiresAt: number
  readonly agentId: AgentId
  readonly target: ObjectId
  readonly kind: UncertaintyKind
  readonly category: typeof categories[UncertaintyKind]
  readonly severity: number
  readonly probability: number
  readonly draw: number
  readonly phase: 'started' | 'expired' | 'deferred' | 'superseded' | 'ended'
  readonly effect: WorldEffect | null
}

export function classify(object: WorldObject): UncertaintyKind | null {
  switch (object.kind) {
    case 'gate': return object.active && !object.actionIds.length ? 'temporaryRoute' : null
    case 'wall': return object.active && !object.actionIds.length ? 'obstacleVariation' : null
    case 'resource': return object.active ? 'minorSetback' : 'resourceChange'
    case 'checkpoint': return !object.active ? 'discovery' : null
    case 'puzzle': return !object.active ? 'interactionOpportunity' : null
    case 'rest': return object.active ? 'minorSetback' : 'interactionOpportunity'
    default: return null
  }
}

export interface Candidate {
  readonly object: WorldObject
  readonly kind: UncertaintyKind
  readonly agentId: AgentId
}

interface World {
  readonly objects: ReadonlyMap<string, WorldObject>
  candidates(round: number): Candidate[]
  draw(id: AgentId): number
  occupied(object: WorldObject): boolean
  commit(effect: WorldEffect): WorldObject
}

interface Active {
  start: UncertaintyEvent
  applied: WorldObject
  deferred: boolean
}

/** One temporary change at a time. Identity detects consumption and remove/re-add edits,
 * even when an editor replaces the target with an identical object. */
export class UncertaintyTimeline {
  private active: Active | null = null
  private nextTick = 1
  private sequence = 0
  private readonly runId: RunId
  private readonly settings: Settings
  private readonly variability: number

  constructor(runId: RunId, settings: Settings, variability: number) {
    this.runId = runId
    this.settings = settings
    this.variability = variability
  }

  private probability({ agentId, kind }: Candidate) {
    const settings = this.settings
    if (settings.mode === 'disabled') return 0
    const base = settings.mode === 'custom' ? settings.probabilities[kind] : presets[settings.mode].probability
    const modifiers = settings.individualModifiers
    const adjustment = modifiers?.enabled
      ? modifiers.entries.find(entry => entry.agentId === agentId)?.adjustment ?? 0 : 0
    const scale = kind === 'minorSetback' ? 1 - adjustment : 1 + adjustment
    return Math.min(1, base * this.variability * scale)
  }

  private finish(tick: number, phase: 'expired' | 'superseded' | 'ended', effect: WorldEffect | null) {
    const event = { ...this.active!.start, tick, sequence: ++this.sequence, phase, effect }
    this.active = null
    return event
  }

  // Called after actions, before the next tick. Never undo an authored write.
  settle(tick: number, objects: World['objects'], ended: boolean) {
    if (!this.active) return null
    const { applied } = this.active
    if (objects.get(applied.id) !== applied) return this.finish(tick, 'superseded', null)
    return ended ? this.finish(tick, 'ended', null) : null
  }

  advance(tick: number, decisionInterval: number, world: World): UncertaintyEvent | null {
    const settings = this.settings
    if (settings.mode === 'disabled' || !this.variability) return null
    const policy = settings.mode === 'custom' ? settings : presets[settings.mode]
    if (!policy.severity) return null
    if (this.active) {
      const { applied, start } = this.active
      if (world.objects.get(applied.id) !== applied) return this.finish(tick, 'superseded', null)
      if (tick < start.expiresAt) return null
      if ((applied.kind === 'gate' || applied.kind === 'wall') && world.occupied(applied)) {
        if (this.active.deferred) return null
        this.active.deferred = true
        return { ...start, phase: 'deferred', tick, sequence: ++this.sequence, effect: null }
      }
      const effect = { op: 'setObjectActive', objectId: applied.id, value: !applied.active } as const
      world.commit(effect)
      this.nextTick = tick + policy.cooldownTicks
      return this.finish(tick, 'expired', effect)
    }
    if (tick < this.nextTick || (tick - 1) % decisionInterval !== 0) return null
    const round = (tick - 1) / decisionInterval
    const candidates = world.candidates(round).filter(c => this.probability(c) > 0)
    if (!candidates.length) return null

    // All candidates belong to one observer and are ordered by content ID.
    // Partition one uniform sample into equal target intervals, then test its
    // position within the selected interval against that target's probability.
    const sample = world.draw(candidates[0]!.agentId) * candidates.length
    const candidate = candidates[Math.floor(sample)]!
    const draw = sample - Math.floor(sample)
    const probability = this.probability(candidate)
    if (draw >= probability) return null
    const { object, kind, agentId } = candidate
    const duration = Math.ceil(policy.durationTicks * policy.severity)
    const expiresAt = tick + (kind === 'minorSetback' ? Math.min(duration, 60) : duration)
    const effect = { op: 'setObjectActive', objectId: object.id, value: !object.active } as const
    const applied = world.commit(effect)
    const start: UncertaintyEvent = {
      runId: this.runId, sequence: ++this.sequence, tick, startTick: tick, expiresAt, agentId,
      target: `object:${object.id}`, kind, category: categories[kind], phase: 'started',
      severity: policy.severity, probability, draw, effect,
    }
    this.nextTick = expiresAt + policy.cooldownTicks
    this.active = { start, applied, deferred: false }
    return start
  }
}
