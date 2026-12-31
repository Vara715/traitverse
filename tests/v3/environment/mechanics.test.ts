import { describe, expect, it } from 'vitest'
import {
  auditEnvironmentInvariants,
  createEnvironmentRuntime,
  executeEnvironmentAction,
  getEnvironmentObject,
  restoreEnvironmentState,
  serializeEnvironmentState,
  stepEnvironmentTick,
} from '../../../packages/core/src/environment/index'
import {
  addItemToInventory,
  applyAtomicInventoryExchange,
  auditInventoryInvariants,
  countItemQuantity,
  createEmptyInventory,
  createItemCatalog,
  repairToolInInventory,
  transferItemsBetweenInventories,
} from '../../../packages/core/src/inventory/index'
import { computeMovingObstaclePose, countDynamicObjects } from '../../../packages/core/src/objects/index'
import {
  BARRIER_ALTERNATE_SCENARIO,
  COOP_BRIDGE_SCENARIO,
  MOVING_OBSTACLE_TIMING_SCENARIO,
  MULTI_SOLUTION_VAULT_SCENARIO,
  PUZZLE_CHAIN_SCENARIO,
  SHARED_ITEM_DEFS,
  SURVIVAL_EXCHANGE_SCENARIO,
} from '../../../packages/content/src/scenarios/v3/index'

function moveAgentTo(
  state: ReturnType<typeof createEnvironmentRuntime>,
  agentId: 'agent:ada' | 'agent:sol',
  objectId: string,
): void {
  const agent = state.agents.get(agentId)!
  const obj = getEnvironmentObject(state, objectId)!
  agent.position = { x: obj.position.x + obj.width / 2, y: obj.position.y + obj.height / 2 }
}

