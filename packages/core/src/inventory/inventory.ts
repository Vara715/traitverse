import type {
  InventoryLimits,
  ItemDefinition,
  ItemQuantity,
  ToolKind,
  ToolRequirement,
} from '@traitverse/schema/environment/index'
import type { AgentId } from '@traitverse/schema/shared'
import type {
  AgentInventory,
  CheckedToolMatch,
  InventoryAuditReport,
  InventoryConservationReport,
  InventoryEntry,
  InventoryLedger,
  InventoryResult,
  InventorySnapshot,
  ItemCatalog,
} from './types'

const EPSILON = 1e-9

export function createItemCatalog(items: readonly ItemDefinition[]): ReadonlyMap<string, ItemDefinition> {
  const map = new Map<string, ItemDefinition>()
  const sorted = [...items].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  for (const item of sorted) {
    if (map.has(item.id)) throw new RangeError(`Duplicate item definition '${item.id}'`)
    map.set(item.id, item)
  }
  return map
}

export function createEmptyInventory(ownerId: AgentId, limits: InventoryLimits): AgentInventory {
  if (!Number.isSafeInteger(limits.maxSlots) || limits.maxSlots < 1) {
    throw new RangeError('maxSlots must be a positive integer')
  }
  if (!Number.isFinite(limits.maxWeight) || limits.maxWeight <= 0) {
    throw new RangeError('maxWeight must be a positive finite number')
  }
  return {
    ownerId,
    limits: { maxSlots: limits.maxSlots, maxWeight: limits.maxWeight },
    entries: [],
    nextInstanceSeq: 1,
  }
}

export function createEmptyLedger(): InventoryLedger {
  return { spawned: {}, consumed: {}, expired: {} }
}

export function bumpLedger(
  record: Readonly<Record<string, number>>,
  itemId: string,
  delta: number,
): Record<string, number> {
  const next: Record<string, number> = { ...record }
  const current = next[itemId] ?? 0
  const updated = current + delta
  if (updated < 0) throw new RangeError(`Inventory ledger underflow for '${itemId}'`)
  if (updated === 0) delete next[itemId]
  else next[itemId] = updated
  return next
}

export function computeInventoryWeight(inventory: AgentInventory, catalog: ItemCatalog): number {
  let total = 0
  for (const entry of inventory.entries) {
    const def = catalog.get(entry.itemId)
    if (!def) return Number.POSITIVE_INFINITY
    total += def.weight * entry.quantity
  }
  return total
}

export function countItemQuantity(
  inventory: AgentInventory,
  itemId: string,
  tick?: number,
): number {
  let total = 0
  for (const entry of inventory.entries) {
    if (entry.itemId !== itemId) continue
    if (tick !== undefined && entry.expiresAtTick !== null && tick >= entry.expiresAtTick) continue
    total += entry.quantity
  }
  return total
}

export function getItemTotals(
  inventory: AgentInventory,
  tick?: number,
): Record<string, number> {
  const totals: Record<string, number> = {}
  for (const entry of inventory.entries) {
    if (tick !== undefined && entry.expiresAtTick !== null && tick >= entry.expiresAtTick) continue
    totals[entry.itemId] = (totals[entry.itemId] ?? 0) + entry.quantity
  }
  return totals
}

export function hasItems(
  inventory: AgentInventory,
  requirements: readonly ItemQuantity[],
  tick?: number,
): boolean {
  for (const req of requirements) {
    if (countItemQuantity(inventory, req.itemId, tick) < req.quantity) return false
  }
  return true
}

