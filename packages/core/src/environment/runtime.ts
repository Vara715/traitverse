import type {
  DynamicObjectBlueprint,
  EnvironmentAction,
  EnvironmentEffect,
  EnvironmentObject,
  EnvironmentScenario,
  ItemQuantity,
  ToolKind,
  ToolRequirement,
} from '@traitverse/schema/environment/index'
import { parseEnvironmentScenario } from '@traitverse/schema/environment/index'
import type { AgentId } from '@traitverse/schema/shared'
import { createEnvironmentActionRegistry } from '../actions/environment/registry'
import {
  addItemToInventory,
  applyAtomicInventoryExchange,
  applyToolWear,
  auditInventoryInvariants,
  auditItemConservation,
  bumpLedger,
  cloneInventory,
  createEmptyInventory,
  createEmptyLedger,
  createItemCatalog,
  expireInventoryItems,
  hasItems,
  hasTools,
  removeItemFromInventory,
  repairToolInInventory,
  transferItemsBetweenInventories,
} from '../inventory/inventory'
import type { AgentInventory } from '../inventory/types'
import {
  areSupportsActive,
  computeMovingObstaclePose,
  countDynamicObjects,
  createWorldObjectRegistry,
  enforceDynamicRetention,
  evaluateCoopSwitchOccupancy,
  isPeriodicWindowOpen,
  isRecordSolid,
  recordTombstone,
  spawnDynamicObjectFromBlueprint,
  toV1WorldObject,
} from '../objects/registry'
import type { DynamicObjectRecord } from '../objects/types'
import { overlapsObject } from '../interactions/geometry'
import { clamp } from '../physics/movement'
import { NamedStreams } from '../random/named'
import { auditWorldObjectInvariants, circleOverlapsRect, findSafeSeparationPoint } from '../world/environment'
import { evaluate } from '../world/rules'
import type { Stats } from '../world/rules'
import type {
  EnvironmentAgent,
  EnvironmentEvent,
  EnvironmentExecutionResult,
  EnvironmentInvariantAudit,
  EnvironmentRuntimeState,
  SerializedEnvironmentState,
} from './types'

const MAX_ASSISTANCE_REQUESTS = 32

function pushEvent(
  state: EnvironmentRuntimeState,
  payload: Omit<EnvironmentEvent, 'sequence' | 'tick'>,
): void {
  const entry: EnvironmentEvent = {
    sequence: ++state.eventSeq,
    tick: state.tick,
    ...payload,
  }
  state.events.push(entry)
  while (state.events.length > state.retentionLimits.maxEvents) {
    state.events.shift()
  }
}

function collectWorldPickupTotals(state: EnvironmentRuntimeState): Record<string, number> {
  const totals: Record<string, number> = {}
  for (const rec of state.objects.records.values()) {
    if (rec.object.mechanic?.kind === 'pickup' && rec.pickup && rec.pickup.remainingQuantity > 0 && rec.expiredAtTick === null) {
      totals[rec.object.mechanic.itemId] = (totals[rec.object.mechanic.itemId] ?? 0) + rec.pickup.remainingQuantity
    }
    if (rec.object.mechanic?.kind === 'container' && rec.container && rec.expiredAtTick === null) {
      for (const item of rec.container.contents) {
        totals[item.itemId] = (totals[item.itemId] ?? 0) + item.quantity
      }
    }
  }
  return totals
}

function addTotals(base: Record<string, number>, add: Readonly<Record<string, number>>): void {
  for (const [k, v] of Object.entries(add)) {
    base[k] = (base[k] ?? 0) + v
  }
}

function derivePersonality(
  traits: readonly { readonly traitId: string; readonly intensity: number }[],
): Record<string, number> {
  const map: Record<string, number> = {}
  for (const t of traits) map[t.traitId] = t.intensity
  return map
}

export function createEnvironmentRuntime(input: EnvironmentScenario): EnvironmentRuntimeState {
  const scenario = parseEnvironmentScenario(input)
  const items = createItemCatalog(scenario.items)
  const protectedIds = new Set<string>()
  for (const obj of scenario.objects) {
    if (obj.permanent) protectedIds.add(obj.id)
  }
  const objects = createWorldObjectRegistry({
    width: scenario.width,
    height: scenario.height,
    retentionLimits: scenario.retentionLimits,
    templates: scenario.objectTemplates,
    objects: scenario.objects,
    protectedObjectIds: [...protectedIds],
    initialTick: 0,
  })
  const actions = createEnvironmentActionRegistry(scenario.actions, scenario.actionTemplates)
  const agents = new Map<AgentId, EnvironmentAgent>()
  const radius = Math.min(2, scenario.width / 40, scenario.height / 40)
  const initialWorldTotals: Record<string, number> = {}

  const sortedStarts = [...scenario.starts].sort((a, b) =>
    a.templateId < b.templateId ? -1 : a.templateId > b.templateId ? 1 : 0)
  for (const start of sortedStarts) {
    const id = `agent:${start.templateId}` as AgentId
    let inv = createEmptyInventory(id, scenario.inventoryLimits)
    for (const item of start.initialItems) {
      const added = addItemToInventory(inv, items, item.itemId, item.quantity, 0)
      if (!added.ok) throw new Error(`Invalid initial inventory for ${id}: ${added.message}`)
      inv = added.value
      initialWorldTotals[item.itemId] = (initialWorldTotals[item.itemId] ?? 0) + item.quantity
    }
    agents.set(id, {
      id,
      name: start.name,
      teamId: start.teamId,
      position: { x: start.position.x, y: start.position.y },
      velocity: { x: 0, y: 0 },
      radius,
      stats: {
        energy: start.initialEnergy,
        focus: start.initialFocus,
        morale: start.initialMorale,
        confidence: start.initialConfidence,
      },
      status: 'active',
      inventory: inv,
      clues: new Set(start.initialClues),
      cooldowns: new Map(),
      failures: new Map(),
      inspected: new Set(),
      streams: new NamedStreams(scenario.seed, id),
      personality: derivePersonality(start.traits),
      lastActionId: null,
      lastFailureTick: null,
    })
  }

  const state: EnvironmentRuntimeState = {
    scenario,
    items,
    objects,
    actions,
    agents,
    initialWorldTotals: {},
    retentionLimits: { ...scenario.retentionLimits },
    planningBudget: { ...scenario.planningBudget },
    ledger: createEmptyLedger(),
    tick: 0,
    eventSeq: 0,
    events: [],
    assistanceRequests: [],
    dynamicDropSeq: 1,
  }
  addTotals(initialWorldTotals, collectWorldPickupTotals(state))
  return { ...state, initialWorldTotals }
}

function projectedV1Map(state: EnvironmentRuntimeState) {
  const map = new Map<string, ReturnType<typeof toV1WorldObject>>()
  for (const [id, rec] of state.objects.records) {
    map.set(id, toV1WorldObject(rec))
  }
  return map
}

function mergeItemRequirements(
  a: readonly ItemQuantity[],
  b: readonly ItemQuantity[],
): ItemQuantity[] {
  const totals = new Map<string, number>()
  for (const entry of [...a, ...b]) {
    totals.set(entry.itemId, Math.max(totals.get(entry.itemId) ?? 0, entry.quantity))
  }
  return [...totals.entries()]
    .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
    .map(([itemId, quantity]) => ({ itemId, quantity }))
}

function mergeToolRequirements(
  a: readonly ToolRequirement[],
  b: readonly ToolRequirement[],
): ToolRequirement[] {
  const map = new Map<ToolKind, ToolRequirement>()
  for (const req of [...a, ...b]) {
    const prev = map.get(req.toolKind)
    if (!prev) map.set(req.toolKind, { ...req })
    else {
      map.set(req.toolKind, {
        toolKind: req.toolKind,
        minDurability: Math.max(prev.minDurability, req.minDurability),
        durabilityCost: Math.max(prev.durabilityCost, req.durabilityCost),
        ...(prev.consumeOnUse || req.consumeOnUse ? { consumeOnUse: true } : {}),
      })
    }
  }
  return [...map.values()].sort((x, y) => (x.toolKind < y.toolKind ? -1 : 1))
}

function updateRecord(state: EnvironmentRuntimeState, id: string, updater: (rec: DynamicObjectRecord) => DynamicObjectRecord): void {
  const rec = state.objects.records.get(id)
  if (!rec) return
  state.objects.records.set(id, updater(rec))
}

function applyStatDelta(stats: Stats, stat: keyof Stats, delta: number): Stats {
  return { ...stats, [stat]: clamp(stats[stat] + delta, 0, 1) }
}

