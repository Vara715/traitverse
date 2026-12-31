import { FeatureEventSchema, LIMITS, V3_LIMITS, V3_VERSION, resolveV3Options } from '@traitverse/schema/index'
import type {
  AgentId, Configuration, DecisionExplanation, DecisionRecord, FeatureAgentView, FeatureChange,
  FeatureEvent, FeatureSnapshot, ResolvedV3Options, RunId, SocialKnowledge, TransientState,
} from '@traitverse/schema/index'
import type { Immutable } from '@traitverse/schema/boundary'
import type { DecisionModifiers } from '../decision/intelligence'
import { applyInternalStateEvent, createInternalStateRuntime, stepInternalStateDecay,
  toFeatureStateChange, toTransientState } from '../internal-states'
import type { InternalStateRuntime, InternalStateValues, ApplyEventResult } from '../internal-states'
import type { EmergenceProvenanceRecord, RecordLearningEpisodeResult } from '../learning'
import { computeEffectiveDimensionsFromTraits } from '../personality/formula'
import { clamp } from '../physics/movement'
import { sampleUncertainty } from '../uncertainty/world'
import { snapshotActionStats } from '../learning/action-stats'
import { resolveEffectiveTraits } from '../personality/config'
import type { SocialRuntimeState } from '../social/types'
import type { Actor } from './model'
import { DECISION_INTERVAL } from './decisions'

// Trusted, synchronous feature modules only. Each receives a projection, never Run or a mutable actor.
// The lead calls the appropriate port at its phase and owns applying validated proposals.
type Inputs = {
  uncertainty: { stream: 'perception' | 'choice' | 'execution' | 'world'; draw: number }
  traits: { traits: NonNullable<FeatureAgentView['traits']> }
  transientStates: { state: TransientState; elapsedTicks: number }
  learning: { actionId: string; reward: number; previousValue: number }
  evolution: { traitId: string; intensity: number; evidenceCount: number }
  socialKnowledge: { report: SocialKnowledge }
  worldActions: { actionId: string; target: `object:${string}`; draw: number }
  explanations: { decision: DecisionRecord }
  tournament: { tournamentId: string; round: number }
}
type Outputs = {
  uncertainty: 'uncertaintySampled'
  traits: 'traitChanged'
  transientStates: 'stateChanged'
  learning: 'actionLearned'
  evolution: 'traitChanged'
  socialKnowledge: 'knowledgeReceived'
  worldActions: 'worldAction'
  explanations: 'decisionExplained'
  tournament: 'roundCompleted'
}
export interface FeatureContext {
  readonly runId: RunId
  readonly tick: number
  readonly agentId: AgentId
  readonly options: ResolvedV3Options
}
type FeaturePort<K extends keyof Inputs> = (context: FeatureContext, input: Immutable<Inputs[K]>) =>
  Extract<FeatureChange, { type: Outputs[K] }> | null
export type FeaturePorts = { readonly [K in keyof Inputs]: FeaturePort<K> }

export function explainDecision(decision: Immutable<DecisionRecord>): DecisionExplanation {
  const selected = decision.alternatives.find(option => option.actionId === decision.selected)
  return {
    selected: selected?.feasible
      ? { actionId: selected.actionId, utility: selected.utility, factors: { ...selected.factors },
        ...(selected.influences ? { influences: { ...selected.influences } } : {}) } : null,
    alternativesConsidered: decision.alternatives.length,
    observedSubjects: decision.observations.slice(0, V3_LIMITS.evidence).map(o => o.subject),
  }
}

const explain: FeaturePorts['explanations'] = (_context, input) => ({
  type: 'decisionExplained', explanation: explainDecision(input.decision),
})

export function transientState(actor: Actor, tick: number): TransientState {
  const frustration = actor.lastFailure
    ? Math.max(0, 1 - (tick - actor.lastFailure.tick) / (DECISION_INTERVAL * 8)) : 0
  return { ...actor.stats, frustration, commitment: actor.remaining ? 1 : 0.5 }
}