describe('multi-solution barriers across fixtures', () => {
  it('executes all 5 genuinely different solutions to vault_gate in MULTI_SOLUTION_VAULT_SCENARIO', () => {
    // 1. Key solution.
    const sKey = createEnvironmentRuntime(MULTI_SOLUTION_VAULT_SCENARIO)
    moveAgentTo(sKey, 'agent:ada', 'keycard_pickup')
    expect(executeEnvironmentAction(sKey, 'agent:ada', 'take_keycard').status).toBe('success')
    expect(countItemQuantity(sKey.agents.get('agent:ada')!.inventory, 'vault_key')).toBe(1)
    moveAgentTo(sKey, 'agent:ada', 'vault_gate')
    expect(executeEnvironmentAction(sKey, 'agent:ada', 'unlock_vault_key').status).toBe('success')
    expect(getEnvironmentObject(sKey, 'vault_gate')!.active).toBe(false)
    expect(countItemQuantity(sKey.agents.get('agent:ada')!.inventory, 'vault_key')).toBe(0)
    expect(auditEnvironmentInvariants(sKey).ok).toBe(true)

    // 2. Tool solution with deterministic uncertainty (success, partial, failure).
    const sToolOk = createEnvironmentRuntime(MULTI_SOLUTION_VAULT_SCENARIO)
    moveAgentTo(sToolOk, 'agent:ada', 'prybar_pickup')
    expect(executeEnvironmentAction(sToolOk, 'agent:ada', 'take_prybar').status).toBe('success')
    moveAgentTo(sToolOk, 'agent:ada', 'vault_gate')
    expect(executeEnvironmentAction(sToolOk, 'agent:ada', 'breach_vault_tool', { forceDraw: 0.1 }).status).toBe('success')
    expect(getEnvironmentObject(sToolOk, 'vault_gate')!.active).toBe(false)
    const pry = sToolOk.agents.get('agent:ada')!.inventory.entries.find(e => e.itemId === 'prybar')!
    expect(pry.durability).toBe(2)

    const sToolFail = createEnvironmentRuntime(MULTI_SOLUTION_VAULT_SCENARIO)
    moveAgentTo(sToolFail, 'agent:ada', 'prybar_pickup')
    executeEnvironmentAction(sToolFail, 'agent:ada', 'take_prybar')
    moveAgentTo(sToolFail, 'agent:ada', 'vault_gate')
    const moraleBefore = sToolFail.agents.get('agent:ada')!.stats.morale
    expect(executeEnvironmentAction(sToolFail, 'agent:ada', 'breach_vault_tool', { forceDraw: 0.99 }).status).toBe('failure')
    expect(getEnvironmentObject(sToolFail, 'vault_gate')!.active).toBe(true)
    expect(sToolFail.agents.get('agent:ada')!.stats.morale).toBeCloseTo(moraleBefore - 0.08)

    const sToolPartial = createEnvironmentRuntime(MULTI_SOLUTION_VAULT_SCENARIO)
    moveAgentTo(sToolPartial, 'agent:ada', 'prybar_pickup')
    executeEnvironmentAction(sToolPartial, 'agent:ada', 'take_prybar')
    moveAgentTo(sToolPartial, 'agent:ada', 'vault_gate')
    expect(executeEnvironmentAction(sToolPartial, 'agent:ada', 'breach_vault_tool', { forceDraw: 0.9 }).status).toBe('partial')
    expect(getEnvironmentObject(sToolPartial, 'vault_gate')!.active).toBe(true)

    // 3. Exchange solution.
    const sExch = createEnvironmentRuntime(MULTI_SOLUTION_VAULT_SCENARIO)
    moveAgentTo(sExch, 'agent:ada', 'token_pickup')
    expect(executeEnvironmentAction(sExch, 'agent:ada', 'take_token').status).toBe('success')
    moveAgentTo(sExch, 'agent:ada', 'kiosk_exchange')
    expect(executeEnvironmentAction(sExch, 'agent:ada', 'trade_override_pass').status).toBe('success')
    expect(countItemQuantity(sExch.agents.get('agent:ada')!.inventory, 'override_pass')).toBe(1)
    moveAgentTo(sExch, 'agent:ada', 'vault_gate')
    expect(executeEnvironmentAction(sExch, 'agent:ada', 'unlock_vault_override').status).toBe('success')
    expect(getEnvironmentObject(sExch, 'vault_gate')!.active).toBe(false)
    expect(auditEnvironmentInvariants(sExch).ok).toBe(true)

    // 4. Supported construction bypass solution.
    const sBuild = createEnvironmentRuntime(MULTI_SOLUTION_VAULT_SCENARIO)
    moveAgentTo(sBuild, 'agent:ada', 'plank_pickup')
    expect(executeEnvironmentAction(sBuild, 'agent:ada', 'take_planks').status).toBe('success')
    moveAgentTo(sBuild, 'agent:ada', 'bypass_site')
    expect(executeEnvironmentAction(sBuild, 'agent:ada', 'build_bypass').status).toBe('success')
    expect(getEnvironmentObject(sBuild, 'built_bypass_bridge')?.active).toBe(true)
    expect(auditEnvironmentInvariants(sBuild).ok).toBe(true)

    // 5. Temporary passage reroute solution.
    const sReroute = createEnvironmentRuntime(MULTI_SOLUTION_VAULT_SCENARIO)
    moveAgentTo(sReroute, 'agent:ada', 'passage_lever')
    expect(executeEnvironmentAction(sReroute, 'agent:ada', 'open_side_passage').status).toBe('success')
    expect(sReroute.objects.records.get('side_passage')!.passage!.open).toBe(true)
    expect(executeEnvironmentAction(sReroute, 'agent:ada', 'reroute_side').status).toBe('success')
    expect(auditEnvironmentInvariants(sReroute).ok).toBe(true)
  })

  it('executes all 3 alternate solutions to vault_gate in BARRIER_ALTERNATE_SCENARIO', () => {
    // 1. Multi-step puzzle solution.
    const sPuzzle = createEnvironmentRuntime(BARRIER_ALTERNATE_SCENARIO)
    moveAgentTo(sPuzzle, 'agent:ada', 'lock_puzzle')
    expect(executeEnvironmentAction(sPuzzle, 'agent:ada', 'puzzle_step_2').status).toBe('rejected')
    expect(executeEnvironmentAction(sPuzzle, 'agent:ada', 'puzzle_step_1').status).toBe('success')
    expect(executeEnvironmentAction(sPuzzle, 'agent:ada', 'puzzle_step_2').status).toBe('success')
    expect(getEnvironmentObject(sPuzzle, 'vault_gate')!.active).toBe(false)

    // 2. Cooperative dual-plate switch solution (single agent rejected!).
    const sCoop = createEnvironmentRuntime(BARRIER_ALTERNATE_SCENARIO)
    moveAgentTo(sCoop, 'agent:ada', 'alpha_plate')
    expect(executeEnvironmentAction(sCoop, 'agent:ada', 'coop_open_vault').status).toBe('rejected')
    moveAgentTo(sCoop, 'agent:sol', 'beta_plate')
    expect(executeEnvironmentAction(sCoop, 'agent:ada', 'coop_open_vault').status).toBe('success')
    expect(getEnvironmentObject(sCoop, 'vault_gate')!.active).toBe(false)

    // 3. Timed opportunity key solution (upcoming rejected, open claimable, expired rejected).
    const sTimed = createEnvironmentRuntime(BARRIER_ALTERNATE_SCENARIO)
    moveAgentTo(sTimed, 'agent:ada', 'maintenance_hatch')
    expect(executeEnvironmentAction(sTimed, 'agent:ada', 'claim_hatch_opp').status).toBe('rejected')
    for (let t = 0; t < 8; t++) stepEnvironmentTick(sTimed)
    expect(executeEnvironmentAction(sTimed, 'agent:ada', 'claim_hatch_opp').status).toBe('success')
    moveAgentTo(sTimed, 'agent:ada', 'vault_gate')
    expect(executeEnvironmentAction(sTimed, 'agent:ada', 'unlock_vault_hatch').status).toBe('success')
    expect(getEnvironmentObject(sTimed, 'vault_gate')!.active).toBe(false)
    expect(auditEnvironmentInvariants(sTimed).ok).toBe(true)
  })
})

