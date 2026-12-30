import type { AgentId, Effect, ObjectId, RunId, WorldObject } from '@traitverse/schema/index'
import type { Immutable } from '@traitverse/schema/boundary'
import type { UncertaintyKind, UncertaintySettings } from '@traitverse/schema/uncertainty'

const presets = {
  low: { probability: 0.025, severity: 0.25, durationTicks: 120, cooldownTicks: 300 },
  moderate: { probability: 0.08, severity: 0.5, durationTicks: 180, cooldownTicks: 180 },
  high: { probability: 0.2, severity: 0.75, durationTicks: 240, cooldownTicks: 90 },
}

type Settings = Immutable<UncertaintySettings>
type WorldEffect = Extract<Effect, { op: 'setObjectActive' }>
type FocusEffect = Extract<Effect, { op: 'changeStat' }> & { stat: 'focus' }
export interface Separation {
  readonly agentId: AgentId
  readonly from: WorldObject['position']
  readonly to: WorldObject['position']
}

export interface UncertaintyEvent {
  readonly runId: RunId
  readonly tick: number
  readonly sequence: number
  readonly startTick: number
  readonly expiresAt: number
  readonly agentId: AgentId
  readonly target: ObjectId
  readonly kind: UncertaintyKind
  readonly category: 'environmental' | 'personal' | 'shared'
  /** Recipients of a stat change. Environmental effects target only the object. */
  readonly recipients: readonly AgentId[]
  readonly separations: readonly Separation[]
  readonly severity: number
  readonly probability: number
  readonly draw: number
  readonly phase: 'started' | 'expired' | 'superseded' | 'ended'
  readonly effect: WorldEffect | FocusEffect | null
}

export function classify(object: WorldObject): UncertaintyKind | null {
  switch (object.kind) {
    case 'gate': return object.active && !object.actionIds.length ? 'temporaryRoute' : null
    case 'wall': return object.active && !object.actionIds.length ? 'obstacleVariation' : null
    case 'resource': return object.active ? 'minorSetback' : 'resourceChange'
    case 'checkpoint': return 'discovery'
    case 'puzzle': return !object.active ? 'interactionOpportunity' : null
    case 'rest': return object.active ? 'minorSetback' : 'interactionOpportunity'
    default: return null
  }
}

export interface Candidate {
  readonly object: WorldObject
  readonly kind: UncertaintyKind
  readonly agentId: AgentId
  readonly recipients: readonly AgentId[]
}

interface World {
  readonly objects: ReadonlyMap<string, WorldObject>
  candidates(round: number): Candidate[]
  draw(id: AgentId): number
  commit(effect: WorldEffect): { object: WorldObject; separations: Separation[] }
  changeFocus(ids: readonly AgentId[], effect: FocusEffect): void
}

interface Active {
  start: UncertaintyEvent
  applied: WorldObject | null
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

  private finish(tick: number, phase: 'expired' | 'superseded' | 'ended', effect: UncertaintyEvent['effect'],
    separations: Separation[] = []) {
    const event = { ...this.active!.start, tick, sequence: ++this.sequence, phase, effect, separations }
    this.active = null
    return event
  }

  // Called after actions, before the next tick. Never undo an authored write.
  settle(tick: number, objects: World['objects'], ended: boolean) {
    if (!this.active) return null
    const { applied } = this.active
    if (applied && objects.get(applied.id) !== applied) return this.finish(tick, 'superseded', null)
    return ended ? this.finish(tick, 'ended', null) : null
  }

  advance(tick: number, decisionInterval: number, world: World): UncertaintyEvent | null {
    const settings = this.settings
    if (settings.mode === 'disabled' || !this.variability) return null
    const policy = settings.mode === 'custom' ? settings : presets[settings.mode]
    if (!policy.severity) return null
    if (this.active) {
      const { applied, start } = this.active
      if (applied && world.objects.get(applied.id) !== applied) return this.finish(tick, 'superseded', null)
      if (tick < start.expiresAt) return null
      if (applied) {
        const effect = { op: 'setObjectActive', objectId: applied.id, value: !applied.active } as const
        const { separations } = world.commit(effect)
        return this.finish(tick, 'expired', effect, separations)
      }
      if (start.effect?.op !== 'changeStat') throw new Error('Missing focus effect')
      const effect = { ...start.effect, delta: -start.effect.delta }
      world.changeFocus(start.recipients, effect)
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
    const { object, kind, agentId, recipients } = candidate
    const duration = Math.ceil(policy.durationTicks * policy.severity)
    const expiresAt = tick + (kind === 'minorSetback' ? Math.min(duration, 60) : duration)
    const category = recipients.length === 0 ? 'environmental' : recipients.length === 1 ? 'personal' : 'shared'
    let applied: WorldObject | null = null
    let effect: WorldEffect | FocusEffect
    if (category === 'environmental') {
      effect = { op: 'setObjectActive', objectId: object.id, value: !object.active }
      applied = world.commit(effect).object
    } else {
      // Quantized deltas are exactly reversible from the neutral focus baseline.
      const magnitude = Math.ceil(policy.severity * 24) / 256
      effect = { op: 'changeStat', stat: 'focus', delta: kind === 'minorSetback' ? -magnitude : magnitude }
      world.changeFocus(recipients, effect)
    }
    const start: UncertaintyEvent = {
      runId: this.runId, sequence: ++this.sequence, tick, startTick: tick, expiresAt, agentId,
      target: `object:${object.id}`, kind, category, recipients, separations: [], phase: 'started',
      severity: policy.severity, probability, draw, effect,
    }
    this.nextTick = expiresAt + policy.cooldownTicks
    this.active = { start, applied }
    return start
  }
}