export class RunFeatures {
  readonly options: ResolvedV3Options
  private readonly runId: RunId
  private readonly roster: ReadonlySet<string>
  private readonly history: FeatureEvent[] = []
  private sequence = 0
  private readonly applyTraitChanges: boolean
  private readonly states = new Map<AgentId, InternalStateRuntime>()
  readonly learningEnabled: boolean
  readonly intelligenceEnabled: boolean

  private constructor(runId: RunId, options: ResolvedV3Options, config: Configuration) {
    this.roster = new Set(config.characters.map(c => `agent:${c.id}`))
    this.runId = runId
    this.options = options
    this.learningEnabled = options.experiments.learning && options.learning.rate > 0
    this.applyTraitChanges = this.learningEnabled || config.runtime?.adaptive === true || options.experiments.evolution
    const { perceptionNoise, choiceNoise, executionFailure, environmentVariability, world } = options.uncertainty
    const hasNoise = perceptionNoise > 0 || choiceNoise > 0 || executionFailure > 0 ||
      (environmentVariability > 0 && world?.mode !== 'disabled')
    this.intelligenceEnabled = this.learningEnabled || options.experiments.traits || (options.experiments.uncertainty && hasNoise) ||
      (options.experiments.transientStates && options.transientStates.maxChange > 0)
  }

  static create(config: Configuration, runId: RunId) {
    if (!config.runtime?.v3) return null
    const options = resolveV3Options(config.runtime.v3)
    if (options.tournament?.previous?.sourceRunId === runId) throw new Error('Tournament requires a fresh run ID')
    return options.enabled ? new RunFeatures(runId, options, config) : null
  }

  // Called in deterministic phase/actor order. Never record on snapshot reads.
  invoke<K extends keyof FeaturePorts>(key: K, port: FeaturePort<K>, tick: number, agentId: AgentId,
    input: Immutable<Inputs[K]>): Extract<FeatureChange, { type: Outputs[K] }> | null {
    if (!this.options.experiments[key]) return null
    if (!this.roster.has(agentId) || tick < (this.history.at(-1)?.tick ?? 0)) {
      throw new Error('Feature update requires a roster member and an ordered tick')
    }
    const change = port({ runId: this.runId, tick, agentId, options: this.options }, input)
    if (!change) return null
    this.record(tick, agentId, change)
    return change
  }

  record(tick: number, agentId: AgentId, change: FeatureChange) {
    if (!this.roster.has(agentId) || tick < (this.history.at(-1)?.tick ?? 0)) {
      throw new Error('Feature update requires a roster member and an ordered tick')
    }
    const entry = FeatureEventSchema.parse({ runId: this.runId, tick, agentId, sequence: this.sequence + 1, change })
    this.sequence++
    this.history.push(entry)
    if (this.history.length > this.options.explanations.history) this.history.shift()
  }

  initialize(actors: readonly Actor[]) {
    const { maxChange, recoveryTicks } = this.options.transientStates
    if (!this.options.experiments.transientStates || !maxChange) return
    const halfLife = Math.min(100_000, recoveryTicks)
    for (const actor of actors) {
      if (this.options.experiments.traits) this.applyWeights(actor)
      this.states.set(actor.id, createInternalStateRuntime({
        runId: this.runId, agentId: actor.id, dimensions: actor.dimensions,
        config: { maxStepDelta: Math.min(0.5, maxChange), decayHalfLives: {
          confidence: halfLife, morale: halfLife, frustration: halfLife, focus: halfLife,
          mentalFatigue: halfLife, perceivedUrgency: halfLife, goalCommitment: halfLife,
        } },
      }))
    }
  }

  private update({ runtime, result }: ApplyEventResult) {
    this.states.set(runtime.agentId, runtime)
    for (const signal of result.signals) {
      const change = toFeatureStateChange(signal)
      if (change) this.record(result.tick, runtime.agentId, change)
    }
  }

