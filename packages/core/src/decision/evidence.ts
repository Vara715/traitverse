import type { AgentId } from '@traitverse/schema/shared'
import type { WorldObject } from '@traitverse/schema/content'
import type { ActorStats } from '../interactions/types'
import type { Point } from '../physics/movement'
import type { UtilityInputs } from './utility'

/** Companion to the bounded V1 decision record, sampled before execution. */
export interface DecisionEvidence {
  tick: number
  agentId: AgentId
  position: Point
  radius: number
  stats: ActorStats
  incumbent: string | null
  remainingTicks: number
  proposed: string | null
  lastFailure: { tick: number; actionId: string; reason: string } | null
  knownObjects: readonly WorldObject[]
  options: {
    id: string
    targetId: string | null
    destination: Point | null
    cooldownUntil: number
    continuing: boolean
    inputs: UtilityInputs | null
  }[]
}