export function findUsableTool(
  inventory: AgentInventory,
  catalog: ItemCatalog,
  requirement: ToolRequirement,
  tick: number,
): CheckedToolMatch | null {
  // Prefer the lowest-ID usable tool with highest durability so selection is deterministic.
  let best: CheckedToolMatch | null = null
  for (const entry of inventory.entries) {
    const def = catalog.get(entry.itemId)
    if (!def || def.toolKind !== requirement.toolKind) continue
    if (entry.expiresAtTick !== null && tick >= entry.expiresAtTick) continue
    const durability = entry.durability ?? 0
    if (durability < requirement.minDurability) continue
    if (
      best === null ||
      durability > (best.entry.durability ?? 0) ||
      (durability === (best.entry.durability ?? 0) && entry.instanceId < best.entry.instanceId)
    ) {
      best = { entry, definition: def, requirement }
    }
  }
  return best
}

export function hasTools(
  inventory: AgentInventory,
  catalog: ItemCatalog,
  requirements: readonly ToolRequirement[],
  tick: number,
): InventoryResult<readonly CheckedToolMatch[]> {
  const matches: CheckedToolMatch[] = []
  const reservedDurability = new Map<string, number>()
  for (const req of requirements) {
    let best: CheckedToolMatch | null = null
    for (const entry of inventory.entries) {
      const def = catalog.get(entry.itemId)
      if (!def || def.toolKind !== req.toolKind) continue
      if (entry.expiresAtTick !== null && tick >= entry.expiresAtTick) continue
      const remaining = (entry.durability ?? 0) - (reservedDurability.get(entry.instanceId) ?? 0)
      if (remaining < req.minDurability) continue
      if (
        best === null ||
        remaining > ((best.entry.durability ?? 0) - (reservedDurability.get(best.entry.instanceId) ?? 0)) ||
        (remaining === ((best.entry.durability ?? 0) - (reservedDurability.get(best.entry.instanceId) ?? 0)) &&
          entry.instanceId < best.entry.instanceId)
      ) {
        best = { entry, definition: def, requirement: req }
      }
    }
    if (!best) {
      const hasAnyOfKind = inventory.entries.some(e => {
        const def = catalog.get(e.itemId)
        return def?.toolKind === req.toolKind && (e.expiresAtTick === null || tick < e.expiresAtTick)
      })
      return {
        ok: false,
        code: hasAnyOfKind ? 'brokenTool' : 'missingTool',
        message: hasAnyOfKind
          ? `Tool '${req.toolKind}' lacks required durability (${req.minDurability})`
          : `Missing required tool '${req.toolKind}'`,
      }
    }
    reservedDurability.set(
      best.entry.instanceId,
      (reservedDurability.get(best.entry.instanceId) ?? 0) + req.durabilityCost,
    )
    matches.push(best)
  }
  return { ok: true, value: matches }
}

function makeInstanceId(ownerId: AgentId, seq: number): string {
  return `${ownerId}:item:${seq}`
}