interface EffectDraft {
  stats: Stats
  inventory: AgentInventory
  clues: Set<string>
  cooldowns: Map<string, number>
  objectActiveChanges: { id: string; value: boolean }[]
  passageOpens: { id: string; durationTicks: number }[]
  passageCloses: string[]
  puzzleAdvances: { id: string; stepId: string }[]
  puzzleResets: string[]
  constructionStages: string[]
  spawns: DynamicObjectBlueprint[]
  removals: string[]
  opportunityClaims: string[]
  spawnedItems: Record<string, number>
  consumedItems: Record<string, number>
  revealedClues: { clueId: string; revealsObjectId: string | null }[]
}

function snapshotPickupTotals(state: EnvironmentRuntimeState): Record<string, number> {
  const totals: Record<string, number> = {}
  for (const rec of state.objects.records.values()) {
    if (rec.object.mechanic?.kind === 'pickup' && rec.pickup && rec.pickup.remainingQuantity > 0 && rec.expiredAtTick === null) {
      totals[rec.object.mechanic.itemId] = (totals[rec.object.mechanic.itemId] ?? 0) + rec.pickup.remainingQuantity
    }
  }
  return totals
}

function accountEvictedPickups(state: EnvironmentRuntimeState, before: Readonly<Record<string, number>>, evictedIds: readonly string[]): void {
  if (evictedIds.length === 0) return
  const after = snapshotPickupTotals(state)
  let expired = state.ledger.expired
  for (const [itemId, qty] of Object.entries(before)) {
    const lost = qty - (after[itemId] ?? 0)
    if (lost > 0) expired = bumpLedger(expired, itemId, lost)
  }
  if (expired !== state.ledger.expired) {
    state.ledger = { ...state.ledger, expired }
  }
}

function applyEffectsToDraft(
  state: EnvironmentRuntimeState,
  effects: readonly EnvironmentEffect[],
  draft: EffectDraft,
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  for (const eff of effects) {
    switch (eff.op) {
      case 'changeStat':
        draft.stats = applyStatDelta(draft.stats, eff.stat, eff.delta)
        break
      case 'setObjectActive':
        if (!state.objects.records.has(eff.objectId)) {
          return { ok: false, reason: `Unknown object '${eff.objectId}'` }
        }
        draft.objectActiveChanges.push({ id: eff.objectId, value: eff.value })
        break
      case 'giveItem': {
        const added = addItemToInventory(draft.inventory, state.items, eff.itemId, eff.quantity, state.tick)
        if (!added.ok) return { ok: false, reason: added.message }
        draft.inventory = added.value
        draft.spawnedItems = bumpLedger(draft.spawnedItems, eff.itemId, eff.quantity)
        break
      }
      case 'consumeItem': {
        const removed = removeItemFromInventory(draft.inventory, state.items, eff.itemId, eff.quantity, state.tick)
        if (!removed.ok) return { ok: false, reason: removed.message }
        draft.inventory = removed.value.inventory
        draft.consumedItems = bumpLedger(draft.consumedItems, eff.itemId, eff.quantity)
        break
      }
      case 'damageTool': {
        const worn = applyToolWear(draft.inventory, state.items, {
          toolKind: eff.toolKind,
          minDurability: 1,
          durabilityCost: eff.amount,
        }, state.tick)
        if (worn.ok) draft.inventory = worn.value.inventory
        break
      }
      case 'repairTool': {
        const rep = repairToolInInventory(draft.inventory, state.items, eff.toolKind, eff.amount, state.tick)
        if (rep.ok) draft.inventory = rep.value.inventory
        break
      }
      case 'openPassage':
        if (!state.objects.records.has(eff.objectId)) return { ok: false, reason: `Unknown passage '${eff.objectId}'` }
        draft.passageOpens.push({ id: eff.objectId, durationTicks: eff.durationTicks })
        break
      case 'closePassage':
        if (!state.objects.records.has(eff.objectId)) return { ok: false, reason: `Unknown passage '${eff.objectId}'` }
        draft.passageCloses.push(eff.objectId)
        break
      case 'revealClue':
        draft.clues.add(eff.clueId)
        draft.revealedClues.push({ clueId: eff.clueId, revealsObjectId: eff.revealsObjectId })
        break
      case 'advancePuzzleStep':
        draft.puzzleAdvances.push({ id: eff.puzzleObjectId, stepId: eff.stepId })
        break
      case 'resetPuzzle':
        draft.puzzleResets.push(eff.puzzleObjectId)
        break
      case 'completeConstructionStage':
        draft.constructionStages.push(eff.siteObjectId)
        break
      case 'spawnDynamicObject':
        draft.spawns.push(eff.blueprint)
        break
      case 'removeDynamicObject':
        draft.removals.push(eff.objectId)
        break
      case 'claimOpportunity':
        draft.opportunityClaims.push(eff.objectId)
        break
      case 'setCooldown':
        draft.cooldowns.set(eff.actionId, state.tick + eff.durationTicks)
        break
    }
  }
  return { ok: true }
}

function rejectExecution(
  state: EnvironmentRuntimeState,
  actorId: AgentId,
  action: EnvironmentAction | null,
  actionId: string,
  targetObjectId: string | null,
  reason: string,
): EnvironmentExecutionResult {
  pushEvent(state, {
    type: 'actionRejected',
    actorId,
    objectId: targetObjectId,
    actionId,
    detail: reason,
  })
  return {
    status: 'rejected',
    actionId,
    actorId,
    targetObjectId,
    reason,
    appliedEffects: 0,
    usedStrategy: action?.strategy ?? null,
    rolledBack: true,
  }
}

export interface ExecuteEnvironmentActionOptions {
  readonly targetObjectId?: string | null
  readonly partnerId?: AgentId | null
  readonly items?: readonly ItemQuantity[]
  readonly forceDraw?: number
  readonly failsExecution?: () => boolean
}

/**
 * Pure-draft, atomic execution engine for all extended environment mechanics.
 * Rejects invalid prerequisites/costs/expiry/occupancy without mutating state.
 */
