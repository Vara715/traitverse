import type { ActionDefinition, WorldObject } from '@traitverse/schema/content'
import type { Effect, Predicate } from '@traitverse/schema/rules'
import type { AgentId, ObjectId } from '@traitverse/schema/shared'

export type ActorStatus = 'active' | 'finished' | 'eliminated' | 'dnf'
export type StatName = 'energy' | 'morale' | 'focus' | 'confidence'
export type ComparisonOp = 'lt' | 'lte' | 'eq' | 'gte' | 'gt'

export interface Point {
  readonly x: number
  readonly y: number
}

export interface ActorStats {
  readonly energy: number
  readonly morale: number
  readonly focus: number
  readonly confidence: number
}

export interface ActorState {
  readonly agentId: AgentId
  readonly position: Point
  readonly radius: number
  readonly stats: ActorStats
  readonly status: ActorStatus
  readonly teamId: string | null
  readonly eliminatedAtTick: number | null
  readonly recoveryCount: number
}

export interface WorldObjectState {
  readonly id: ObjectId
  readonly contentId: string
  readonly kind: WorldObject['kind']
  readonly position: Point
  readonly width: number
  readonly height: number
  readonly active: boolean
  readonly actionIds: readonly string[]
}

export interface InteractionWorldState {
  readonly tick: number
  readonly actors: readonly ActorState[]
  readonly objects: readonly WorldObjectState[]
}

export interface EvaluationWorkBudget {
  readonly maxDepth: number
  readonly maxNodes: number
  readonly maxReferences: number
  readonly maxChildren: number
  readonly maxEffects: number
  readonly maxRuleBytes: number
  readonly maxRules: number
}

export interface EvaluationUsage {
  readonly depth: number
  readonly nodes: number
  readonly references: number
}

export type PredicateErrorCode =
  | 'depthLimit'
  | 'nodeLimit'
  | 'referenceLimit'
  | 'childrenLimit'
  | 'byteLimit'
  | 'unknownOp'
  | 'invalidOperand'
  | 'unsafeObject'

export interface PredicateError {
  readonly code: PredicateErrorCode
  readonly path: readonly (string | number)[]
  readonly message: string
}

export interface PredicateEvaluationResult {
  readonly ok: boolean
  readonly value: boolean
  readonly usage: EvaluationUsage
  readonly error: PredicateError | null
}

export interface ObservedWorldView {
  readonly objectIds: ReadonlySet<string>
  readonly objectActive: ReadonlyMap<string, boolean>
  readonly overlappingObjectIds: ReadonlySet<string>
}

export interface PredicateContext {
  readonly mode: 'authoritative' | 'observed'
  readonly actor: ActorState
  readonly objectsByContentId: ReadonlyMap<string, WorldObjectState>
  readonly observed: ObservedWorldView | null
}

export interface PredicateEvaluationOptions {
  readonly budget?: Partial<EvaluationWorkBudget> | undefined
  readonly shortCircuit?: boolean | undefined
}

export interface ActionEvaluationOptions {
  readonly targetObjectId?: string | null | undefined
  readonly remainingCooldownTicks?: number | undefined
  readonly observed?: ObservedWorldView | null | undefined
  readonly budget?: Partial<EvaluationWorkBudget> | undefined
  readonly mode?: 'authoritative' | 'observed' | undefined
}

export type InteractionRejectionReason =
  | 'inactiveActor'
  | 'unknownHandler'
  | 'missingTarget'
  | 'actionNotBound'
  | 'blockedGate'
  | 'blockedBarrier'
  | 'insufficientEnergy'
  | 'cooldown'
  | 'preconditionFailed'
  | 'budgetExceeded'
  | 'invalidRule'

export interface ObjectStateUpdate {
  readonly objectId: ObjectId
  readonly contentId: string
  readonly previousActive: boolean
  readonly active: boolean
}

export interface ActorStatUpdate {
  readonly agentId: AgentId
  readonly stat: StatName
  readonly previousValue: number
  readonly value: number
  readonly delta: number
}

export type InteractionEvent =
  | {
      readonly type: 'interactionApplied'
      readonly tick: number
      readonly actorId: AgentId
      readonly actionId: string
      readonly handler: ActionDefinition['handler']
      readonly targetObjectId: ObjectId | null
      readonly objectKind: WorldObject['kind'] | null
      readonly ruleId: string | null
    }
  | {
      readonly type: 'interactionRejected'
      readonly tick: number
      readonly actorId: AgentId
      readonly actionId: string
      readonly reason: InteractionRejectionReason
      readonly detail: string
    }
  | {
      readonly type: 'objectStateChanged'
      readonly tick: number
      readonly actorId: AgentId
      readonly objectId: ObjectId
      readonly contentId: string
      readonly kind: WorldObject['kind']
      readonly previousActive: boolean
      readonly active: boolean
    }
  | {
      readonly type: 'statChanged'
      readonly tick: number
      readonly actorId: AgentId
      readonly stat: StatName
      readonly previousValue: number
      readonly value: number
      readonly delta: number
    }
  | {
      readonly type: 'zoneElimination'
      readonly tick: number
      readonly actorId: AgentId
      readonly ruleId: string
      readonly reason: string
    }
  | {
      readonly type: 'zoneRecovery'
      readonly tick: number
      readonly actorId: AgentId
      readonly ruleId: string
      readonly reason: string
    }

export type InteractionOutcome =
  | {
      readonly status: 'applied'
      readonly actionId: string
      readonly handler: ActionDefinition['handler']
      readonly actorId: AgentId
      readonly targetObjectId: ObjectId | null
      readonly nextStats: ActorStats
      readonly statUpdates: readonly ActorStatUpdate[]
      readonly objectUpdates: readonly ObjectStateUpdate[]
      readonly events: readonly InteractionEvent[]
      readonly usage: EvaluationUsage
    }
  | {
      readonly status: 'rejected'
      readonly actionId: string
      readonly actorId: AgentId
      readonly reason: InteractionRejectionReason
      readonly detail: string
      readonly usage: EvaluationUsage
      readonly events: readonly InteractionEvent[]
    }

export type ZoneRuleKind = 'effect' | 'eliminate' | 'recover'

export interface InteractionRule {
  readonly id: string
  readonly name: string
  readonly kind: ZoneRuleKind
  readonly priority: number
  readonly when: Predicate
  readonly effects: readonly Effect[]
  readonly targetObjectId: string | null
  readonly reason: string
  readonly maxRecoveries: number
  readonly recoveryWindowTicks: number | null
  readonly recoveryCooldownTicks: number
}

export interface ZoneEvaluationResult {
  readonly actorStats: ReadonlyMap<AgentId, ActorStats>
  readonly objectUpdates: readonly ObjectStateUpdate[]
  readonly eliminations: readonly { readonly agentId: AgentId; readonly ruleId: string; readonly reason: string }[]
  readonly recoveries: readonly { readonly agentId: AgentId; readonly ruleId: string; readonly reason: string }[]
  readonly events: readonly InteractionEvent[]
  readonly evaluatedRules: number
  readonly skippedRules: readonly { readonly ruleId: string; readonly reason: string }[]
  readonly budgetExhausted: boolean
}

export interface InteractionRuleIssue {
  readonly path: readonly (string | number)[]
  readonly message: string
}

export type InteractionRuleValidation =
  | { readonly ok: true; readonly rule: InteractionRule }
  | { readonly ok: false; readonly issues: readonly InteractionRuleIssue[] }
