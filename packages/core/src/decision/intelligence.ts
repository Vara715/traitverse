import type { DecisionRecord } from '@traitverse/schema/index'
import { computeInternalStateDecisionContribution } from '../internal-states/decision'
import type { InternalStateValues } from '../internal-states/types'
import { evaluateContextualPersonality } from '../personality/interactions'
import { clamp } from '../physics/movement'
import type { UtilityInputs } from './utility'

type Feasible = Extract<DecisionRecord['alternatives'][number], { feasible: true }>

export interface DecisionModifiers {
  traits: boolean
  state: InternalStateValues | undefined
  energy: number
  choiceNoise: () => number
}

/** Only called after target, route, capability, predicate and cooldown checks.
 * Preserve the baseline score (including social readiness) and incumbent margin. */
export function adjustOffer(base: Feasible, modifiers: DecisionModifiers | undefined,
  inputs: Pick<UtilityInputs, 'kind' | 'dimensions' | 'information' | 'confidence' | 'congestion' | 'failures' | 'progress'>,
  targetKind: string | null, continuing: boolean, socialRole: 'none' | 'cooperate' | 'compete' = 'none'): Feasible {
  if (!modifiers) return base
  const { state, energy } = modifiers
  const { kind, dimensions, confidence, congestion, failures } = inputs
  const detail = modifiers.traits ? evaluateContextualPersonality({
    kind, dimensions, context: {
      novelty: inputs.information, uncertainty: 1 - confidence, congestion,
      risk: Math.max(1 - confidence, congestion), setbackPressure: Math.min(1, failures / 3),
      goalProximity: targetKind === 'goal' ? inputs.progress : 0,
      energyDeficit: 1 - energy, urgency: state?.perceivedUrgency ?? 0,
      socialRole, socialOpportunity: socialRole === 'none' ? 0 : 1,
    },
  }) : null
  const personality = detail ? 0.12 * detail.personalityAlignment : base.factors.personality
  const interactions = detail ? 0.08 * detail.interactionAlignment : 0
  const contribution = state ? computeInternalStateDecisionContribution(state, {
    actionKind: kind, actionId: base.actionId, targetKind, energy, consecutiveFailures: failures,
    isContinuing: continuing, isCooperative: socialRole === 'cooperate', hasActiveDeadline: state.perceivedUrgency > 0,
  }).total : 0
  const choice = modifiers.choiceNoise()
  const factors = { ...base.factors, personality: clamp(personality + interactions + contribution, -1, 1),
    noise: clamp(base.factors.noise + choice, -1, 1) }
  // Apply the clamp once. Some legacy social offers carry a readiness floor
  // distinct from the sum, which must survive a zero adjustment.
  const raw = Object.values(base.factors).reduce((sum, value) => sum + value, 0)
  const score = clamp(raw, 0, 1) === base.utility ? raw : base.utility
  const delta = (factors.personality - base.factors.personality) + (factors.noise - base.factors.noise)
  return { ...base, factors, utility: clamp(score + delta, 0, 1),
    influences: { personality, interactions, state: contribution, choice, learned: factors.learned } }
}
