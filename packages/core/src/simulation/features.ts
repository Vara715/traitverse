import { FeatureEventSchema, LIMITS, V3_LIMITS, V3_VERSION, resolveV3Options } from '@traitverse/schema/index'
import type {
  AgentId, Configuration, DecisionExplanation, DecisionRecord, FeatureAgentView, FeatureChange,
  FeatureEvent, FeatureSnapshot, ResolvedV3Options, RunId, SocialKnowledge, TransientState,
} from '@traitverse/schema/index'
import type { Immutable } from '@traitverse/schema/boundary'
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
      ? { actionId: selected.actionId, utility: selected.utility, factors: { ...selected.factors } } : null,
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

  private constructor(runId: RunId, options: ResolvedV3Options, config: Configuration) {
    this.roster = new Set(config.characters.map(c => `agent:${c.id}`))
    this.runId = runId
    this.options = options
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

  private record(tick: number, agentId: AgentId, change: FeatureChange) {
    const entry = FeatureEventSchema.parse({ runId: this.runId, tick, agentId, sequence: this.sequence + 1, change })
    this.sequence++
    this.history.push(entry)
    if (this.history.length > this.options.explanations.history) this.history.shift()
  }

  decision(decision: DecisionRecord) {
    this.invoke('explanations', explain, decision.tick, decision.agentId, { decision })
  }

  snapshot(tick: number, actors: readonly Actor[], social: SocialRuntimeState): FeatureSnapshot {
    const flags = this.options.experiments
    const agents = actors.map(actor => {
      const view: FeatureAgentView = { agentId: actor.id }
      if (flags.transientStates) view.transientStates = transientState(actor, tick)
      if (flags.traits || flags.evolution || (flags.tournament && this.options.tournament?.carryTraits)) {
        view.traits = resolveEffectiveTraits(actor.learning.runtimeConfig, actor.learning.traitChanges)
          .slice(0, LIMITS.traits).map(t => ({ traitId: t.traitId, intensity: t.effectiveIntensity }))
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