  decay(tick: number, limit: number | null) {
    for (const state of this.states.values()) {
      if (tick === 1 && limit !== null) {
        this.update(applyInternalStateEvent(state, { eventId: 'deadline', tick, kind: 'deadline',
          source: 'timer', remainingTicks: limit - tick, totalWindowTicks: Math.min(limit, 120) }))
      } else this.update(stepInternalStateDecay(state, tick))
    }
  }

  emergence(actor: Actor, transitions: readonly EmergenceProvenanceRecord[]) {
    if (!this.applyTraitChanges || !this.options.experiments.traits) return
    for (const entry of transitions) {
      this.record(entry.tick, actor.id, { type: 'traitChanged', traitId: entry.traitId,
        before: clamp(entry.nextIntensity - entry.delta, 0, 1), after: entry.nextIntensity, cause: 'emergence' })
    }
  }

  feedback(actor: Actor, result: RecordLearningEpisodeResult) {
    const { episode, actionUpdate } = result
    const { tick, actionId, kind, outcome, tags, sequence } = episode
    if (this.learningEnabled && actionUpdate && actionId) {
      this.record(tick, actor.id, { type: 'actionLearned', actionId,
        reward: actionUpdate.clampedReward, value: actionUpdate.nextValue })
    }
    if (this.applyTraitChanges && this.options.experiments.traits) {
      for (const drift of result.traitDriftOutcomes) {
        if (drift.applied) this.record(tick, actor.id, { type: 'traitChanged', traitId: drift.traitId,
          before: drift.previousIntensity, after: drift.nextIntensity, cause: 'drift' })
      }
      this.emergence(actor, result.emergenceTransitions)
    }
    const state = this.states.get(actor.id)
    if (!state) return
    const base = { eventId: 'episode-' + sequence, tick, actionId, subjectId: episode.subjectId,
      source: kind === 'social' ? 'social' as const : kind === 'milestone' ? 'objective' as const : 'self' as const }
    if (outcome === 'failure') {
      this.update(applyInternalStateEvent(state, { ...base, kind: 'failure', magnitude: episode.salience }))
    } else if (kind === 'rest' || tags.includes('recovery')) {
      this.update(applyInternalStateEvent(state, { ...base, kind: 'recovery', magnitude: 1,
        recoveryKind: kind === 'rest' ? 'rest' : 'replan' }))
    } else if (kind === 'actionOutcome' && actor.lastAction?.handler === 'wait') {
      this.update(applyInternalStateEvent(state, { ...base, kind: 'inactivity',
        elapsedTicks: actor.lastAction.durationTicks, intentional: true }))
    } else if (kind === 'discovery') {
      this.update(applyInternalStateEvent(state, { ...base, kind: 'discovery', magnitude: episode.salience }))
    } else if (outcome === 'success') {
      this.update(applyInternalStateEvent(state, { ...base, kind: 'success', magnitude: episode.reward,
        isMilestone: kind === 'milestone', isCooperative: tags.includes('cooperative') }))
    }
  }

  // Authored stats and reversible world effects remain owned by the rules engine.
  private values(actor: Actor): InternalStateValues | undefined {
    const values = this.states.get(actor.id)?.values
    if (!values) return undefined
    return { ...values, focus: clamp(values.focus + (actor.stats.focus - 0.5), 0, 1),
      morale: clamp(values.morale + (actor.stats.morale - 0.5), 0, 1),
      confidence: clamp(values.confidence + (actor.stats.confidence - 0.5), 0, 1) }
  }

