import type {
  DynamicObjectBlueprint,
  EnvironmentObject,
  ObjectTemplate,
  PeriodicWindow,
  RetentionLimits,
} from '@traitverse/schema/environment/index'
import type { WorldObject } from '@traitverse/schema/content'
import type { AgentId } from '@traitverse/schema/shared'
import type { Point } from '../physics/movement'

export interface MovingObstaclePose {
  readonly position: Point
  readonly velocity: Point
  readonly segmentIndex: number
  readonly paused: boolean
  readonly completed: boolean
}

export interface TemporaryPassageState {
  readonly open: boolean
  readonly openedAtTick: number | null
  readonly closesAtTick: number | null
  readonly usedOnce: boolean
  readonly heldOpenByOccupant: boolean
}

export interface CoopSwitchState {
  readonly active: boolean
  readonly holdingSinceTick: number | null
  readonly latchedUntilTick: number | null
  readonly occupiedPlates: readonly string[]
  readonly activeHolderIds: readonly AgentId[]
}

export interface PuzzleRuntimeState {
  readonly completedStepIds: readonly string[]
  readonly solved: boolean
  readonly lastProgressTick: number | null
  readonly resetCount: number
}

export interface ConstructionRuntimeState {
  readonly completedStageIds: readonly string[]
  readonly completed: boolean
  readonly builtObjectId: string | null
  readonly builtAtTick: number | null
  readonly dismantled: boolean
}

export interface ExchangeRuntimeState {
  readonly remainingStockByOfferId: Readonly<Record<string, number | null>>
  readonly cooldownUntilByOfferId: Readonly<Record<string, number>>
}

export interface PickupRuntimeState {
  readonly remainingQuantity: number
  readonly pickupsTaken: number
  readonly respawnAtTick: number | null
}

export interface ContainerRuntimeState {
  readonly locked: boolean
  readonly contents: readonly { readonly itemId: string; readonly quantity: number }[]
}

export interface OpportunityRuntimeState {
  readonly claimCount: number
  readonly claimedBy: readonly AgentId[]
  readonly expired: boolean
  readonly missedApplied: boolean
}

export interface RestRuntimeState {
  readonly usesTaken: number
  readonly cooldownUntilTick: number
}

export interface DynamicObjectRecord {
  readonly object: EnvironmentObject
  readonly createdAtTick: number
  readonly expiredAtTick: number | null
  readonly passage: TemporaryPassageState | null
  readonly coop: CoopSwitchState | null
  readonly puzzle: PuzzleRuntimeState | null
  readonly construction: ConstructionRuntimeState | null
  readonly exchange: ExchangeRuntimeState | null
  readonly pickup: PickupRuntimeState | null
  readonly container: ContainerRuntimeState | null
  readonly opportunity: OpportunityRuntimeState | null
  readonly rest: RestRuntimeState | null
  readonly obstaclePose: MovingObstaclePose | null
}

export interface ExpiredTombstone {
  readonly objectId: string
  readonly kind: EnvironmentObject['kind']
  readonly expiredAtTick: number
  readonly reason: 'expired' | 'evicted' | 'removed' | 'dismantled'
}

export interface WorldObjectRegistry {
  readonly width: number
  readonly height: number
  readonly retentionLimits: RetentionLimits
  readonly templates: ReadonlyMap<string, ObjectTemplate>
  readonly protectedObjectIds: ReadonlySet<string>
  readonly records: Map<string, DynamicObjectRecord>
  readonly tombstones: ExpiredTombstone[]
}

export interface WindowStatus {
  readonly isOpen: boolean
  readonly remainingOpenTicks: number
  readonly nextOpenTick: number | null
}

export type { DynamicObjectBlueprint, EnvironmentObject, ObjectTemplate, PeriodicWindow, RetentionLimits, WorldObject }