export function addItemToInventory(
  inventory: AgentInventory,
  catalog: ItemCatalog,
  itemId: string,
  quantity: number,
  tick: number,
  options?: { readonly durability?: number | null; readonly expiresAtTick?: number | null },
): InventoryResult<AgentInventory> {
  const def = catalog.get(itemId)
  if (!def) return { ok: false, code: 'unknownItem', message: `Unknown item '${itemId}'` }
  if (!Number.isSafeInteger(quantity) || quantity < 1) {
    return { ok: false, code: 'invalidQuantity', message: `Quantity must be a positive integer (got ${quantity})` }
  }
  if (options?.expiresAtTick !== undefined && options.expiresAtTick !== null && options.expiresAtTick <= tick) {
    return { ok: false, code: 'expiredItem', message: `Item '${itemId}' is already expired at tick ${tick}` }
  }
  const expiresAtTick =
    options?.expiresAtTick !== undefined
      ? options.expiresAtTick
      : def.ttlTicks !== null
        ? tick + def.ttlTicks
        : null
  const durability =
    def.maxDurability > 0
      ? options?.durability !== undefined && options.durability !== null
        ? options.durability
        : def.defaultDurability
      : null
  if (durability !== null && (!Number.isSafeInteger(durability) || durability < 0 || durability > def.maxDurability)) {
    return { ok: false, code: 'invariantViolation', message: `Invalid durability ${durability} for '${itemId}'` }
  }

  const nextWeight = computeInventoryWeight(inventory, catalog) + def.weight * quantity
  if (nextWeight > inventory.limits.maxWeight + EPSILON) {
    return {
      ok: false,
      code: 'weightLimit',
      message: `Adding ${quantity}x '${itemId}' exceeds maxWeight (${inventory.limits.maxWeight})`,
    }
  }

  const nextEntries = inventory.entries.map(e => ({ ...e }))
  let seq = inventory.nextInstanceSeq
  let remaining = quantity

  if (def.stackable) {
    // Merge into compatible stacks sharing identical expiry.
    for (const entry of nextEntries) {
      if (remaining <= 0) break
      if (entry.itemId !== itemId || entry.expiresAtTick !== expiresAtTick) continue
      const space = def.maxStack - entry.quantity
      if (space <= 0) continue
      const take = Math.min(space, remaining)
      entry.quantity += take
      remaining -= take
    }
    while (remaining > 0) {
      if (nextEntries.length >= inventory.limits.maxSlots) {
        return {
          ok: false,
          code: 'slotLimit',
          message: `Adding '${itemId}' exceeds maxSlots (${inventory.limits.maxSlots})`,
        }
      }
      const stackQty = Math.min(def.maxStack, remaining)
      nextEntries.push({
        instanceId: makeInstanceId(inventory.ownerId, seq++),
        itemId,
        quantity: stackQty,
        durability: null,
        maxDurability: 0,
        expiresAtTick,
        acquiredAtTick: tick,
      })
      remaining -= stackQty
    }
  } else {
    if (nextEntries.length + remaining > inventory.limits.maxSlots) {
      return {
        ok: false,
        code: 'slotLimit',
        message: `Adding ${remaining}x '${itemId}' exceeds maxSlots (${inventory.limits.maxSlots})`,
      }
    }
    for (let i = 0; i < remaining; i += 1) {
      nextEntries.push({
        instanceId: makeInstanceId(inventory.ownerId, seq++),
        itemId,
        quantity: 1,
        durability,
        maxDurability: def.maxDurability,
        expiresAtTick,
        acquiredAtTick: tick,
      })
    }
  }

  return {
    ok: true,
    value: {
      ownerId: inventory.ownerId,
      limits: inventory.limits,
      entries: nextEntries,
      nextInstanceSeq: seq,
    },
  }
}

export function removeItemFromInventory(
  inventory: AgentInventory,
  catalog: ItemCatalog,
  itemId: string,
  quantity: number,
  tick?: number,
): InventoryResult<{ readonly inventory: AgentInventory; readonly removed: readonly InventoryEntry[] }> {
  if (!catalog.has(itemId)) return { ok: false, code: 'unknownItem', message: `Unknown item '${itemId}'` }
  if (!Number.isSafeInteger(quantity) || quantity < 1) {
    return { ok: false, code: 'invalidQuantity', message: `Quantity must be a positive integer (got ${quantity})` }
  }
  const available = countItemQuantity(inventory, itemId, tick)
  if (available < quantity) {
    return {
      ok: false,
      code: 'insufficientItems',
      message: `Need ${quantity}x '${itemId}', have ${available}`,
    }
  }

  // Consume earliest-expiring entries first, then oldest instanceId for determinism.
  const indices = inventory.entries
    .map((entry, idx) => ({ entry, idx }))
    .filter(({ entry }) =>
      entry.itemId === itemId &&
      (tick === undefined || entry.expiresAtTick === null || tick < entry.expiresAtTick))
    .sort((a, b) => {
      const ae = a.entry.expiresAtTick ?? Number.POSITIVE_INFINITY
      const be = b.entry.expiresAtTick ?? Number.POSITIVE_INFINITY
      if (ae !== be) return ae - be
      return a.entry.instanceId < b.entry.instanceId ? -1 : a.entry.instanceId > b.entry.instanceId ? 1 : 0
    })

  const nextEntries = inventory.entries.map(e => ({ ...e }))
  const removed: InventoryEntry[] = []
  let remaining = quantity
  for (const { idx } of indices) {
    if (remaining <= 0) break
    const slot = nextEntries[idx]!
    const take = Math.min(slot.quantity, remaining)
    removed.push({ ...slot, quantity: take })
    slot.quantity -= take
    remaining -= take
  }
  const kept = nextEntries.filter(e => e.quantity > 0)
  return {
    ok: true,
    value: {
      inventory: {
        ownerId: inventory.ownerId,
        limits: inventory.limits,
        entries: kept,
        nextInstanceSeq: inventory.nextInstanceSeq,
      },
      removed,
    },
  }
}