export function executeEnvironmentAction(
  state: EnvironmentRuntimeState,
  actorId: AgentId,
  actionId: string,
  options: ExecuteEnvironmentActionOptions = {},
): EnvironmentExecutionResult {
  const actor = state.agents.get(actorId)
  if (!actor || actor.status !== 'active') {
    return rejectExecution(state, actorId, null, actionId, options.targetObjectId ?? null, 'inactiveActor')
  }
  const action = state.actions.byId.get(actionId)
  if (!action) {
    return rejectExecution(state, actorId, null, actionId, options.targetObjectId ?? null, 'unknownAction')
  }
  const targetObjectId = options.targetObjectId ?? action.targetObjectId
  if (action.targetObjectId !== null && targetObjectId !== action.targetObjectId) {
    return rejectExecution(state, actorId, action, actionId, targetObjectId, 'wrongTarget')
  }
  const targetRec = targetObjectId !== null ? state.objects.records.get(targetObjectId) ?? null : null
  if (targetObjectId !== null && !targetRec) {
    return rejectExecution(state, actorId, action, actionId, targetObjectId, 'missingTarget')
  }

  if (action.kind === 'coopSwitch' && (targetRec?.object.mechanic?.kind !== 'coopSwitch' ||
      !targetRec.object.active || targetRec.coop?.active || !targetRec.object.actionIds.includes(actionId))) {
    return rejectExecution(state, actorId, action, actionId, targetObjectId, 'invalidController')
  }
  // Expiry & window checks.
  if (state.tick < action.expiry.startsAtTick) {
    return rejectExecution(state, actorId, action, actionId, targetObjectId, 'notStarted')
  }
  if (action.expiry.expiresAtTick !== null && state.tick >= action.expiry.expiresAtTick) {
    return rejectExecution(state, actorId, action, actionId, targetObjectId, 'expired')
  }
  if (action.expiry.window && !isPeriodicWindowOpen(action.expiry.window, state.tick)) {
    return rejectExecution(state, actorId, action, actionId, targetObjectId, 'windowClosed')
  }
  const cdUntil = actor.cooldowns.get(actionId) ?? 0
  if (cdUntil > state.tick) {
    return rejectExecution(state, actorId, action, actionId, targetObjectId, 'cooldown')
  }

  // Contact check.
  if (action.prerequisites.requiresContact && targetRec) {
    if (!overlapsObject(actor.position, actor.radius + 1e-9, targetRec.object)) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, 'outOfRange')
    }
  }

  // Predicate & stat/clue/puzzle/support/partner prerequisites.
  const v1Objects = projectedV1Map(state)
  if (!evaluate(action.prerequisites.predicate, actor.stats, v1Objects, o => overlapsObject(actor.position, actor.radius + 1e-9, o))) {
    return rejectExecution(state, actorId, action, actionId, targetObjectId, 'preconditionFailed')
  }
  if (actor.stats.confidence < action.prerequisites.minConfidence) {
    return rejectExecution(state, actorId, action, actionId, targetObjectId, 'insufficientConfidence')
  }
  if (
    actor.stats.energy < action.cost.energy ||
    actor.stats.focus < action.cost.focus ||
    actor.stats.morale < action.cost.morale
  ) {
    return rejectExecution(state, actorId, action, actionId, targetObjectId, 'insufficientStats')
  }
  for (const clueId of action.prerequisites.requiredClues) {
    if (!actor.clues.has(clueId)) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, `missingClue:${clueId}`)
    }
  }
  for (const reqStep of action.prerequisites.requiredPuzzleSteps) {
    const pRec = state.objects.records.get(reqStep.puzzleObjectId)
    if (!pRec?.puzzle?.completedStepIds.includes(reqStep.stepId)) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, `missingPuzzleStep:${reqStep.stepId}`)
    }
  }
  const supportCheck = areSupportsActive(state.objects, action.prerequisites.requiredSupports)
  if (!supportCheck.ok) {
    return rejectExecution(state, actorId, action, actionId, targetObjectId, `missingSupport:${supportCheck.missing[0]}`)
  }
  if (action.prerequisites.requirePartnerNearby) {
    const hasPartner = [...state.agents.values()].some(other =>
      other.id !== actor.id &&
      other.status === 'active' &&
      Math.hypot(other.position.x - actor.position.x, other.position.y - actor.position.y) <=
        (action.prerequisites.maxPartnerDistance ?? actor.radius * 8))
    if (!hasPartner) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, 'missingPartner')
    }
  }

  // Combined item & tool requirement check on a detached draft.
  const requiredItems = mergeItemRequirements(action.prerequisites.requiredItems, action.cost.consumeItems)
  if (!hasItems(actor.inventory, requiredItems, state.tick)) {
    return rejectExecution(state, actorId, action, actionId, targetObjectId, 'insufficientItems')
  }
  const requiredTools = mergeToolRequirements(action.prerequisites.requiredTools, action.cost.tools)
  const toolCheck = hasTools(actor.inventory, state.items, requiredTools, state.tick)
  if (!toolCheck.ok) {
    return rejectExecution(state, actorId, action, actionId, targetObjectId, toolCheck.code)
  }

  const failedAttempt = () => {
    actor.failures.set(actionId, Math.min(5, (actor.failures.get(actionId) ?? 0) + 1))
    actor.lastFailureTick = state.tick
    pushEvent(state, { type: 'actionFailed', actorId, objectId: targetObjectId, actionId, detail: 'uncertainty' })
    return { status: 'failure', actionId, actorId, targetObjectId, reason: 'uncertainty',
      appliedEffects: 0, usedStrategy: action.strategy, rolledBack: true } as const
  }

  // Handle direct inventory transfer between agents cleanly.
  if (action.kind === 'transfer') {
    const partner = options.partnerId ? state.agents.get(options.partnerId) : null
    const itemsToSend = options.items ?? action.cost.consumeItems
    if (!partner || partner.status !== 'active' || partner.id === actor.id) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, 'missingPartner')
    }
    const maxDist = action.prerequisites.maxPartnerDistance ?? actor.radius * 8
    if (Math.hypot(partner.position.x - actor.position.x, partner.position.y - actor.position.y) > maxDist) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, 'partnerOutOfRange')
    }
    const transferred = transferItemsBetweenInventories(actor.inventory, partner.inventory, state.items, itemsToSend, state.tick)
    if (!transferred.ok) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, transferred.code)
    }
    actor.inventory = transferred.value.from
    partner.inventory = transferred.value.to
    actor.stats = applyStatDelta(actor.stats, 'energy', -action.cost.energy)
    actor.lastActionId = actionId
    if (action.cost.cooldownTicks > 0) actor.cooldowns.set(actionId, state.tick + action.cost.cooldownTicks)
    pushEvent(state, { type: 'itemTransferred', actorId, objectId: null, actionId, detail: `Transferred to ${partner.id}` })
    return { status: 'success', actionId, actorId, targetObjectId: null, reason: null, appliedEffects: itemsToSend.length, usedStrategy: null, rolledBack: false }
  }

  // Handle dropping carried items as bounded dynamic ground pickups.
  if (action.kind === 'drop') {
    const itemsToDrop = options.items ?? action.cost.consumeItems
    if (itemsToDrop.length !== 1) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, 'invalidDropItems')
    }
    const dropItem = itemsToDrop[0]!
    const removed = removeItemFromInventory(actor.inventory, state.items, dropItem.itemId, dropItem.quantity, state.tick)
    if (!removed.ok) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, removed.code)
    }
    const dropId = `drop_${state.dynamicDropSeq++}`
    const bp: DynamicObjectBlueprint = {
      id: dropId,
      kind: 'itemPickup',
      position: {
        x: clamp(actor.position.x - 1, 0, state.objects.width - 2),
        y: clamp(actor.position.y - 1, 0, state.objects.height - 2),
      },
      width: 2,
      height: 2,
      active: true,
      solid: false,
      ttlTicks: 300,
      actionIds: [],
      tags: ['drop'],
    }
    const beforeDrop = snapshotPickupTotals(state)
    const spawned = spawnDynamicObjectFromBlueprint(state.objects, bp, state.tick, { checkOverlap: false })
    if (!spawned.ok) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, spawned.reason)
    }
    accountEvictedPickups(state, beforeDrop, spawned.evicted)
    const def = state.items.get(dropItem.itemId)
    const droppedChunk = removed.value.removed[0]
    updateRecord(state, dropId, rec => ({
      ...rec,
      object: {
        ...rec.object,
        mechanic: {
          kind: 'pickup',
          itemId: dropItem.itemId,
          quantity: dropItem.quantity,
          durability: droppedChunk?.durability ?? (def?.defaultDurability ?? null),
          respawnCooldownTicks: null,
          expiresAtTick: state.tick + 300,
          maxPickups: 1,
        },
      },
      pickup: { remainingQuantity: dropItem.quantity, pickupsTaken: 0, respawnAtTick: null },
    }))
    actor.inventory = removed.value.inventory
    actor.lastActionId = actionId
    pushEvent(state, { type: 'objectSpawned', actorId, objectId: dropId, actionId, detail: `Dropped ${dropItem.quantity}x ${dropItem.itemId}` })
    for (const evId of spawned.evicted) {
      pushEvent(state, { type: 'objectEvicted', actorId: null, objectId: evId, actionId: null, detail: 'retentionLimit' })
    }
    return { status: 'success', actionId, actorId, targetObjectId: dropId, reason: null, appliedEffects: 1, usedStrategy: null, rolledBack: false }
  }

  // Handle request assistance signal (bounded list).
  if (action.kind === 'requestAssistance') {
    if (options.failsExecution?.()) return failedAttempt()
    const reqId = `assist_${++state.eventSeq}`
    state.assistanceRequests.push({
      id: reqId,
      requesterId: actorId,
      objectId: targetObjectId ?? 'none',
      createdAtTick: state.tick,
      expiresAtTick: state.tick + 60,
      status: 'open',
    })
    while (state.assistanceRequests.length > MAX_ASSISTANCE_REQUESTS) {
      state.assistanceRequests.shift()
    }
    actor.stats = applyStatDelta(actor.stats, 'energy', -action.cost.energy)
    actor.lastActionId = actionId
    if (action.cost.cooldownTicks > 0) actor.cooldowns.set(actionId, state.tick + action.cost.cooldownTicks)
    pushEvent(state, { type: 'assistanceRequested', actorId, objectId: targetObjectId, actionId, detail: reqId })
    return { status: 'success', actionId, actorId, targetObjectId, reason: null, appliedEffects: 1, usedStrategy: 'coop', rolledBack: false }
  }

  // Mechanic-specific strict pre-checks.
  if (targetRec?.object.mechanic?.kind === 'pickup') {
    if (!targetRec.pickup || targetRec.pickup.remainingQuantity <= 0 || targetRec.expiredAtTick !== null) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, 'pickupDepleted')
    }
    const pick = targetRec.object.mechanic
    const added = addItemToInventory(actor.inventory, state.items, pick.itemId, targetRec.pickup.remainingQuantity, state.tick, {
      durability: pick.durability,
    })
    if (!added.ok) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, added.code)
    }
    if (options.failsExecution?.()) return failedAttempt()
    actor.inventory = added.value
    actor.stats = applyStatDelta(actor.stats, 'energy', -action.cost.energy)
    actor.lastActionId = actionId
    if (action.cost.cooldownTicks > 0) actor.cooldowns.set(actionId, state.tick + action.cost.cooldownTicks)
    const took = targetRec.pickup.remainingQuantity
    updateRecord(state, targetRec.object.id, rec => ({
      ...rec,
      object: { ...rec.object, active: false },
      pickup: {
        remainingQuantity: 0,
        pickupsTaken: (rec.pickup?.pickupsTaken ?? 0) + 1,
        respawnAtTick:
          pick.respawnCooldownTicks !== null && (pick.maxPickups === null || (rec.pickup?.pickupsTaken ?? 0) + 1 < pick.maxPickups)
            ? state.tick + pick.respawnCooldownTicks
            : null,
      },
    }))
    pushEvent(state, { type: 'itemTransferred', actorId, objectId: targetObjectId, actionId, detail: `Picked up ${took}x ${pick.itemId}` })
    return { status: 'success', actionId, actorId, targetObjectId, reason: null, appliedEffects: 1, usedStrategy: null, rolledBack: false }
  }

  if (targetRec?.object.mechanic?.kind === 'exchange') {
    const offer = targetRec.object.mechanic.offers.find(o => o.actionId === actionId)
    if (!offer) return rejectExecution(state, actorId, action, actionId, targetObjectId, 'unknownOffer')
    if (offer.expiresAtTick !== null && state.tick >= offer.expiresAtTick) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, 'offerExpired')
    }
    if (offer.window && !isPeriodicWindowOpen(offer.window, state.tick)) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, 'windowClosed')
    }
    const stock = targetRec.exchange?.remainingStockByOfferId[offer.id]
    if (stock !== null && stock !== undefined && stock <= 0) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, 'outOfStock')
    }
    const offerCd = targetRec.exchange?.cooldownUntilByOfferId[offer.id] ?? 0
    if (offerCd > state.tick) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, 'cooldown')
    }
    if (actor.stats.energy < offer.giveEnergy) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, 'insufficientEnergy')
    }
    const exchanged = applyAtomicInventoryExchange(actor.inventory, state.items, offer.giveItems, offer.receiveItems, state.tick)
    if (!exchanged.ok) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, exchanged.code)
    }
    const draft: EffectDraft = {
      stats: applyStatDelta(applyStatDelta(actor.stats, 'energy', -offer.giveEnergy), 'energy', offer.receiveEnergy),
      inventory: exchanged.value,
      clues: new Set(actor.clues),
      cooldowns: new Map(actor.cooldowns),
      objectActiveChanges: [],
      passageOpens: [],
      passageCloses: [],
      puzzleAdvances: [],
      puzzleResets: [],
      constructionStages: [],
      spawns: [],
      removals: [],
      opportunityClaims: [],
      spawnedItems: {},
      consumedItems: {},
      revealedClues: [],
    }
    for (const g of offer.giveItems) draft.consumedItems = bumpLedger(draft.consumedItems, g.itemId, g.quantity)
    for (const r of offer.receiveItems) draft.spawnedItems = bumpLedger(draft.spawnedItems, r.itemId, r.quantity)
    const fx = applyEffectsToDraft(state, offer.receiveEffects, draft)
    if (!fx.ok) return rejectExecution(state, actorId, action, actionId, targetObjectId, fx.reason)
    if (options.failsExecution?.()) return failedAttempt()
    commitDraft(state, actor, action, draft)
    updateRecord(state, targetRec.object.id, rec => ({
      ...rec,
      exchange: {
        remainingStockByOfferId: {
          ...rec.exchange!.remainingStockByOfferId,
          [offer.id]: stock === null || stock === undefined ? null : stock - 1,
        },
        cooldownUntilByOfferId: {
          ...rec.exchange!.cooldownUntilByOfferId,
          [offer.id]: state.tick + offer.cooldownTicks,
        },
      },
    }))
    pushEvent(state, { type: 'actionApplied', actorId, objectId: targetObjectId, actionId, detail: `Exchange ${offer.id}` })
    return { status: 'success', actionId, actorId, targetObjectId, reason: null, appliedEffects: offer.receiveItems.length + offer.receiveEffects.length, usedStrategy: 'exchange', rolledBack: false }
  }

  if (targetRec?.object.mechanic?.kind === 'coopSwitch') {
    const occ = evaluateCoopSwitchOccupancy(targetRec, state.objects, [...state.agents.values()])
    const range = action.prerequisites.maxPartnerDistance
    if (!occ.satisfied || (targetRec.object.mechanic.teamMode === 'sameTeam' && !actor.teamId) || !occ.activeHolderIds.includes(actorId) ||
        (options.partnerId && (options.partnerId === actorId || !occ.activeHolderIds.includes(options.partnerId))) ||
        (range !== null && occ.activeHolderIds.some(id => {
          const partner = state.agents.get(id)!
          return Math.hypot(partner.position.x - actor.position.x, partner.position.y - actor.position.y) > range
        }))) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, 'coopOccupancyNotMet')
    }
    const m = targetRec.object.mechanic
    const holdingSince = sameHolders(targetRec, occ) ? targetRec.coop?.holdingSinceTick ?? state.tick : state.tick
    if (state.tick - holdingSince + 1 < m.holdTicks) {
      updateRecord(state, targetRec.object.id, rec => ({
        ...rec,
        coop: {
          ...rec.coop!,
          holdingSinceTick: holdingSince,
          occupiedPlates: occ.occupiedPlates,
          activeHolderIds: occ.activeHolderIds,
        },
      }))
      return { status: 'partial', actionId, actorId, targetObjectId, reason: 'holdingPlates', appliedEffects: 0, usedStrategy: 'coop', rolledBack: false }
    }
  }

  if (targetRec?.object.mechanic?.kind === 'puzzle' && action.kind === 'puzzleStep') {
    const puzzle = targetRec.object.mechanic
    const step = puzzle.steps.find(s => s.actionId === actionId)
    if (!step) return rejectExecution(state, actorId, action, actionId, targetObjectId, 'unknownPuzzleStep')
    const pState = targetRec.puzzle!
    if (pState.completedStepIds.includes(step.id)) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, 'stepAlreadyDone')
    }
    const missingStep = step.requiredStepIds.find(req => !pState.completedStepIds.includes(req))
    if (missingStep) {
      actor.stats = applyStatDelta(actor.stats, 'energy', -step.stepPenaltyEnergy)
      if (step.resetOnWrongOrder) {
        updateRecord(state, targetRec.object.id, rec => ({
          ...rec,
          puzzle: { completedStepIds: [], solved: false, lastProgressTick: state.tick, resetCount: rec.puzzle!.resetCount + 1 },
        }))
        pushEvent(state, { type: 'puzzleReset', actorId, objectId: targetObjectId, actionId, detail: `Wrong order before ${missingStep}` })
      }
      return rejectExecution(state, actorId, action, actionId, targetObjectId, `wrongPuzzleOrder:${missingStep}`)
    }
    for (const c of step.requiredClueIds) {
      if (!actor.clues.has(c)) {
        return rejectExecution(state, actorId, action, actionId, targetObjectId, `missingClue:${c}`)
      }
    }
    if (!hasItems(actor.inventory, step.requiredItems, state.tick)) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, 'insufficientItems')
    }
    if (step.requiredToolKind) {
      const t = hasTools(actor.inventory, state.items, [{ toolKind: step.requiredToolKind, minDurability: 1, durabilityCost: 0 }], state.tick)
      if (!t.ok) return rejectExecution(state, actorId, action, actionId, targetObjectId, t.code)
    }
  }

  if (targetRec?.object.mechanic?.kind === 'timedOpportunity' && action.kind === 'claimOpportunity') {
    const opp = targetRec.object.mechanic
    const oState = targetRec.opportunity!
    if (state.tick < opp.startsAtTick) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, 'opportunityUpcoming')
    }
    if (oState.expired || state.tick >= opp.endsAtTick) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, 'opportunityExpired')
    }
    if (opp.window && !isPeriodicWindowOpen(opp.window, state.tick)) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, 'windowClosed')
    }
    if (oState.claimCount >= opp.maxClaims) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, 'opportunityExhausted')
    }
  }

  if (targetRec?.object.mechanic?.kind === 'constructionSite' && action.kind === 'buildStage') {
    const site = targetRec.object.mechanic
    const cState = targetRec.construction!
    if (cState.completed) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, 'siteAlreadyCompleted')
    }
    const nextStage = site.stages.find(s => !cState.completedStageIds.includes(s.id))
    if (!nextStage || nextStage.actionId !== actionId) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, 'wrongConstructionStage')
    }
    const sup = areSupportsActive(state.objects, [...site.requiredSupportIds, ...nextStage.requiredSupportIds])
    if (!sup.ok) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, `missingSupport:${sup.missing[0]}`)
    }
    if (!hasItems(actor.inventory, nextStage.requiredItems, state.tick)) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, 'insufficientItems')
    }
    if (nextStage.requiredToolKind) {
      const t = hasTools(actor.inventory, state.items, [{ toolKind: nextStage.requiredToolKind, minDurability: 1, durabilityCost: 0 }], state.tick)
      if (!t.ok) return rejectExecution(state, actorId, action, actionId, targetObjectId, t.code)
    }
    const isFinal = cState.completedStageIds.length + 1 >= site.stages.length
    if (isFinal && site.resultObject) {
      const bp = site.resultObject
      if (bp.position.x < 0 || bp.position.y < 0 || bp.position.x + bp.width > state.objects.width || bp.position.y + bp.height > state.objects.height) {
        return rejectExecution(state, actorId, action, actionId, targetObjectId, 'constructionOutOfBounds')
      }
      if (bp.solid && [...state.agents.values()].some(a => a.status === 'active' && circleOverlapsRect(a.position, a.radius, bp))) {
        return rejectExecution(state, actorId, action, actionId, targetObjectId, 'constructionOccupied')
      }
    }
  }

  if (action.kind === 'dismantleSite') {
    if (targetRec?.object.mechanic?.kind !== 'constructionSite' || !targetRec.construction?.completed) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, 'siteNotCompleted')
    }
  }

  if (targetRec?.object.mechanic?.kind === 'rest' && action.kind === 'rest') {
    const r = targetRec.object.mechanic
    const rState = targetRec.rest!
    if (r.maxUses !== null && rState.usesTaken >= r.maxUses) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, 'restDepleted')
    }
    if (rState.cooldownUntilTick > state.tick) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, 'cooldown')
    }
  }

  if (options.failsExecution?.()) return failedAttempt()
  // Sample uncertainty deterministically only after all preconditions pass.
  const u = action.uncertainty
  let outcome: 'success' | 'partial' | 'failure' = 'success'
  if (u.successProbability < 1) {
    const draw = options.forceDraw !== undefined
      ? clamp(options.forceDraw, 0, 1 - 1e-12)
      : actor.streams.get('execution').next()
    if (draw < u.successProbability) outcome = 'success'
    else if (draw < u.successProbability + u.partialProbability) outcome = 'partial'
    else outcome = 'failure'
  }

  const draft: EffectDraft = {
    stats: { ...actor.stats },
    inventory: cloneInventory(actor.inventory),
    clues: new Set(actor.clues),
    cooldowns: new Map(actor.cooldowns),
    objectActiveChanges: [],
    passageOpens: [],
    passageCloses: [],
    puzzleAdvances: [],
    puzzleResets: [],
    constructionStages: [],
    spawns: [],
    removals: [],
    opportunityClaims: [],
    spawnedItems: {},
    consumedItems: {},
    revealedClues: [],
  }

  // Charge base costs unless failure triggers refund.
  const chargeCosts = !(outcome === 'failure' && action.consequences.refundCostOnFailure)
  if (chargeCosts) {
    draft.stats = applyStatDelta(draft.stats, 'energy', -action.cost.energy)
    draft.stats = applyStatDelta(draft.stats, 'focus', -action.cost.focus)
    draft.stats = applyStatDelta(draft.stats, 'morale', -action.cost.morale)
    for (const item of action.cost.consumeItems) {
      const rem = removeItemFromInventory(draft.inventory, state.items, item.itemId, item.quantity, state.tick)
      if (!rem.ok) return rejectExecution(state, actorId, action, actionId, targetObjectId, rem.code)
      draft.inventory = rem.value.inventory
      draft.consumedItems = bumpLedger(draft.consumedItems, item.itemId, item.quantity)
    }
    for (const tool of action.cost.tools) {
      if (tool.durabilityCost > 0 || tool.consumeOnUse) {
        const worn = applyToolWear(draft.inventory, state.items, tool, state.tick)
        if (!worn.ok) return rejectExecution(state, actorId, action, actionId, targetObjectId, worn.code)
        draft.inventory = worn.value.inventory
      }
    }
  }

  const effects =
    outcome === 'success'
      ? (action.consequences.onSuccess.length > 0 ? action.consequences.onSuccess : action.expectedEffects)
      : outcome === 'partial'
        ? action.consequences.onPartial
        : action.consequences.onFailure

  // Prevent double-consuming items that are already declared in action.cost.consumeItems.
  const costItemIds = new Set(action.cost.consumeItems.map(c => c.itemId))
  const costToolKinds = new Set(action.cost.tools.filter(t => t.durabilityCost > 0 || t.consumeOnUse).map(t => t.toolKind))
  const filteredEffects = effects.filter(e => {
    if (e.op === 'consumeItem' && costItemIds.has(e.itemId)) return false
    if (e.op === 'damageTool' && costToolKinds.has(e.toolKind) && outcome === 'success') return false
    return true
  })

  const fx = applyEffectsToDraft(state, filteredEffects, draft)
  if (!fx.ok) {
    return rejectExecution(state, actorId, action, actionId, targetObjectId, fx.reason)
  }

  // Handle dismantle refund atomically.
  if (outcome === 'success' && action.kind === 'dismantleSite' && targetRec?.object.mechanic?.kind === 'constructionSite' && targetRec.construction?.completed) {
    const builtId = targetRec.construction.builtObjectId
    if (builtId) {
      const builtRec = state.objects.records.get(builtId)
      if (builtRec && isRecordSolid(builtRec) && [...state.agents.values()].some(a => a.status === 'active' && circleOverlapsRect(a.position, a.radius, builtRec.object))) {
        return rejectExecution(state, actorId, action, actionId, targetObjectId, 'occupied')
      }
      draft.removals.push(builtId)
    }
    for (const refund of targetRec.object.mechanic.dismantleRefundItems) {
      const add = addItemToInventory(draft.inventory, state.items, refund.itemId, refund.quantity, state.tick)
      if (!add.ok) return rejectExecution(state, actorId, action, actionId, targetObjectId, add.code)
      draft.inventory = add.value
      draft.spawnedItems = bumpLedger(draft.spawnedItems, refund.itemId, refund.quantity)
    }
    updateRecord(state, targetRec.object.id, rec => ({
      ...rec,
      construction: { completedStageIds: [], completed: false, builtObjectId: null, builtAtTick: null, dismantled: true },
    }))
    pushEvent(state, { type: 'constructionDismantled', actorId, objectId: targetObjectId, actionId, detail: 'dismantled' })
  }

  if (outcome === 'success' && action.kind === 'coopSwitch' && targetRec?.object.mechanic?.kind === 'coopSwitch') {
    const activation = applyEffectsToDraft(state, targetRec.object.mechanic.activationEffects, draft)
    if (!activation.ok) return rejectExecution(state, actorId, action, actionId, targetObjectId, activation.reason)
  }

  // Guard solidifying object updates against overlapping active agents.
  for (const ch of draft.objectActiveChanges) {
    const rec = state.objects.records.get(ch.id)
    if (rec && ch.value && rec.object.solid && !rec.object.active) {
      if ([...state.agents.values()].some(a => a.status === 'active' && circleOverlapsRect(a.position, a.radius, rec.object))) {
        return rejectExecution(state, actorId, action, actionId, targetObjectId, 'occupied')
      }
    }
  }

  commitDraft(state, actor, action, draft)

  if (outcome === 'success') {
    if (action.kind === 'dismantleSite') {
    if (targetRec?.object.mechanic?.kind !== 'constructionSite' || !targetRec.construction?.completed) {
      return rejectExecution(state, actorId, action, actionId, targetObjectId, 'siteNotCompleted')
    }
  }

  if (targetRec?.object.mechanic?.kind === 'rest' && action.kind === 'rest') {
      const r = targetRec.object.mechanic
      updateRecord(state, targetRec.object.id, rec => ({
        ...rec,
        rest: { usesTaken: rec.rest!.usesTaken + 1, cooldownUntilTick: state.tick + r.cooldownTicks },
      }))
    }
    if (targetRec?.object.mechanic?.kind === 'coopSwitch' && action.kind === 'coopSwitch') {
      const m = targetRec.object.mechanic
      const occ = evaluateCoopSwitchOccupancy(targetRec, state.objects, [...state.agents.values()])
      updateRecord(state, targetRec.object.id, rec => ({
        ...rec,
        coop: {
          active: true,
          holdingSinceTick: rec.coop?.holdingSinceTick ?? state.tick,
          latchedUntilTick: m.releaseMode === 'timedLatch' && m.latchDurationTicks !== null ? state.tick + m.latchDurationTicks : null,
          occupiedPlates: occ.occupiedPlates,
          activeHolderIds: occ.activeHolderIds,
        },
      }))
      state.assistanceRequests = state.assistanceRequests.map(r =>
        r.objectId === targetObjectId && r.status === 'open' && occ.activeHolderIds.includes(r.requesterId)
          ? { ...r, status: 'fulfilled' } : r)
      pushEvent(state, { type: 'coopActivated', actorId, objectId: targetObjectId, actionId, detail: `group:${m.groupId}` })
    }
    if (action.kind === 'inspect') actor.inspected.add(targetObjectId ?? actionId)
    pushEvent(state, { type: 'actionApplied', actorId, objectId: targetObjectId, actionId, detail: 'success' })
  } else if (outcome === 'partial') {
    pushEvent(state, { type: 'actionPartial', actorId, objectId: targetObjectId, actionId, detail: 'partial' })
  } else {
    actor.failures.set(actionId, Math.min(5, (actor.failures.get(actionId) ?? 0) + 1))
    actor.lastFailureTick = state.tick
    pushEvent(state, { type: 'actionFailed', actorId, objectId: targetObjectId, actionId, detail: 'failure' })
  }

  return {
    status: outcome,
    actionId,
    actorId,
    targetObjectId,
    reason: outcome === 'success' ? null : outcome,
    appliedEffects: filteredEffects.length,
    usedStrategy: action.strategy,
    rolledBack: false,
  }
}

