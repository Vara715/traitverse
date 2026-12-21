import type { DecisionRecord } from '@traitverse/schema/runtime'
import type { ActionKind } from '../actions/registry'
import type { DimensionVector } from '../personality/types'
import { clamp } from '../physics/movement'

type Scored = Extract<DecisionRecord['alternatives'][number], { feasible: true }>
export type RejectionReason = Extract<DecisionRecord['alternatives'][number], { feasible: false }>['reason']
export const SWITCH_MARGIN = 0.025

export interface UtilityInputs {
  kind: ActionKind
  dimensions: DimensionVector
  progress: number
  information: number
  confidence: number
  congestion: number
  experience: number
  failures: number
  energyCost: number
  durationTicks: number
  draw: number
}
const affinity = {
  explore: 'curiosity', navigate: 'planning', collect: 'resourceEfficiency', inspect: 'learningRate',
  rest: 'selfControl', wait: 'emotionalStability', replan: 'adaptability',
} as const

export function scoreAction(actionId: string, i: UtilityInputs): Scored {
  const factors = {
    progress: 0.55 * i.progress,
    personality: 0.1 * i.dimensions[affinity[i.kind]],
    learned: 0.07 * i.experience,
    social: 0 - 0.06 * i.congestion,
    information: 0.18 * i.information,
    cost: 0 - 0.12 * (0.8 * i.energyCost + 0.2 * Math.min(1, i.durationTicks / 30)),
    uncertainty: 0 - 0.10 * (1 - i.confidence),
    repeatedFailure: 0 - 0.18 * Math.min(1, i.failures / 3),
    noise: 0.008 * (2 * i.draw - 1),
  }
  return { actionId, feasible: true, factors, utility: clamp(Object.values(factors).reduce((a, b) => a + b, 0), 0, 1) }
}

export function selectAction(alternatives: DecisionRecord['alternatives'], incumbent: string | null) {
  let best: Scored | undefined
  let previous: Scored | undefined
  for (const option of alternatives) {
    if (!option.feasible) continue
    if (!best || option.utility > best.utility) best = option
    if (option.actionId === incumbent) previous = option
  }
  return previous && best && best.utility - previous.utility <= SWITCH_MARGIN ? previous.actionId : best?.actionId ?? null
}
