import type {
  BarrierStrategy,
  EnvironmentAction,
  EnvironmentActionKind,
  EnvironmentObject,
  EnvironmentScenario,
  ItemDefinition,
  ItemQuantity,
  PlanningBudget,
  RetentionLimits,
  ToolKind,
} from '@traitverse/schema/environment/index'
import type { AgentId } from '@traitverse/schema/shared'
import type { EnvironmentActionRegistry } from '../actions/environment/registry'
import type { AgentInventory, InventoryLedger } from '../inventory/types'
import type { MovingObstaclePose, WindowStatus, WorldObjectRegistry } from '../objects/types'
import type { Point } from '../physics/movement'
import type { NamedStreams } from '../random/named'
import type { Stats } from '../world/rules'
import type { SearchResult } from '../planning/search'

export interface EnvironmentAgent {
  readonly id: AgentId
  readonly name: string
  readonly teamId: string | null
  position: Point
  velocity: Point
  readonly radius: number
  stats: Stats
  status: 'active' | 'finished' | 'eliminated' | 'dnf'
  inventory: AgentInventory
  clues: Set<string>
  cooldowns: Map<string, number>
  failures: Map<string, number>
  inspected: Set<string>
  streams: NamedStreams
  readonly personality: Readonly<Record<string, number>>
  lastActionId: string | null
  lastFailureTick: number | null
}

export interface EnvironmentEvent {
  readonly sequence: number
  readonly tick: number
  readonly type:
    | 'actionApplied'
    | 'actionPartial'
    | 'actionFailed'
    | 'actionRejected'
    | 'itemTransferred'
    | 'itemExpired'
    | 'passageChanged'
    | 'obstacleYielded'
    | 'obstacleSeparated'
    | 'coopActivated'
    | 'coopReleased'
    | 'puzzleAdvanced'
    | 'puzzleReset'
    | 'constructionAdvanced'
    | 'constructionCompleted'
    | 'constructionDismantled'
    | 'opportunityClaimed'
    | 'opportunityExpired'
    | 'objectSpawned'
    | 'objectEvicted'
    | 'clueRevealed'
    | 'assistanceRequested'
  readonly actorId: AgentId | null
  readonly objectId: string | null
  readonly actionId: string | null
  readonly detail: string
}

export interface AssistanceRequest {
  readonly id: string
  readonly requesterId: AgentId
  readonly objectId: string
  readonly createdAtTick: number
  readonly expiresAtTick: number
  readonly status: 'open' | 'fulfilled' | 'expired'
}

export interface EnvironmentRuntimeState {
  readonly scenario: EnvironmentScenario
  readonly items: ReadonlyMap<string, ItemDefinition>
  readonly objects: WorldObjectRegistry
  readonly actions: EnvironmentActionRegistry
  readonly agents: Map<AgentId, EnvironmentAgent>
  readonly initialWorldTotals: Readonly<Record<string, number>>
  readonly retentionLimits: RetentionLimits
  readonly planningBudget: PlanningBudget
  ledger: InventoryLedger
  tick: number
  eventSeq: number
  events: EnvironmentEvent[]
  assistanceRequests: AssistanceRequest[]
  dynamicDropSeq: number
}

export type ExecutionOutcomeKind = 'success' | 'partial' | 'failure' | 'rejected'

export interface EnvironmentExecutionResult {
  readonly status: ExecutionOutcomeKind
  readonly actionId: string
  readonly actorId: AgentId
  readonly targetObjectId: string | null
  readonly reason: string | null
  readonly appliedEffects: number
  readonly usedStrategy: BarrierStrategy | null
  readonly rolledBack: boolean
}

export interface EnvironmentInvariantAudit {
  readonly ok: boolean
  readonly issues: readonly string[]
}

export interface EnvironmentPerceptionFact {
  readonly objectId: string
  readonly kind: EnvironmentObject['kind']
  readonly position: Point
  readonly distance: number
  readonly confidence: number
  readonly active: boolean
  readonly solid: boolean
  readonly inContact: boolean
  readonly expiresAtTick: number | null
  readonly window: WindowStatus | null
  readonly obstacle: {
    readonly position: Point
    readonly velocity: Point
    readonly paused: boolean
    readonly estimatedClearTicks: number | null
  } | null
  readonly barrier: {
    readonly solutionCount: number
    readonly strategies: readonly BarrierStrategy[]
    readonly allowReroute: boolean
  } | null
  readonly pickup: {
    readonly itemId: string
    readonly remainingQuantity: number
  } | null
  readonly exchange: {
    readonly availableOfferIds: readonly string[]
  } | null
  readonly puzzle: {
    readonly completedSteps: readonly string[]
    readonly totalSteps: number
    readonly solved: boolean
  } | null
  readonly coop: {
    readonly requiredAgents: number
    readonly occupiedPlates: readonly string[]
    readonly holders: readonly AgentId[]
    readonly satisfied: boolean
    readonly active: boolean
    readonly teamMode: 'sameTeam' | 'anyTeam'
  } | null
  readonly opportunity: {
    readonly state: 'upcoming' | 'open' | 'exhausted' | 'expired'
    readonly startsAtTick: number
    readonly endsAtTick: number
    readonly remainingClaims: number
  } | null
  readonly construction: {
    readonly siteType: string
    readonly completedStages: readonly string[]
    readonly totalStages: number
    readonly completed: boolean
    readonly supportsOk: boolean
  } | null
  readonly clue: {
    readonly clueId: string
    readonly discovered: boolean
  } | null
  readonly rest: {
    readonly energyRestore: number
    readonly cooldownUntilTick: number
    readonly usesRemaining: number | null
  } | null
  readonly availableActionIds: readonly string[]
}