  private traits(actor: Actor) {
    const { runtimeConfig, traitChanges } = actor.learning
    const weights = this.options.experiments.traits ? this.options.traits : []
    const values = this.options.experiments.traits && !this.applyTraitChanges
      ? actor.personalityConfig.assignments.map(t => ({ traitId: t.traitId, effectiveIntensity: t.intensity }))
      : resolveEffectiveTraits(runtimeConfig, traitChanges)
    return values.slice(0, LIMITS.traits).map(t => {
      const weight = weights.find(row => row.traitId === t.traitId)?.weight ?? 0
      return { traitId: t.traitId, intensity: clamp(t.effectiveIntensity * (1 + weight), 0, 1) }
    })
  }

  private applyWeights(actor: Actor) {
    actor.dimensions = computeEffectiveDimensionsFromTraits({ assignments: this.traits(actor),
      catalog: actor.learning.runtimeConfig.catalog }).values
  }

  private draw(actor: Actor, tick: number, stream: 'perception' | 'choice' | 'execution') {
    const draw = actor.streams.get(stream).next()
    this.invoke('uncertainty', sampleUncertainty, tick, actor.id, { stream, draw })
    return draw
  }

  sightScale(actor: Actor, tick: number) {
    const strength = this.options.uncertainty.perceptionNoise
    return this.options.experiments.uncertainty && strength
      ? 1 - strength * this.draw(actor, tick, 'perception') : 1
  }

  fails(actor: Actor, tick: number, actionId: string) {
    const probability = this.options.uncertainty.executionFailure
    if (!this.options.experiments.uncertainty || !probability) return false
    const draw = this.draw(actor, tick, 'execution')
    if (draw >= probability) return false
    this.record(tick, actor.id, { type: 'executionFailed', actionId, probability, draw })
    return true
  }

  modifiers(actor: Actor, tick: number): DecisionModifiers | undefined {
    const { traits, uncertainty } = this.options.experiments
    const state = this.values(actor)
    if (!this.intelligenceEnabled) return undefined
    if (traits) this.applyWeights(actor)
    const strength = uncertainty ? this.options.uncertainty.choiceNoise : 0
    return { traits, state, energy: actor.stats.energy,
      choiceNoise: () => strength ? 0.15 * strength * (2 * this.draw(actor, tick, 'choice') - 1) : 0 }
  }

  decision(decision: DecisionRecord) {
    this.invoke('explanations', explain, decision.tick, decision.agentId, { decision })
  }

  snapshot(tick: number, actors: readonly Actor[], social: SocialRuntimeState): FeatureSnapshot {
    const flags = this.options.experiments
    const agents = actors.map(actor => {
      const view: FeatureAgentView = { agentId: actor.id }
      if (flags.transientStates) {
        const values = this.values(actor)
        view.transientStates = values ? toTransientState(values, actor.stats.energy) : transientState(actor, tick)
        if (values) view.strain = { mentalFatigue: values.mentalFatigue, perceivedUrgency: values.perceivedUrgency }
      }
      if (flags.traits || flags.evolution || (flags.tournament && this.options.tournament?.carryTraits)) {
        view.traits = this.traits(actor)
      }
      if (flags.learning || (flags.tournament && this.options.tournament?.carryLearning)) {
        view.learning = snapshotActionStats(actor.learning.actionStats, tick).aggregates.slice(0, LIMITS.actions)
          .map(a => ({ actionId: a.actionId, value: a.estimatedValue, confidence: 1 - a.uncertainty, samples: a.totalCount }))
      }
      if (flags.socialKnowledge) {
        const reports = social.sharedMemory.provenanceByAgent.get(actor.id) ?? []
        const { ttlTicks, maxHops } = this.options.socialKnowledge
        view.knowledge = reports.filter(r => r.applied && r.hops <= maxHops && tick - r.observedTick <= ttlTicks)
          .slice(-V3_LIMITS.knowledge).map(r => ({
            subject: r.subject, from: r.directFrom, observedTick: r.observedTick, receivedTick: r.deliveredTick,
            confidence: r.scaledConfidence, hops: r.hops,
          }))
      }
      return view
    })
    return { version: V3_VERSION, agents, history: this.history.slice() }
  }
}