export function applyToolWear(
  inventory: AgentInventory,
  catalog: ItemCatalog,
  requirement: ToolRequirement,
  tick: number,
): InventoryResult<{ readonly inventory: AgentInventory; readonly usedInstanceId: string; readonly broke: boolean }> {
  const match = findUsableTool(inventory, catalog, requirement, tick)
  if (!match) {
    const hasAny = inventory.entries.some(e => {
      const def = catalog.get(e.itemId)
      return def?.toolKind === requirement.toolKind && (e.expiresAtTick === null || tick < e.expiresAtTick)
    })
    return {
      ok: false,
      code: hasAny ? 'brokenTool' : 'missingTool',
      message: hasAny
        ? `Tool '${requirement.toolKind}' has insufficient durability`
        : `Missing tool '${requirement.toolKind}'`,
    }
  }
  const consume = requirement.consumeOnUse === true
  const currentDurability = match.entry.durability ?? 0
  const nextDurability = consume ? 0 : currentDurability - requirement.durabilityCost
  const broke = nextDurability <= 0
  const nextEntries = inventory.entries
    .map(entry => {
      if (entry.instanceId !== match.entry.instanceId) return entry
      if (consume) return { ...entry, quantity: 0, durability: 0 }
      return { ...entry, durability: nextDurability }
    })
    .filter(entry => entry.quantity > 0)
  return {
    ok: true,
    value: {
      inventory: {
        ownerId: inventory.ownerId,
        limits: inventory.limits,
        entries: nextEntries,
        nextInstanceSeq: inventory.nextInstanceSeq,
      },
      usedInstanceId: match.entry.instanceId,
      broke,
    },
  }
}

export function repairToolInInventory(
  inventory: AgentInventory,
  catalog: ItemCatalog,
  toolKind: ToolKind,
  amount: number,
  tick: number,
): InventoryResult<{ readonly inventory: AgentInventory; readonly repairedInstanceId: string; readonly restored: number }> {
  if (!Number.isSafeInteger(amount) || amount < 1) {
    return { ok: false, code: 'invalidQuantity', message: 'Repair amount must be a positive integer' }
  }
  // Pick the most damaged non-expired tool of this kind deterministically.
  let target: InventoryEntry | null = null
  for (const entry of inventory.entries) {
    const def = catalog.get(entry.itemId)
    if (!def || def.toolKind !== toolKind) continue
    if (entry.expiresAtTick !== null && tick >= entry.expiresAtTick) continue
    if ((entry.durability ?? 0) >= entry.maxDurability) continue
    if (
      target === null ||
      (entry.durability ?? 0) < (target.durability ?? 0) ||
      ((entry.durability ?? 0) === (target.durability ?? 0) && entry.instanceId < target.instanceId)
    ) {
      target = entry
    }
  }
  if (!target) {
    return { ok: false, code: 'missingTool', message: `No damaged '${toolKind}' tool to repair` }
  }
  const before = target.durability ?? 0
  const after = Math.min(target.maxDurability, before + amount)
  const nextEntries = inventory.entries.map(entry =>
    entry.instanceId === target!.instanceId ? { ...entry, durability: after } : entry)
  return {
    ok: true,
    value: {
      inventory: {
        ownerId: inventory.ownerId,
        limits: inventory.limits,
        entries: nextEntries,
        nextInstanceSeq: inventory.nextInstanceSeq,
      },
      repairedInstanceId: target.instanceId,
      restored: after - before,
    },
  }
}