function makeEmptyDraft(actor: EnvironmentAgent): EffectDraft {
  return {
    stats: { ...actor.stats },
    inventory: cloneInventory(actor.inventory),
    clues: new Set(actor.clues),
    cooldowns: new Map(actor.cooldowns),
    objectActiveChanges: [],
    passageOpens: [],
    passageCloses: [],
    puzzleAdvances: [],
    puzzleResets: [],
    constructionStages: [],
    spawns: [],
    removals: [],
    opportunityClaims: [],
    spawnedItems: {},
    consumedItems: {},
    revealedClues: [],
  }
}

function commitDraft(
  state: EnvironmentRuntimeState,
  actor: EnvironmentAgent,
  action: EnvironmentAction,
  draft: EffectDraft,
): void {
  actor.stats = draft.stats
  actor.inventory = draft.inventory
  actor.clues = draft.clues
  actor.cooldowns = draft.cooldowns
  actor.lastActionId = action.id
  if (action.cost.cooldownTicks > 0) {
    actor.cooldowns.set(action.id, Math.max(actor.cooldowns.get(action.id) ?? 0, state.tick + action.cost.cooldownTicks))
  }
  const spawned = { ...state.ledger.spawned }
  addTotals(spawned, draft.spawnedItems)
  const consumed = { ...state.ledger.consumed }
  addTotals(consumed, draft.consumedItems)
  state.ledger = { ...state.ledger, spawned, consumed }

  for (const ch of draft.objectActiveChanges) {
    updateRecord(state, ch.id, rec => ({ ...rec, object: { ...rec.object, active: ch.value } }))
  }
  for (const p of draft.passageOpens) {
    updateRecord(state, p.id, rec => ({
      ...rec,
      passage: { open: true, openedAtTick: state.tick, closesAtTick: state.tick + p.durationTicks, usedOnce: true, heldOpenByOccupant: false },
    }))
    pushEvent(state, { type: 'passageChanged', actorId: actor.id, objectId: p.id, actionId: action.id, detail: 'opened' })
  }
  for (const pid of draft.passageCloses) {
    const rec = state.objects.records.get(pid)
    if (!rec?.passage) continue
    const occupied = [...state.agents.values()].some(a => a.status === 'active' && circleOverlapsRect(a.position, a.radius, rec.object))
    if (occupied) {
      updateRecord(state, pid, r => ({ ...r, passage: { ...r.passage!, heldOpenByOccupant: true } }))
    } else {
      updateRecord(state, pid, r => ({ ...r, passage: { ...r.passage!, open: false, closesAtTick: null, heldOpenByOccupant: false } }))
      pushEvent(state, { type: 'passageChanged', actorId: actor.id, objectId: pid, actionId: action.id, detail: 'closed' })
    }
  }
  for (const rev of draft.revealedClues) {
    pushEvent(state, { type: 'clueRevealed', actorId: actor.id, objectId: rev.revealsObjectId, actionId: action.id, detail: rev.clueId })
  }
  for (const pa of draft.puzzleAdvances) {
    const rec = state.objects.records.get(pa.id)
    if (!rec?.puzzle || rec.object.mechanic?.kind !== 'puzzle') continue
    if (rec.puzzle.completedStepIds.includes(pa.stepId)) continue
    const completed = [...rec.puzzle.completedStepIds, pa.stepId]
    const solved = rec.object.mechanic.steps.every(s => completed.includes(s.id))
    updateRecord(state, pa.id, r => ({
      ...r,
      puzzle: { completedStepIds: completed, solved, lastProgressTick: state.tick, resetCount: r.puzzle!.resetCount },
      object: solved ? { ...r.object, active: false } : r.object,
    }))
    pushEvent(state, { type: 'puzzleAdvanced', actorId: actor.id, objectId: pa.id, actionId: action.id, detail: solved ? 'solved' : pa.stepId })
    if (solved && rec.object.mechanic.completionEffects.length > 0) {
      const bonus = makeEmptyDraft(actor)
      if (applyEffectsToDraft(state, rec.object.mechanic.completionEffects, bonus).ok) {
        commitDraft(state, actor, action, bonus)
      }
    }
  }
  for (const pid of draft.puzzleResets) {
    updateRecord(state, pid, r => ({
      ...r,
      puzzle: r.puzzle ? { completedStepIds: [], solved: false, lastProgressTick: state.tick, resetCount: r.puzzle.resetCount + 1 } : null,
      object: { ...r.object, active: true },
    }))
    pushEvent(state, { type: 'puzzleReset', actorId: actor.id, objectId: pid, actionId: action.id, detail: 'reset' })
  }
  for (const sid of draft.constructionStages) {
    const rec = state.objects.records.get(sid)
    if (!rec?.construction || rec.object.mechanic?.kind !== 'constructionSite') continue
    const site = rec.object.mechanic
    const nextStage = site.stages.find(s => !rec.construction!.completedStageIds.includes(s.id))
    if (!nextStage) continue
    const completedStages = [...rec.construction.completedStageIds, nextStage.id]
    const done = completedStages.length >= site.stages.length
    let builtId: string | null = rec.construction.builtObjectId
    if (done && site.resultObject) {
      const bp = site.builtTtlTicks !== null ? { ...site.resultObject, ttlTicks: site.builtTtlTicks } : site.resultObject
      const beforeSpawn = snapshotPickupTotals(state)
      const spawned = spawnDynamicObjectFromBlueprint(state.objects, bp, state.tick, { checkOverlap: false })
      if (spawned.ok) {
        accountEvictedPickups(state, beforeSpawn, spawned.evicted)
        builtId = bp.id
        pushEvent(state, { type: 'objectSpawned', actorId: actor.id, objectId: bp.id, actionId: action.id, detail: 'construction' })
        for (const evId of spawned.evicted) {
          pushEvent(state, { type: 'objectEvicted', actorId: null, objectId: evId, actionId: null, detail: 'retentionLimit' })
        }
      }
    }
    updateRecord(state, sid, r => ({
      ...r,
      construction: {
        completedStageIds: completedStages,
        completed: done,
        builtObjectId: builtId,
        builtAtTick: done ? state.tick : null,
        dismantled: false,
      },
      object: done ? { ...r.object, active: false } : r.object,
    }))
    pushEvent(state, {
      type: done ? 'constructionCompleted' : 'constructionAdvanced',
      actorId: actor.id,
      objectId: sid,
      actionId: action.id,
      detail: nextStage.id,
    })
  }
  for (const bp of draft.spawns) {
    const beforeSpawn = snapshotPickupTotals(state)
    const spawned = spawnDynamicObjectFromBlueprint(state.objects, bp, state.tick, { checkOverlap: false })
    if (spawned.ok) {
      accountEvictedPickups(state, beforeSpawn, spawned.evicted)
      pushEvent(state, { type: 'objectSpawned', actorId: actor.id, objectId: bp.id, actionId: action.id, detail: 'effect' })
      for (const evId of spawned.evicted) {
        pushEvent(state, { type: 'objectEvicted', actorId: null, objectId: evId, actionId: null, detail: 'retentionLimit' })
      }
    }
  }
  for (const rid of draft.removals) {
    const target = state.objects.records.get(rid)
    if (target && !target.object.permanent) {
      state.objects.records.delete(rid)
      recordTombstone(state.objects, { objectId: rid, kind: target.object.kind, expiredAtTick: state.tick, reason: 'removed' })
    }
  }
  for (const oid of draft.opportunityClaims) {
    const rec = state.objects.records.get(oid)
    if (!rec?.opportunity || rec.object.mechanic?.kind !== 'timedOpportunity') continue
    const nextClaims = rec.opportunity.claimCount + 1
    const exhausted = nextClaims >= rec.object.mechanic.maxClaims
    updateRecord(state, oid, r => ({
      ...r,
      opportunity: {
        claimCount: nextClaims,
        claimedBy: [...r.opportunity!.claimedBy, actor.id],
        expired: exhausted,
        missedApplied: r.opportunity!.missedApplied,
      },
      expiredAtTick: exhausted ? state.tick : r.expiredAtTick,
      object: exhausted ? { ...r.object, active: false } : r.object,
    }))
    pushEvent(state, { type: 'opportunityClaimed', actorId: actor.id, objectId: oid, actionId: action.id, detail: `claim:${nextClaims}` })
  }
}

