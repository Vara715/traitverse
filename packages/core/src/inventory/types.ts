import type {
  InventoryLimits,
  ItemDefinition,
  ItemQuantity,
  ToolKind,
  ToolRequirement,
} from '@traitverse/schema/environment/index'
import type { AgentId } from '@traitverse/schema/shared'

export interface InventoryEntry {
  readonly instanceId: string
  readonly itemId: string
  readonly quantity: number
  readonly durability: number | null
  readonly maxDurability: number
  readonly expiresAtTick: number | null
  readonly acquiredAtTick: number
}

export interface AgentInventory {
  readonly ownerId: AgentId
  readonly limits: InventoryLimits
  readonly entries: readonly InventoryEntry[]
  readonly nextInstanceSeq: number
}

export interface InventoryLedger {
  readonly spawned: Readonly<Record<string, number>>
  readonly consumed: Readonly<Record<string, number>>
  readonly expired: Readonly<Record<string, number>>
}

export type InventoryErrorCode =
  | 'unknownItem'
  | 'invalidQuantity'
  | 'insufficientItems'
  | 'slotLimit'
  | 'weightLimit'
  | 'missingTool'
  | 'brokenTool'
  | 'expiredItem'
  | 'duplicateInstance'
  | 'invariantViolation'

export type InventoryResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: InventoryErrorCode; readonly message: string }

export interface InventoryAuditReport {
  readonly ok: boolean
  readonly issues: readonly string[]
  readonly usedSlots: number
  readonly totalWeight: number
  readonly itemTotals: Readonly<Record<string, number>>
}

export interface InventoryConservationReport {
  readonly ok: boolean
  readonly issues: readonly string[]
  readonly expectedTotals: Readonly<Record<string, number>>
  readonly actualTotals: Readonly<Record<string, number>>
}

export interface ItemCatalog {
  get(itemId: string): ItemDefinition | undefined
  has(itemId: string): boolean
  values(): IterableIterator<ItemDefinition>
}

export type InventoryTransferSpec =
  | {
      readonly op: 'add'
      readonly itemId: string
      readonly quantity: number
      readonly durability?: number | null
      readonly expiresAtTick?: number | null
    }
  | {
      readonly op: 'remove'
      readonly itemId: string
      readonly quantity: number
    }
  | {
      readonly op: 'damageTool'
      readonly toolKind: ToolKind
      readonly amount: number
      readonly consumeOnBreak?: boolean
    }
  | {
      readonly op: 'repairTool'
      readonly toolKind: ToolKind
      readonly amount: number
    }

export interface CheckedToolMatch {
  readonly entry: InventoryEntry
  readonly definition: ItemDefinition
  readonly requirement: ToolRequirement
}

export interface InventorySnapshot {
  readonly ownerId: AgentId
  readonly usedSlots: number
  readonly maxSlots: number
  readonly weight: number
  readonly maxWeight: number
  readonly items: readonly {
    readonly instanceId: string
    readonly itemId: string
    readonly quantity: number
    readonly durability: number | null
    readonly maxDurability: number
    readonly expiresAtTick: number | null
  }[]
}

export type { ItemQuantity, ToolKind, ToolRequirement }