/**
 * Atomic 1-to-1 or N-to-M exchange: remove `giveItems` first on a detached
 * draft so full-inventory swaps succeed cleanly, then add `receiveItems`.
 */
export function applyAtomicInventoryExchange(
  inventory: AgentInventory,
  catalog: ItemCatalog,
  giveItems: readonly ItemQuantity[],
  receiveItems: readonly ItemQuantity[],
  tick: number,
): InventoryResult<AgentInventory> {
  let draft = inventory
  for (const give of giveItems) {
    const rem = removeItemFromInventory(draft, catalog, give.itemId, give.quantity, tick)
    if (!rem.ok) return rem
    draft = rem.value.inventory
  }
  for (const recv of receiveItems) {
    const add = addItemToInventory(draft, catalog, recv.itemId, recv.quantity, tick)
    if (!add.ok) return add
    draft = add.value
  }
  return { ok: true, value: draft }
}

/** Atomic transfer of items from one agent inventory to another (all-or-nothing). */
export function transferItemsBetweenInventories(
  from: AgentInventory,
  to: AgentInventory,
  catalog: ItemCatalog,
  items: readonly ItemQuantity[],
  tick: number,
): InventoryResult<{ readonly from: AgentInventory; readonly to: AgentInventory }> {
  if (from.ownerId === to.ownerId) {
    return { ok: false, code: 'invariantViolation', message: 'Cannot transfer items to the same inventory' }
  }
  let draftFrom = from
  let draftTo = to
  for (const req of items) {
    const rem = removeItemFromInventory(draftFrom, catalog, req.itemId, req.quantity, tick)
    if (!rem.ok) return rem
    draftFrom = rem.value.inventory
    for (const chunk of rem.value.removed) {
      const add = addItemToInventory(draftTo, catalog, chunk.itemId, chunk.quantity, tick, {
        durability: chunk.durability,
        expiresAtTick: chunk.expiresAtTick,
      })
      if (!add.ok) return add
      draftTo = add.value
    }
  }
  return { ok: true, value: { from: draftFrom, to: draftTo } }
}

export function expireInventoryItems(
  inventory: AgentInventory,
  tick: number,
): { readonly inventory: AgentInventory; readonly expired: readonly InventoryEntry[] } {
  const kept: InventoryEntry[] = []
  const expired: InventoryEntry[] = []
  for (const entry of inventory.entries) {
    if (entry.expiresAtTick !== null && tick >= entry.expiresAtTick) {
      expired.push(entry)
    } else {
      kept.push(entry)
    }
  }
  if (expired.length === 0) return { inventory, expired }
  return {
    inventory: {
      ownerId: inventory.ownerId,
      limits: inventory.limits,
      entries: kept,
      nextInstanceSeq: inventory.nextInstanceSeq,
    },
    expired,
  }
}