function sameHolders(record: DynamicObjectRecord, occupancy: ReturnType<typeof evaluateCoopSwitchOccupancy>) {
  return occupancy.activeHolderIds.every((id, i) => id === record.coop?.activeHolderIds[i] &&
    occupancy.occupiedPlates[i] === record.coop?.occupiedPlates[i])
}

/**
 * Advance dynamic environment mechanics by one deterministic logical tick:
 * moving obstacles, temporary passages, cooperative switch latches, puzzle idle resets,
 * pickup respawns, timed opportunities, inventory/object expiry, and bounded retention.
 */
export function stepEnvironmentTick(state: EnvironmentRuntimeState): void {
  state.tick += 1
  const tick = state.tick
  const activeAgents = [...state.agents.values()].filter(a => a.status === 'active')

  // 1. Moving obstacles (drift-free pose solver with safe separation / yield policy).
  for (const [id, rec] of [...state.objects.records.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const m = rec.object.mechanic
    if (!m || m.kind !== 'movingObstacle' || !rec.object.active) continue
    const nextPose = computeMovingObstaclePose(m, tick)
    const nextRect = { ...rec.object, position: nextPose.position }
    const overlapping = activeAgents.filter(a => circleOverlapsRect(a.position, a.radius, nextRect))
    if (overlapping.length > 0 && m.pushPolicy === 'yield') {
      pushEvent(state, { type: 'obstacleYielded', actorId: overlapping[0]!.id, objectId: id, actionId: null, detail: 'yielded' })
      continue
    }
    if (overlapping.length > 0 && (m.pushPolicy === 'separate' || m.pushPolicy === 'block')) {
      let blockedByPin = false
      const moves: { agent: EnvironmentAgent; exit: { x: number; y: number } }[] = []
      for (const a of overlapping) {
        const exit = findSafeSeparationPoint(a, nextRect, state.objects)
        if (!exit) {
          blockedByPin = true
          break
        }
        moves.push({ agent: a, exit })
      }
      if (blockedByPin) {
        pushEvent(state, { type: 'obstacleYielded', actorId: overlapping[0]!.id, objectId: id, actionId: null, detail: 'pinnedAgent' })
        continue
      }
      for (const mv of moves) {
        mv.agent.position = mv.exit
        mv.agent.velocity = { x: 0, y: 0 }
        pushEvent(state, { type: 'obstacleSeparated', actorId: mv.agent.id, objectId: id, actionId: null, detail: 'separated' })
      }
    }
    state.objects.records.set(id, { ...rec, object: nextRect, obstaclePose: nextPose })
  }

  // 2. Temporary passages (scheduled windows, expiry, safe occupant policy).
  for (const [id, rec] of [...state.objects.records.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const m = rec.object.mechanic
    if (!m || m.kind !== 'temporaryPassage' || !rec.passage) continue
    const wantOpen = m.window
      ? isPeriodicWindowOpen(m.window, tick)
      : rec.passage.closesAtTick !== null && tick < rec.passage.closesAtTick
    if (wantOpen && !rec.passage.open) {
      updateRecord(state, id, r => ({
        ...r,
        passage: { ...r.passage!, open: true, openedAtTick: tick, heldOpenByOccupant: false },
      }))
      pushEvent(state, { type: 'passageChanged', actorId: null, objectId: id, actionId: null, detail: 'opened' })
    } else if (!wantOpen && rec.passage.open) {
      const occupants = activeAgents.filter(a => circleOverlapsRect(a.position, a.radius, rec.object))
      if (occupants.length > 0) {
        if (m.occupiedPolicy === 'evacuate') {
          let allClear = true
          const plan: { agent: EnvironmentAgent; exit: { x: number; y: number } }[] = []
          for (const occ of occupants) {
            const exit = findSafeSeparationPoint(occ, rec.object, state.objects, m.safeExitPoints)
            if (!exit) {
              allClear = false
              break
            }
            plan.push({ agent: occ, exit })
          }
          if (allClear) {
            for (const item of plan) {
              item.agent.position = item.exit
              item.agent.velocity = { x: 0, y: 0 }
            }
            updateRecord(state, id, r => ({
              ...r,
              passage: { ...r.passage!, open: false, closesAtTick: null, heldOpenByOccupant: false },
            }))
            pushEvent(state, { type: 'passageChanged', actorId: null, objectId: id, actionId: null, detail: 'evacuatedClosed' })
            continue
          }
        }
        updateRecord(state, id, r => ({ ...r, passage: { ...r.passage!, heldOpenByOccupant: true } }))
      } else {
        updateRecord(state, id, r => ({
          ...r,
          passage: { ...r.passage!, open: false, closesAtTick: null, heldOpenByOccupant: false },
        }))
        pushEvent(state, { type: 'passageChanged', actorId: null, objectId: id, actionId: null, detail: 'closed' })
      }
    }
  }

  // 3. Cooperative switch occupancy tracking & latch expiry.
  for (const [id, rec] of [...state.objects.records.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const m = rec.object.mechanic
    if (!m || m.kind !== 'coopSwitch' || !rec.coop) continue
    const occ = evaluateCoopSwitchOccupancy(rec, state.objects, [...state.agents.values()])
    const latchExpired = m.releaseMode === 'timedLatch' && rec.coop.latchedUntilTick !== null && tick >= rec.coop.latchedUntilTick
    const releaseNow =
      (m.releaseMode === 'resetOnRelease' && rec.coop.active && !occ.satisfied) ||
      (latchExpired && !occ.satisfied)
    if (releaseNow) {
      updateRecord(state, id, r => ({
        ...r,
        coop: { active: false, holdingSinceTick: null, latchedUntilTick: null, occupiedPlates: occ.occupiedPlates, activeHolderIds: occ.activeHolderIds },
      }))
      pushEvent(state, { type: 'coopReleased', actorId: null, objectId: id, actionId: null, detail: 'released' })
    } else {
      updateRecord(state, id, r => ({
        ...r,
        coop: {
          ...r.coop!,
          holdingSinceTick: occ.satisfied ? (sameHolders(r, occ) ? r.coop!.holdingSinceTick ?? tick : tick) : null,
          occupiedPlates: occ.occupiedPlates,
          activeHolderIds: occ.activeHolderIds,
        },
      }))
    }
  }

  // 4. Puzzle idle reset.
  for (const [id, rec] of [...state.objects.records.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const m = rec.object.mechanic
    if (!m || m.kind !== 'puzzle' || !rec.puzzle || rec.puzzle.solved) continue
    if (m.resetIdleTicks !== null && rec.puzzle.lastProgressTick !== null && rec.puzzle.completedStepIds.length > 0 &&
        tick - rec.puzzle.lastProgressTick >= m.resetIdleTicks) {
      updateRecord(state, id, r => ({
        ...r,
        puzzle: { completedStepIds: [], solved: false, lastProgressTick: null, resetCount: r.puzzle!.resetCount + 1 },
      }))
      pushEvent(state, { type: 'puzzleReset', actorId: null, objectId: id, actionId: null, detail: 'idleExpiry' })
    }
  }

  // 5. Pickup respawn and expiry.
  for (const [id, rec] of [...state.objects.records.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const m = rec.object.mechanic
    if (!m || m.kind !== 'pickup' || !rec.pickup) continue
    if (m.expiresAtTick !== null && tick >= m.expiresAtTick && rec.expiredAtTick === null) {
      if (rec.pickup.remainingQuantity > 0) {
        state.ledger = { ...state.ledger, expired: bumpLedger(state.ledger.expired, m.itemId, rec.pickup.remainingQuantity) }
        pushEvent(state, { type: 'itemExpired', actorId: null, objectId: id, actionId: null, detail: `${rec.pickup.remainingQuantity}x ${m.itemId}` })
      }
      updateRecord(state, id, r => ({
        ...r,
        expiredAtTick: tick,
        object: { ...r.object, active: false },
        pickup: { ...r.pickup!, remainingQuantity: 0, respawnAtTick: null },
      }))
      continue
    }
    if (rec.pickup.remainingQuantity === 0 && rec.pickup.respawnAtTick !== null && tick >= rec.pickup.respawnAtTick) {
      state.ledger = { ...state.ledger, spawned: bumpLedger(state.ledger.spawned, m.itemId, m.quantity) }
      updateRecord(state, id, r => ({
        ...r,
        object: { ...r.object, active: true },
        pickup: { ...r.pickup!, remainingQuantity: m.quantity, respawnAtTick: null },
      }))
    }
  }

  // 6. Timed opportunity expiry.
  for (const [id, rec] of [...state.objects.records.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const m = rec.object.mechanic
    if (!m || m.kind !== 'timedOpportunity' || !rec.opportunity) continue
    if (!rec.opportunity.expired && tick >= m.endsAtTick) {
      updateRecord(state, id, r => ({
        ...r,
        expiredAtTick: tick,
        object: { ...r.object, active: false },
        opportunity: { ...r.opportunity!, expired: true, missedApplied: true },
      }))
      if (rec.opportunity.claimCount === 0 && m.missedConsequences.length > 0) {
        for (const agent of activeAgents) {
          const d = makeEmptyDraft(agent)
          if (applyEffectsToDraft(state, m.missedConsequences, d).ok) {
            agent.stats = d.stats
          }
        }
      }
      pushEvent(state, { type: 'opportunityExpired', actorId: null, objectId: id, actionId: null, detail: 'expired' })
    }
  }

  // 7. Dynamic object expiry.
  for (const [id, rec] of [...state.objects.records.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (rec.object.permanent || rec.expiredAtTick !== null) continue
    if (rec.object.expiresAtTick !== null && tick >= rec.object.expiresAtTick) {
      updateRecord(state, id, r => ({ ...r, expiredAtTick: tick, object: { ...r.object, active: false } }))
      if (rec.object.dynamic) {
        state.objects.records.delete(id)
        recordTombstone(state.objects, { objectId: id, kind: rec.object.kind, expiredAtTick: tick, reason: 'expired' })
        pushEvent(state, { type: 'objectEvicted', actorId: null, objectId: id, actionId: null, detail: 'expired' })
      }
    }
  }

  // 8. Inventory item expiry & assistance request expiry.
  for (const agent of state.agents.values()) {
    const res = expireInventoryItems(agent.inventory, tick)
    if (res.expired.length > 0) {
      agent.inventory = res.inventory
      let expiredMap = { ...state.ledger.expired }
      for (const entry of res.expired) {
        expiredMap = bumpLedger(expiredMap, entry.itemId, entry.quantity)
        pushEvent(state, { type: 'itemExpired', actorId: agent.id, objectId: null, actionId: null, detail: `${entry.quantity}x ${entry.itemId}` })
      }
      state.ledger = { ...state.ledger, expired: expiredMap }
    }
  }
  state.assistanceRequests = state.assistanceRequests
    .map(r => (r.status === 'open' && tick >= r.expiresAtTick ? { ...r, status: 'expired' as const } : r))
    .filter(r => r.status === 'open' || tick - r.expiresAtTick < 60)

  // 9. Bounded dynamic retention.
  const beforeEvict = snapshotPickupTotals(state)
  const evicted = enforceDynamicRetention(state.objects, tick)
  accountEvictedPickups(state, beforeEvict, evicted)
  for (const evId of evicted) {
    pushEvent(state, { type: 'objectEvicted', actorId: null, objectId: evId, actionId: null, detail: 'retentionLimit' })
  }
}

export function auditEnvironmentInvariants(state: EnvironmentRuntimeState): EnvironmentInvariantAudit {
  const issues: string[] = []
  const worldAudit = auditWorldObjectInvariants(state.objects, [...state.agents.values()])
  if (!worldAudit.ok) issues.push(...worldAudit.issues)

  const inventories: AgentInventory[] = []
  for (const agent of state.agents.values()) {
    inventories.push(agent.inventory)
    const invAudit = auditInventoryInvariants(agent.inventory, state.items)
    if (!invAudit.ok) {
      for (const msg of invAudit.issues) issues.push(`${agent.id}: ${msg}`)
    }
    for (const [k, v] of Object.entries(agent.stats)) {
      if (!Number.isFinite(v) || v < 0 || v > 1) {
        issues.push(`${agent.id}: stat '${k}' out of [0,1] (${v})`)
      }
    }
  }

  const conservation = auditItemConservation({
    initialWorldTotals: state.initialWorldTotals,
    inventories,
    worldPickupTotals: collectWorldPickupTotals(state),
    ledger: state.ledger,
  })
  if (!conservation.ok) issues.push(...conservation.issues)

  if (state.events.length > state.retentionLimits.maxEvents) {
    issues.push(`Events ${state.events.length} exceed maxEvents ${state.retentionLimits.maxEvents}`)
  }
  if (countDynamicObjects(state.objects) > state.retentionLimits.maxDynamicObjects) {
    issues.push(`Dynamic objects exceed maxDynamicObjects ${state.retentionLimits.maxDynamicObjects}`)
  }
  return { ok: issues.length === 0, issues }
}

export function serializeEnvironmentState(state: EnvironmentRuntimeState): SerializedEnvironmentState {
  const payload: SerializedEnvironmentState = {
    kind: 'environmentRuntimeState',
    version: 1,
    scenarioId: state.scenario.id,
    tick: state.tick,
    eventSeq: state.eventSeq,
    dynamicDropSeq: state.dynamicDropSeq,
    ledger: state.ledger,
    events: state.events,
    assistanceRequests: state.assistanceRequests,
    tombstones: state.objects.tombstones,
    objects: [...state.objects.records.values()]
      .sort((a, b) => (a.object.id < b.object.id ? -1 : 1))
      .map(rec => ({ id: rec.object.id, state: rec })),
    agents: [...state.agents.values()]
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map(a => ({
        id: a.id,
        position: a.position,
        velocity: a.velocity,
        stats: a.stats,
        status: a.status,
        streams: a.streams.serialize(),
        inventory: a.inventory,
        clues: [...a.clues].sort(),
        cooldowns: [...a.cooldowns.entries()].sort(([x], [y]) => (x < y ? -1 : 1)),
        failures: [...a.failures.entries()].sort(([x], [y]) => (x < y ? -1 : 1)),
        inspected: [...a.inspected].sort(),
        lastActionId: a.lastActionId,
        lastFailureTick: a.lastFailureTick,
      })),
  }
  return JSON.parse(JSON.stringify(payload)) as SerializedEnvironmentState
}

export function restoreEnvironmentState(
  scenario: EnvironmentScenario,
  serialized: SerializedEnvironmentState,
): EnvironmentRuntimeState {
  if (serialized.kind !== 'environmentRuntimeState' || serialized.version !== 1 || serialized.scenarioId !== scenario.id) {
    throw new Error('Incompatible serialized environment state')
  }
  const fresh = createEnvironmentRuntime(scenario)
  fresh.tick = serialized.tick
  fresh.eventSeq = serialized.eventSeq
  fresh.dynamicDropSeq = serialized.dynamicDropSeq
  fresh.ledger = JSON.parse(JSON.stringify(serialized.ledger)) as typeof fresh.ledger
  fresh.events = serialized.events.map(e => ({ ...e }))
  fresh.assistanceRequests = serialized.assistanceRequests.map(r => ({ ...r }))
  fresh.objects.records.clear()
  for (const row of serialized.objects) {
    fresh.objects.records.set(row.id, JSON.parse(JSON.stringify(row.state)) as DynamicObjectRecord)
  }
  fresh.objects.tombstones.length = 0
  for (const tb of serialized.tombstones) fresh.objects.tombstones.push({ ...tb })
  for (const row of serialized.agents) {
    const agent = fresh.agents.get(row.id)
    if (!agent) throw new Error(`Unknown agent in serialized state: ${row.id}`)
    if (row.streams) {
      const streams = NamedStreams.restore(row.streams)
      if (streams.seed !== scenario.seed || streams.owner !== agent.id) throw new Error('Environment stream mismatch')
      agent.streams = streams
    }
    agent.position = { ...row.position }
    agent.velocity = { ...row.velocity }
    agent.stats = { ...row.stats }
    agent.status = row.status
    agent.inventory = cloneInventory(row.inventory)
    agent.clues = new Set(row.clues)
    agent.cooldowns = new Map(row.cooldowns)
    agent.failures = new Map(row.failures)
    agent.inspected = new Set(row.inspected)
    agent.lastActionId = row.lastActionId
    agent.lastFailureTick = row.lastFailureTick
  }
  return fresh
}

export function getEnvironmentObject(state: EnvironmentRuntimeState, id: string): EnvironmentObject | null {
  return state.objects.records.get(id)?.object ?? null
}