describe('inventory, tools, exchanges, transfers, and retention invariants', () => {
  it('enforces slot/weight limits, atomic 1-for-1 swaps, tool repair, and conservation', () => {
    const catalog = createItemCatalog(SHARED_ITEM_DEFS)
    let inv = createEmptyInventory('agent:ada', { maxSlots: 2, maxWeight: 5 })
    const add1 = addItemToInventory(inv, catalog, 'prybar', 1, 0, { durability: 1 })
    expect(add1.ok).toBe(true)
    if (!add1.ok) return
    inv = add1.value
    const add2 = addItemToInventory(inv, catalog, 'plank', 1, 0)
    expect(add2.ok).toBe(true)
    if (!add2.ok) return
    inv = add2.value
    // Exceeds slot limit (3 > 2).
    expect(addItemToInventory(inv, catalog, 'vault_key', 1, 0).ok).toBe(false)
    // Exceeds weight limit (5 + 2 = 7 > 5).
    expect(addItemToInventory(inv, catalog, 'plank', 1, 0).ok).toBe(false)

    // Atomic swap succeeds even when inventory is full!
    const swapped = applyAtomicInventoryExchange(
      inv,
      catalog,
      [{ itemId: 'plank', quantity: 1 }],
      [{ itemId: 'token', quantity: 2 }],
      0,
    )
    expect(swapped.ok).toBe(true)
    if (!swapped.ok) return
    expect(countItemQuantity(swapped.value, 'token')).toBe(2)
    expect(countItemQuantity(swapped.value, 'plank')).toBe(0)

    // Tool repair restores durability up to maxDurability.
    const repaired = repairToolInInventory(swapped.value, catalog, 'prybar', 5, 1)
    expect(repaired.ok).toBe(true)
    if (!repaired.ok) return
    expect(repaired.value.restored).toBe(2)
    expect(auditInventoryInvariants(repaired.value.inventory, catalog).ok).toBe(true)

    // Atomic peer transfer fails without mutating sender if receiver lacks room.
    const smallReceiver = createEmptyInventory('agent:sol', { maxSlots: 1, maxWeight: 1 })
    expect(transferItemsBetweenInventories(repaired.value.inventory, smallReceiver, catalog, [{ itemId: 'prybar', quantity: 1 }], 2).ok).toBe(false)
    expect(countItemQuantity(repaired.value.inventory, 'prybar')).toBe(1)
  })

  it('preserves exchange stock, market windows, item expiry, handoff, and bounded dynamic drops', () => {
    const state = createEnvironmentRuntime(SURVIVAL_EXCHANGE_SCENARIO)
    moveAgentTo(state, 'agent:ada', 'ration_crate')
    expect(executeEnvironmentAction(state, 'agent:ada', 'take_ration').status).toBe('success')
    moveAgentTo(state, 'agent:ada', 'cell_pickup')
    expect(executeEnvironmentAction(state, 'agent:ada', 'take_cell').status).toBe('success')
    expect(countItemQuantity(state.agents.get('agent:ada')!.inventory, 'perishable_cell')).toBe(1)

    // Hand off 1 ration to Sol (place close together).
    const ada = state.agents.get('agent:ada')!
    const sol = state.agents.get('agent:sol')!
    sol.position = { x: ada.position.x + 2, y: ada.position.y }
    expect(executeEnvironmentAction(state, 'agent:ada', 'transfer_ration', { partnerId: 'agent:sol' }).status).toBe('success')
    expect(countItemQuantity(sol.inventory, 'ration')).toBe(1)
    expect(auditEnvironmentInvariants(state).ok).toBe(true)

    // Advance past perishable_cell TTL (50 ticks) so it expires cleanly and updates ledger.
    for (let t = 0; t < 55; t++) stepEnvironmentTick(state)
    expect(countItemQuantity(ada.inventory, 'perishable_cell')).toBe(0)
    expect(state.ledger.expired['perishable_cell']).toBe(1)
    expect(auditEnvironmentInvariants(state).ok).toBe(true)

    // Stress dynamic object drops beyond maxDynamicObjects (6) and event cap (64).
    moveAgentTo(state, 'agent:ada', 'ration_crate')
    for (let i = 0; i < 12; i++) {
      // Replenish pickup via time steps and drop items repeatedly.
      for (let t = 0; t < 31; t++) stepEnvironmentTick(state)
      executeEnvironmentAction(state, 'agent:ada', 'take_ration')
      executeEnvironmentAction(state, 'agent:ada', 'drop_item', { items: [{ itemId: 'ration', quantity: 1 }] })
      expect(countDynamicObjects(state.objects)).toBeLessThanOrEqual(state.retentionLimits.maxDynamicObjects)
      expect(state.events.length).toBeLessThanOrEqual(state.retentionLimits.maxEvents)
      expect(state.objects.tombstones.length).toBeLessThanOrEqual(state.retentionLimits.maxExpiredTombstones)
    }
    expect(auditEnvironmentInvariants(state).ok).toBe(true)
  })
})