export interface EnvironmentPerceptionFrame {
  readonly tick: number
  readonly observerId: AgentId
  readonly position: Point
  readonly heading: number
  readonly stats: Stats
  readonly ownItems: readonly ItemQuantity[]
  readonly ownToolDurability: Readonly<Partial<Record<ToolKind, number>>>
  readonly ownClues: readonly string[]
  readonly facts: readonly EnvironmentPerceptionFact[]
  readonly nearbyPeers: readonly { readonly agentId: AgentId; readonly teamId: string | null; readonly position: Point; readonly distance: number }[]
  readonly openAssistanceRequests: readonly AssistanceRequest[]
}

export type CandidateCategory =
  | 'inspection'
  | 'tool'
  | 'reroute'
  | 'assistance'
  | 'waiting'
  | 'recovery'
  | 'construction'
  | 'exchange'
  | 'puzzle'
  | 'inventory'
  | 'opportunity'
  | 'navigation'

export type CandidateRejectionReason =
  | 'precondition'
  | 'cost'
  | 'cooldown'
  | 'noTarget'
  | 'missingItem'
  | 'missingTool'
  | 'missingSupport'
  | 'missingPartner'
  | 'windowClosed'
  | 'expired'
  | 'alreadyDone'

export interface EnvironmentCandidateFactors {
  readonly progress: number
  readonly personality: number
  readonly information: number
  readonly social: number
  readonly recovery: number
  readonly risk: number
  readonly cost: number
  readonly waitPenalty: number
  readonly learned: number
  readonly repeatedFailure: number
}

export type EnvironmentCandidate =
  | {
      readonly feasible: true
      readonly actionId: string
      readonly kind: EnvironmentActionKind
      readonly category: CandidateCategory
      readonly targetObjectId: string | null
      readonly strategy: BarrierStrategy | null
      readonly utility: number
      readonly factors: EnvironmentCandidateFactors
      readonly expectedWaitTicks: number
    }
  | {
      readonly feasible: false
      readonly actionId: string
      readonly kind: EnvironmentActionKind
      readonly category: CandidateCategory
      readonly targetObjectId: string | null
      readonly reason: CandidateRejectionReason
      readonly detail: string
    }

export interface EnvironmentSelectionResult {
  readonly selectedActionId: string | null
  readonly selectedCategory: CandidateCategory | null
  readonly selectedTargetObjectId: string | null
  readonly selectedStrategy: BarrierStrategy | null
  readonly candidates: readonly EnvironmentCandidate[]
  readonly keptIncumbent: boolean
}

export interface EnvironmentPlannedStep {
  readonly actionId: string
  readonly targetObjectId: string | null
  readonly category: CandidateCategory
  readonly strategy: BarrierStrategy | null
  readonly waitTicks: number
}

export interface EnvironmentPlanResult {
  readonly goalId: string | null
  readonly status: SearchResult['status'] | 'noGoal'
  readonly steps: readonly EnvironmentPlannedStep[]
  readonly strategyTags: readonly BarrierStrategy[]
  readonly selectedActionId: string | null
  readonly totalCost: number
  readonly totalRisk: number
  readonly totalWaitTicks: number
  readonly nodes: number
  readonly operatorsConsidered: number
}

export interface SerializedEnvironmentState {
  readonly kind: 'environmentRuntimeState'
  readonly version: 1
  readonly scenarioId: string
  readonly tick: number
  readonly eventSeq: number
  readonly dynamicDropSeq: number
  readonly ledger: InventoryLedger
  readonly events: readonly EnvironmentEvent[]
  readonly assistanceRequests: readonly AssistanceRequest[]
  readonly tombstones: readonly {
    readonly objectId: string
    readonly kind: EnvironmentObject['kind']
    readonly expiredAtTick: number
    readonly reason: 'expired' | 'evicted' | 'removed' | 'dismantled'
  }[]
  readonly objects: readonly {
    readonly id: string
    readonly state: unknown
  }[]
  readonly agents: readonly {
    readonly id: AgentId
    readonly position: Point
    readonly velocity: Point
    readonly stats: Stats
    readonly status: EnvironmentAgent['status']
    readonly streams?: ReturnType<NamedStreams['serialize']>
    readonly inventory: AgentInventory
    readonly clues: readonly string[]
    readonly cooldowns: readonly [string, number][]
    readonly failures: readonly [string, number][]
    readonly inspected: readonly string[]
    readonly lastActionId: string | null
    readonly lastFailureTick: number | null
  }[]
}

export type { EnvironmentAction, MovingObstaclePose }