export function auditInventoryInvariants(
  inventory: AgentInventory,
  catalog: ItemCatalog,
): InventoryAuditReport {
  const issues: string[] = []
  const seenInstances = new Set<string>()
  const itemTotals: Record<string, number> = {}
  let totalWeight = 0

  if (inventory.entries.length > inventory.limits.maxSlots) {
    issues.push(`Slot count ${inventory.entries.length} exceeds maxSlots ${inventory.limits.maxSlots}`)
  }
  for (const entry of inventory.entries) {
    if (seenInstances.has(entry.instanceId)) {
      issues.push(`Duplicate instance ID '${entry.instanceId}'`)
    }
    seenInstances.add(entry.instanceId)
    const def = catalog.get(entry.itemId)
    if (!def) {
      issues.push(`Unknown item '${entry.itemId}'`)
      continue
    }
    if (!Number.isSafeInteger(entry.quantity) || entry.quantity < 1) {
      issues.push(`Invalid quantity ${entry.quantity} on '${entry.instanceId}'`)
    }
    if (entry.quantity > def.maxStack) {
      issues.push(`Stack size ${entry.quantity} exceeds maxStack ${def.maxStack} for '${entry.itemId}'`)
    }
    if (entry.maxDurability !== def.maxDurability) {
      issues.push(`Mismatched maxDurability on '${entry.instanceId}'`)
    }
    if (entry.durability !== null) {
      if (!Number.isSafeInteger(entry.durability) || entry.durability < 0 || entry.durability > entry.maxDurability) {
        issues.push(`Invalid durability ${entry.durability} on '${entry.instanceId}'`)
      }
    }
    totalWeight += def.weight * entry.quantity
    itemTotals[entry.itemId] = (itemTotals[entry.itemId] ?? 0) + entry.quantity
  }
  if (totalWeight > inventory.limits.maxWeight + EPSILON) {
    issues.push(`Weight ${totalWeight} exceeds maxWeight ${inventory.limits.maxWeight}`)
  }
  return { ok: issues.length === 0, issues, usedSlots: inventory.entries.length, totalWeight, itemTotals }
}

/**
 * Conservation check: initial + spawned === inventories + worldPickups + consumed + expired.
 */
export function auditItemConservation(params: {
  readonly initialWorldTotals: Readonly<Record<string, number>>
  readonly inventories: readonly AgentInventory[]
  readonly worldPickupTotals: Readonly<Record<string, number>>
  readonly ledger: InventoryLedger
}): InventoryConservationReport {
  const expectedTotals: Record<string, number> = {}
  const actualTotals: Record<string, number> = {}
  const keys = new Set<string>([
    ...Object.keys(params.initialWorldTotals),
    ...Object.keys(params.ledger.spawned),
    ...Object.keys(params.worldPickupTotals),
    ...Object.keys(params.ledger.consumed),
    ...Object.keys(params.ledger.expired),
  ])
  for (const inv of params.inventories) {
    for (const entry of inv.entries) {
      keys.add(entry.itemId)
      actualTotals[entry.itemId] = (actualTotals[entry.itemId] ?? 0) + entry.quantity
    }
  }
  for (const key of keys) {
    expectedTotals[key] = (params.initialWorldTotals[key] ?? 0) + (params.ledger.spawned[key] ?? 0)
    actualTotals[key] =
      (actualTotals[key] ?? 0) +
      (params.worldPickupTotals[key] ?? 0) +
      (params.ledger.consumed[key] ?? 0) +
      (params.ledger.expired[key] ?? 0)
  }
  const issues: string[] = []
  for (const key of [...keys].sort()) {
    const exp = expectedTotals[key] ?? 0
    const act = actualTotals[key] ?? 0
    if (exp !== act) {
      issues.push(`Conservation mismatch for '${key}': expected ${exp}, got ${act}`)
    }
  }
  return { ok: issues.length === 0, issues, expectedTotals, actualTotals }
}

export function snapshotInventory(
  inventory: AgentInventory,
  catalog: ItemCatalog,
): InventorySnapshot {
  return {
    ownerId: inventory.ownerId,
    usedSlots: inventory.entries.length,
    maxSlots: inventory.limits.maxSlots,
    weight: computeInventoryWeight(inventory, catalog),
    maxWeight: inventory.limits.maxWeight,
    items: inventory.entries.map(e => ({
      instanceId: e.instanceId,
      itemId: e.itemId,
      quantity: e.quantity,
      durability: e.durability,
      maxDurability: e.maxDurability,
      expiresAtTick: e.expiresAtTick,
    })),
  }
}

export function cloneInventory(inventory: AgentInventory): AgentInventory {
  return {
    ownerId: inventory.ownerId,
    limits: { ...inventory.limits },
    entries: inventory.entries.map(e => ({ ...e })),
    nextInstanceSeq: inventory.nextInstanceSeq,
  }
}