describe('moving obstacles, temporary passages, puzzles, construction, and snapshots', () => {
  it('keeps moving obstacles drift-free and honors yield/separate policies without trapping agents', () => {
    const state = createEnvironmentRuntime(MOVING_OBSTACLE_TIMING_SCENARIO)
    const spec = state.objects.records.get('sweeper_a')!.object.mechanic!
    expect(spec.kind).toBe('movingObstacle')
    if (spec.kind !== 'movingObstacle') return

    // Stateless periodic equivalence at tick 0 vs 100 full cycles later.
    const p0 = computeMovingObstaclePose(spec, 0)
    const p1 = computeMovingObstaclePose(spec, 5200)
    expect(p1.position.x).toBeCloseTo(p0.position.x)
    expect(p1.position.y).toBeCloseTo(p0.position.y)

    // Place Ada in path of sweeper_a (yield policy) and Sol in path of sweeper_b (separate policy),
    // both starting cleanly outside the obstacles' tick-0 rectangles.
    state.agents.get('agent:ada')!.position = { x: 22, y: 14 }
    state.agents.get('agent:sol')!.position = { x: 40, y: 10 }
    for (let t = 0; t < 50; t++) {
      stepEnvironmentTick(state)
      expect(auditEnvironmentInvariants(state).ok).toBe(true)
    }
    // Bonus opportunity missed past tick 45 triggers morale consequence and evicts by tick 50.
    expect(state.objects.records.has('bonus_drop')).toBe(false)
    expect(state.agents.get('agent:ada')!.stats.morale).toBeLessThan(0.7)
  })

  it('enforces two-stage supported construction, temporary passage hold/evacuate, and dismantle refunds', () => {
    const state = createEnvironmentRuntime(COOP_BRIDGE_SCENARIO)
    moveAgentTo(state, 'agent:ada', 'beam_cache')
    expect(executeEnvironmentAction(state, 'agent:ada', 'take_beams').status).toBe('success')
    moveAgentTo(state, 'agent:ada', 'hammer_cache')
    expect(executeEnvironmentAction(state, 'agent:ada', 'take_hammer').status).toBe('success')
    moveAgentTo(state, 'agent:ada', 'bridge_site')

    // Missing pier support blocks stage 1 atomically!
    const pier = state.objects.records.get('pier_north')!
    state.objects.records.set('pier_north', { ...pier, object: { ...pier.object, active: false } })
    expect(executeEnvironmentAction(state, 'agent:ada', 'build_frame').status).toBe('rejected')
    expect(countItemQuantity(state.agents.get('agent:ada')!.inventory, 'beam')).toBe(2)

    // Restoring support allows stage 1 -> stage 2 -> built dynamic bridge -> dismantle refund.
    state.objects.records.set('pier_north', { ...pier, object: { ...pier.object, active: true } })
    expect(executeEnvironmentAction(state, 'agent:ada', 'build_frame').status).toBe('success')
    expect(executeEnvironmentAction(state, 'agent:ada', 'build_deck').status).toBe('success')
    expect(getEnvironmentObject(state, 'river_bridge')?.active).toBe(true)
    expect(executeEnvironmentAction(state, 'agent:ada', 'dismantle_bridge').status).toBe('success')
    expect(getEnvironmentObject(state, 'river_bridge')).toBeNull()
    expect(countItemQuantity(state.agents.get('agent:ada')!.inventory, 'beam')).toBe(1)

    // Periodic ferry evacuates overlapping occupant safely when closing at tick 10.
    moveAgentTo(state, 'agent:sol', 'ferry_passage')
    for (let t = 0; t < 11; t++) stepEnvironmentTick(state)
    expect(state.objects.records.get('ferry_passage')!.passage!.open).toBe(false)
    expect(auditEnvironmentInvariants(state).ok).toBe(true)
  })

  it('enforces multi-step puzzle clue/tool/item DAG, wrong-order reset, idle reset, and round-trip serialization', () => {
    const state = createEnvironmentRuntime(PUZZLE_CHAIN_SCENARIO)
    moveAgentTo(state, 'agent:ada', 'clue_alpha')
    expect(executeEnvironmentAction(state, 'agent:ada', 'read_alpha_clue').status).toBe('success')
    moveAgentTo(state, 'agent:ada', 'scanner_pickup')
    expect(executeEnvironmentAction(state, 'agent:ada', 'take_scanner').status).toBe('success')
    moveAgentTo(state, 'agent:ada', 'shard_pickup')
    expect(executeEnvironmentAction(state, 'agent:ada', 'take_shard').status).toBe('success')
    moveAgentTo(state, 'agent:ada', 'seal_puzzle')

    expect(executeEnvironmentAction(state, 'agent:ada', 'step_decode').status).toBe('success')
    // Out-of-order step_engage triggers resetOnWrongOrder!
    expect(executeEnvironmentAction(state, 'agent:ada', 'step_engage').status).toBe('rejected')
    expect(state.objects.records.get('seal_puzzle')!.puzzle!.completedStepIds).toEqual([])
    expect(state.objects.records.get('seal_puzzle')!.puzzle!.resetCount).toBe(1)

    // Correct full chain solves puzzle, opens sanctum_gate, and grants relic.
    expect(executeEnvironmentAction(state, 'agent:ada', 'step_decode').status).toBe('success')
    // Round-trip serialization preserves mid-puzzle progress identically.
    const saved = serializeEnvironmentState(state)
    const restored = restoreEnvironmentState(PUZZLE_CHAIN_SCENARIO, saved)
    expect(restored.objects.records.get('seal_puzzle')!.puzzle!.completedStepIds).toEqual(['decode'])

    expect(executeEnvironmentAction(restored, 'agent:ada', 'step_calibrate').status).toBe('success')
    expect(executeEnvironmentAction(restored, 'agent:ada', 'step_engage').status).toBe('success')
    expect(getEnvironmentObject(restored, 'sanctum_gate')!.active).toBe(false)
    expect(countItemQuantity(restored.agents.get('agent:ada')!.inventory, 'relic')).toBe(1)
    expect(auditEnvironmentInvariants(restored).ok).toBe(true)

    // Idle reset triggers after 120 ticks without completion.
    const idle = createEnvironmentRuntime(PUZZLE_CHAIN_SCENARIO)
    moveAgentTo(idle, 'agent:ada', 'clue_alpha')
    executeEnvironmentAction(idle, 'agent:ada', 'read_alpha_clue')
    moveAgentTo(idle, 'agent:ada', 'seal_puzzle')
    executeEnvironmentAction(idle, 'agent:ada', 'step_decode')
    for (let t = 0; t < 121; t++) stepEnvironmentTick(idle)
    expect(idle.objects.records.get('seal_puzzle')!.puzzle!.completedStepIds).toEqual([])
  })
})
