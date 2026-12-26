import type { ActionDefinition } from '@traitverse/schema/content'
import { LIMITS } from '@traitverse/schema/shared'

interface TestExpectation {
  toBe(expected: unknown): void
  toBeCloseTo(expected: number): void
  toEqual(expected: unknown): void
  toHaveLength(expected: number): void
  toThrow(expected?: unknown): void
}

interface VitestApi {
  readonly describe: (name: string, fn: () => void) => void
  readonly it: (name: string, fn: () => void) => void
  readonly expect: (actual: unknown) => TestExpectation
}

// Dynamic specifier keeps @types/node (pulled in by vitest's node typings) out of
// packages/core's headless TS program guarded by tests/smoke/core-environment.d.ts.
const vitestModule = 'vitest'
const { describe, expect, it } = (await import(/* @vite-ignore */ vitestModule)) as VitestApi
import {
  evaluateActionInteraction,
  evaluatePredicate,
  evaluateZoneInteractions,
  indexObjectsByContentId,
  isBlockingObject,
  isTimedObjectOpen,
  nextTimedObjectOpenTick,
  occupiesTeamSwitch,
  overlapsObject,
  passageIsOpen,
  passageWindow,
  puzzleGuardFailure,
  teamSwitchPrefix,
  timedObjectPhase,
  timedObjectWindowAt,
  timedPassageId,
  validateActionDefinitionAuthoring,
  validateDeclarativePredicate,
  validateInteractionRule,
  validateTimedObjectSpec,
} from './index'
import type { ActorState, InteractionRule, InteractionWorldState, WorldObjectState } from './index'
import {
  collectItem,
  collectResource,
  inspectClue,
  pressSwitch,
  restAtStation,
  teamSwitch,
  timedPassage,
  unlockGate,
} from '../actions/puzzle'

function makeActor(overrides?: Partial<ActorState>): ActorState {
  return {
    agentId: 'agent:ada',
    position: { x: 36, y: 11 },
    radius: 0.5,
    stats: { energy: 0.8, morale: 0.6, focus: 0.7, confidence: 0.5 },
    status: 'active',
    teamId: 'cobalt',
    eliminatedAtTick: null,
    recoveryCount: 0,
    ...overrides,
  }
}

function makeWorld(objects: readonly WorldObjectState[], actors: readonly ActorState[], tick = 10): InteractionWorldState {
  return { tick, actors, objects }
}

const switchObj: WorldObjectState = {
  id: 'object:switch_north',
  contentId: 'switch_north',
  kind: 'switch',
  position: { x: 34, y: 9 },
  width: 4,
  height: 4,
  active: false,
  actionIds: ['toggle_north_gate'],
}

const gateObj: WorldObjectState = {
  id: 'object:gate_north',
  contentId: 'gate_north',
  kind: 'gate',
  position: { x: 46, y: 2 },
  width: 3,
  height: 18,
  active: true,
  actionIds: ['pass_north_gate'],
}

const toggleAction: ActionDefinition = {
  id: 'toggle_north_gate',
  name: 'Press North Switch',
  handler: 'interact',
  durationTicks: 6,
  energyCost: 0.04,
  interruptible: false,
  precondition: {
    op: 'all',
    children: [
      { op: 'atObject', objectId: 'switch_north' },
      { op: 'objectActive', objectId: 'switch_north', value: false },
    ],
  },
  effects: [
    { op: 'setObjectActive', objectId: 'switch_north', value: true },
    { op: 'setObjectActive', objectId: 'gate_north', value: false },
    { op: 'changeStat', stat: 'confidence', delta: 0.1 },
  ],
}

describe('predicate evaluation and work bounds', () => {
  it('evaluates authoritative and observed modes safely', () => {
    const actor = makeActor()
    const objectsByContentId = indexObjectsByContentId([switchObj, gateObj])

    const auth = evaluatePredicate(toggleAction.precondition, {
      mode: 'authoritative',
      actor,
      objectsByContentId,
      observed: null,
    })
    expect(auth.ok).toBe(true)
    expect(auth.value).toBe(true)

    const unknownObs = evaluatePredicate(toggleAction.precondition, {
      mode: 'observed',
      actor,
      objectsByContentId,
      observed: {
        objectIds: new Set<string>(),
        objectActive: new Map<string, boolean>(),
        overlappingObjectIds: new Set<string>(),
      },
    })
    expect(unknownObs.ok).toBe(true)
    expect(unknownObs.value).toBe(false)
  })

  it('rejects depth, node, and reference limit overflows and never executes scripts or getters', () => {
    const actor = makeActor()
    const objectsByContentId = indexObjectsByContentId([switchObj, gateObj])
    const ctx = { mode: 'authoritative' as const, actor, objectsByContentId, observed: null }

    let deep: unknown = { op: 'always' }
    for (let i = 0; i < LIMITS.ruleDepth; i += 1) deep = { op: 'not', child: deep }
    expect(evaluatePredicate(deep, ctx).error?.code).toBe('depthLimit')

    const wide = { op: 'all', children: Array.from({ length: 8 }, () => ({ op: 'always' })) }
    const tooManyNodes = { op: 'all', children: Array.from({ length: 8 }, () => wide) }
    expect(evaluatePredicate(tooManyNodes, ctx).error?.code).toBe('nodeLimit')

    const refs = { op: 'all', children: Array.from({ length: 8 }, () => ({ op: 'atObject', objectId: 'switch_north' })) }
    expect(evaluatePredicate({ op: 'all', children: [refs, refs, refs] }, ctx).error?.code).toBe('referenceLimit')

    expect(evaluatePredicate({ op: 'eval', script: 'globalThis.pwned = true' }, ctx).error?.code).toBe('unknownOp')
    expect(validateDeclarativePredicate({ op: 'eval', script: '1+1' }).ok).toBe(false)

    let getterRan = false
    const getterPred = Object.defineProperty({}, 'op', {
      enumerable: true,
      get() {
        getterRan = true
        return 'always'
      },
    })
    expect(evaluatePredicate(getterPred, ctx).ok).toBe(false)
    expect(getterRan).toBe(false)
  })
})

describe('declarative action and zone interactions', () => {
  it('applies switch-to-gate chained effects without mutating inputs', () => {
    const actor = makeActor()
    const world = makeWorld([switchObj, gateObj], [actor])

    const outcome = evaluateActionInteraction(toggleAction, actor, world, { targetObjectId: 'switch_north' })
    expect(outcome.status).toBe('applied')
    if (outcome.status === 'applied') {
      expect(outcome.nextStats.energy).toBeCloseTo(0.76)
      expect(outcome.nextStats.confidence).toBeCloseTo(0.6)
      expect(outcome.objectUpdates).toEqual([
        { objectId: 'object:switch_north', contentId: 'switch_north', previousActive: false, active: true },
        { objectId: 'object:gate_north', contentId: 'gate_north', previousActive: true, active: false },
      ])
    }
    expect(switchObj.active).toBe(false)
    expect(gateObj.active).toBe(true)
    expect(actor.stats.energy).toBe(0.8)
  })

  it('fails atomically when any effect target is missing or gate is closed', () => {
    const actor = makeActor()
    const world = makeWorld([switchObj], [actor]) // gate_north missing
    const missing = evaluateActionInteraction(toggleAction, actor, world, { targetObjectId: 'switch_north' })
    expect(missing.status).toBe('rejected')
    if (missing.status === 'rejected') {
      expect(missing.reason).toBe('missingTarget')
    }

    const passAction: ActionDefinition = {
      id: 'pass_north_gate',
      name: 'Cross Gate',
      handler: 'move',
      durationTicks: 1,
      energyCost: 0.01,
      interruptible: true,
      precondition: { op: 'objectActive', objectId: 'gate_north', value: false },
      effects: [],
    }
    const blocked = evaluateActionInteraction(passAction, makeActor({ position: { x: 46, y: 11 } }), makeWorld([gateObj], [actor]), {
      targetObjectId: 'gate_north',
    })
    expect(blocked.status).toBe('rejected')
    if (blocked.status === 'rejected') {
      expect(blocked.reason).toBe('blockedGate')
    }
    expect(isBlockingObject(gateObj)).toBe(true)
    expect(overlapsObject({ x: 34, y: 9 }, 0, switchObj)).toBe(true)
  })

  it('evaluates bounded zone elimination and optional recovery rules deterministically', () => {
    const restObj: WorldObjectState = {
      id: 'object:rest_south',
      contentId: 'rest_south',
      kind: 'rest',
      position: { x: 38, y: 58 },
      width: 6,
      height: 6,
      active: true,
      actionIds: [],
    }
    const elimRule: InteractionRule = {
      id: 'exhaustion_elim',
      name: 'Eliminate on zero energy',
      kind: 'eliminate',
      priority: 10,
      when: { op: 'compareStat', stat: 'energy', cmp: 'eq', value: 0 },
      effects: [],
      targetObjectId: null,
      reason: 'exhausted',
      maxRecoveries: 0,
      recoveryWindowTicks: null,
      recoveryCooldownTicks: 0,
    }
    const recoverRule: InteractionRule = {
      id: 'rest_recovery',
      name: 'Recover at rest zone',
      kind: 'recover',
      priority: 5,
      when: { op: 'atObject', objectId: 'rest_south' },
      effects: [{ op: 'changeStat', stat: 'energy', delta: 0.4 }],
      targetObjectId: 'rest_south',
      reason: 'restZone',
      maxRecoveries: 1,
      recoveryWindowTicks: 30,
      recoveryCooldownTicks: 5,
    }
    expect(validateInteractionRule(elimRule).ok).toBe(true)
    expect(validateInteractionRule(recoverRule, new Set(['rest_south'])).ok).toBe(true)

    const tired = makeActor({ agentId: 'agent:sol', stats: { energy: 0, morale: 0.5, focus: 0.5, confidence: 0.5 }, position: { x: 40, y: 60 } })
    const t1 = evaluateZoneInteractions([elimRule, recoverRule], makeWorld([restObj], [tired], 10))
    expect(t1.eliminations).toEqual([{ agentId: 'agent:sol', ruleId: 'exhaustion_elim', reason: 'exhausted' }])

    const eliminated = makeActor({
      agentId: 'agent:sol',
      status: 'eliminated',
      eliminatedAtTick: 10,
      stats: { energy: 0, morale: 0.5, focus: 0.5, confidence: 0.5 },
      position: { x: 40, y: 60 },
    })
    const tooEarly = evaluateZoneInteractions([recoverRule], makeWorld([restObj], [eliminated], 12))
    expect(tooEarly.recoveries).toHaveLength(0)

    const recovered = evaluateZoneInteractions([recoverRule], makeWorld([restObj], [eliminated], 20))
    expect(recovered.recoveries).toEqual([{ agentId: 'agent:sol', ruleId: 'rest_recovery', reason: 'restZone' }])
    expect(recovered.actorStats.get('agent:sol')?.energy).toBeCloseTo(0.4)
  })
})

describe('puzzle interactions, timed passages, and team switches', () => {
  it('parses and enforces timed-passage windows and rejects invalid bounds', () => {
    expect(() => timedPassageId('arch', { periodTicks: 12, openTicks: 0 })).toThrow(RangeError)
    expect(() => timedPassageId('arch', { periodTicks: 12, openTicks: 13 })).toThrow(RangeError)
    expect(() => timedPassageId('arch', { periodTicks: 0, openTicks: 0 })).toThrow(RangeError)
    expect(() => timedPassageId('arch', { periodTicks: 12.5, openTicks: 6 })).toThrow(RangeError)
    expect(() => timedPassageId('arch', { periodTicks: Number.NaN, openTicks: 6 })).toThrow(RangeError)

    const id = timedPassageId('arch', { periodTicks: 12, openTicks: 6 })
    expect(id).toBe('timed-passage--12--6--arch')
    expect(passageWindow(id)).toEqual({ periodTicks: 12, openTicks: 6 })
    expect(passageWindow('plain_action')).toBe(null)
    expect(passageIsOpen({ periodTicks: 12, openTicks: 6 }, 0)).toBe(true)
    expect(passageIsOpen({ periodTicks: 12, openTicks: 6 }, 5)).toBe(true)
    expect(passageIsOpen({ periodTicks: 12, openTicks: 6 }, 6)).toBe(false)
    expect(passageIsOpen({ periodTicks: 12, openTicks: 6 }, 11)).toBe(false)
    expect(passageIsOpen({ periodTicks: 12, openTicks: 6 }, 12)).toBe(true)
    expect(passageIsOpen({ periodTicks: 12, openTicks: 6 }, -1)).toBe(false)
    expect(passageIsOpen({ periodTicks: 12, openTicks: 6 }, 1.5)).toBe(false)

    // Malformed reserved IDs fail closed with an empty window.
    const malformed = passageWindow('timed-passage--bad')
    expect(malformed !== null && passageIsOpen(malformed, 0)).toBe(false)
    expect(passageIsOpen(passageWindow('timed-passage--12--0--arch')!, 0)).toBe(false)
    expect(passageIsOpen(passageWindow('timed-passage--12--20--arch')!, 0)).toBe(false)

    const archObj: WorldObjectState = {
      id: 'object:arch',
      contentId: 'arch',
      kind: 'puzzle',
      position: { x: 10, y: 10 },
      width: 4,
      height: 4,
      active: true,
      actionIds: [id],
    }
    const tokenObj: WorldObjectState = {
      id: 'object:token_a',
      contentId: 'token_a',
      kind: 'checkpoint',
      position: { x: 2, y: 2 },
      width: 1,
      height: 1,
      active: false,
      actionIds: [],
    }
    const action = timedPassage({ id: 'arch', targetId: 'arch', periodTicks: 12, openTicks: 6, tokenId: 'token_a' }).definition
    const onArch = makeActor({ position: { x: 12, y: 12 } })
    const offArch = makeActor({ position: { x: 20, y: 20 } })

    const closed = evaluateActionInteraction(action, onArch, makeWorld([archObj, tokenObj], [onArch], 7), { targetObjectId: 'arch' })
    expect(closed.status).toBe('rejected')
    const noContact = evaluateActionInteraction(action, offArch, makeWorld([archObj, tokenObj], [offArch], 1), { targetObjectId: 'arch' })
    expect(noContact.status).toBe('rejected')
    const opened = evaluateActionInteraction(action, onArch, makeWorld([archObj, tokenObj], [onArch], 13), { targetObjectId: 'arch' })
    expect(opened.status).toBe('applied')
    if (opened.status === 'applied') {
      expect(opened.objectUpdates).toEqual([
        { objectId: 'object:token_a', contentId: 'token_a', previousActive: false, active: true },
      ])
    }
  })

  it('requires authoritative simultaneous same-team occupancy for team switches', () => {
    const entry = teamSwitch('vault', 'vault_gate')
    const action = entry.definition
    expect(action.id).toBe(`${teamSwitchPrefix}vault`)

    const plateA: WorldObjectState = {
      id: 'object:plate_a',
      contentId: 'plate_a',
      kind: 'switch',
      position: { x: 10, y: 10 },
      width: 4,
      height: 4,
      active: false,
      actionIds: [action.id],
    }
    const plateB: WorldObjectState = {
      ...plateA,
      id: 'object:plate_b',
      contentId: 'plate_b',
      position: { x: 20, y: 10 },
    }
    const extraPlate: WorldObjectState = {
      ...plateA,
      id: 'object:plate_c',
      contentId: 'plate_c',
      position: { x: 30, y: 10 },
    }
    const vaultGate: WorldObjectState = {
      id: 'object:vault_gate',
      contentId: 'vault_gate',
      kind: 'gate',
      position: { x: 40, y: 2 },
      width: 2,
      height: 16,
      active: true,
      actionIds: [],
    }

    const adaOnA = makeActor({ agentId: 'agent:ada', position: { x: 12, y: 12 }, teamId: 'cobalt' })
    const solOnB = makeActor({ agentId: 'agent:sol', position: { x: 22, y: 12 }, teamId: 'cobalt' })
    const solOnA = makeActor({ agentId: 'agent:sol', position: { x: 12, y: 12 }, teamId: 'cobalt' })
    const rivalOnB = makeActor({ agentId: 'agent:vex', position: { x: 22, y: 12 }, teamId: 'amber' })
    const finishedSolOnB = makeActor({ agentId: 'agent:sol', position: { x: 22, y: 12 }, teamId: 'cobalt', status: 'finished' })
    const hugeSolo = makeActor({ agentId: 'agent:ada', position: { x: 17, y: 12 }, radius: 10, teamId: 'cobalt' })

    // Reusable predicate covers both orderings and rejects solo, single-plate, three-plate, and same-plate cases.
    expect(occupiesTeamSwitch(action.id, adaOnA, [solOnB], [plateA, plateB])).toBe(true)
    expect(occupiesTeamSwitch(action.id, solOnB, [adaOnA], [plateA, plateB])).toBe(true)
    expect(occupiesTeamSwitch(action.id, hugeSolo, [], [plateA, plateB])).toBe(false)
    expect(occupiesTeamSwitch(action.id, adaOnA, [solOnB], [plateA])).toBe(false)
    expect(occupiesTeamSwitch(action.id, adaOnA, [solOnB], [plateA, plateB, extraPlate])).toBe(false)
    expect(occupiesTeamSwitch(action.id, adaOnA, [solOnA], [plateA, plateB])).toBe(false)

    // Guard and evaluator enforce authoritative contact, active status, and matching teamId.
    const world = makeWorld([plateA, plateB, vaultGate], [adaOnA, solOnB])
    expect(puzzleGuardFailure(action.id, adaOnA, world, plateA, false)).toBe('Team switch requires a current switch contact')
    expect(puzzleGuardFailure(action.id, adaOnA, world, null, true)).toBe('Team switch requires a current switch contact')
    expect(puzzleGuardFailure(action.id, makeActor({ agentId: 'agent:ada', position: { x: 0, y: 0 } }),
      makeWorld([plateA, plateB, vaultGate], [makeActor({ agentId: 'agent:ada', position: { x: 0, y: 0 } }), solOnB]), plateA, true))
      .toBe('Activator is off the switch')
    // Spoofed detached actor position cannot override the authoritative actor in world.actors.
    const offA = makeActor({ agentId: 'agent:ada', position: { x: 0, y: 0 }, teamId: 'cobalt' })
    expect(evaluateActionInteraction(action, adaOnA, makeWorld([plateA, plateB, vaultGate], [offA, solOnB]), { targetObjectId: 'plate_a' }).status)
      .toBe('rejected')
    expect(evaluateActionInteraction(action, adaOnA, makeWorld([plateA, plateB, vaultGate], [adaOnA, rivalOnB]), { targetObjectId: 'plate_a' }).status)
      .toBe('rejected')
    expect(evaluateActionInteraction(action, adaOnA, makeWorld([plateA, plateB, vaultGate], [adaOnA, finishedSolOnB]), { targetObjectId: 'plate_a' }).status)
      .toBe('rejected')
    expect(evaluateActionInteraction(action, adaOnA, world, { targetObjectId: 'plate_a', mode: 'observed' }).status)
      .toBe('rejected')

    const missingGate = evaluateActionInteraction(action, adaOnA, makeWorld([plateA, plateB], [adaOnA, solOnB]), { targetObjectId: 'plate_a' })
    expect(missingGate.status).toBe('rejected')
    if (missingGate.status === 'rejected') expect(missingGate.reason).toBe('preconditionFailed')

    const unconditionalMissing = evaluateActionInteraction(
      { ...action, precondition: { op: 'always' } },
      adaOnA,
      makeWorld([plateA, plateB], [adaOnA, solOnB]),
      { targetObjectId: 'plate_a' },
    )
    expect(unconditionalMissing.status).toBe('rejected')
    if (unconditionalMissing.status === 'rejected') expect(unconditionalMissing.reason).toBe('missingTarget')

    const applied = evaluateActionInteraction(action, adaOnA, world, { targetObjectId: 'plate_a' })
    expect(applied.status).toBe('applied')
    if (applied.status === 'applied') {
      expect(applied.objectUpdates).toEqual([
        { objectId: 'object:vault_gate', contentId: 'vault_gate', previousActive: true, active: false },
      ])
    }

    // Both participants having null teamId (the default V1 Run representation) also succeeds.
    const nullTeamA = makeActor({ agentId: 'agent:ada', position: { x: 12, y: 12 }, teamId: null })
    const nullTeamB = makeActor({ agentId: 'agent:sol', position: { x: 22, y: 12 }, teamId: null })
    expect(evaluateActionInteraction(action, nullTeamA, makeWorld([plateA, plateB, vaultGate], [nullTeamA, nullTeamB]), { targetObjectId: 'plate_a' }).status)
      .toBe('applied')
  })

  it('composes clue, item, switch, gate, resource, and rest puzzle action builders', () => {
    expect(() => collectResource({ id: 'bad_zero', targetId: 'supply', energy: 0 })).toThrow(RangeError)
    expect(() => collectResource({ id: 'bad_high', targetId: 'supply', energy: 1.1 })).toThrow(RangeError)
    expect(() => restAtStation({ id: 'bad_neg', targetId: 'bench', energy: -0.2 })).toThrow(RangeError)
    expect(() => restAtStation({ id: 'bad_nan', targetId: 'bench', energy: Number.NaN })).toThrow(RangeError)

    const objects: WorldObjectState[] = [
      { id: 'object:board', contentId: 'board', kind: 'puzzle', position: { x: 10, y: 10 }, width: 4, height: 4, active: true, actionIds: ['read_clue'] },
      { id: 'object:clue_one', contentId: 'clue_one', kind: 'checkpoint', position: { x: 0, y: 0 }, width: 1, height: 1, active: false, actionIds: [] },
      { id: 'object:pedestal', contentId: 'pedestal', kind: 'resource', position: { x: 10, y: 10 }, width: 4, height: 4, active: true, actionIds: ['take_key'] },
      { id: 'object:key_one', contentId: 'key_one', kind: 'checkpoint', position: { x: 2, y: 0 }, width: 1, height: 1, active: false, actionIds: [] },
      { id: 'object:lever', contentId: 'lever', kind: 'switch', position: { x: 10, y: 10 }, width: 4, height: 4, active: false, actionIds: ['flip_lever', 'open_gate'] },
      { id: 'object:door', contentId: 'door', kind: 'gate', position: { x: 20, y: 0 }, width: 2, height: 10, active: true, actionIds: [] },
      { id: 'object:supply', contentId: 'supply', kind: 'resource', position: { x: 10, y: 10 }, width: 4, height: 4, active: true, actionIds: ['grab_supply'] },
      { id: 'object:bench', contentId: 'bench', kind: 'rest', position: { x: 10, y: 10 }, width: 4, height: 4, active: true, actionIds: ['use_bench'] },
    ]
    const applyUpdates = (list: WorldObjectState[], updates: readonly { contentId: string; active: boolean }[]) =>
      list.map(obj => {
        const match = updates.find(u => u.contentId === obj.contentId)
        return match ? { ...obj, active: match.active } : obj
      })

    let state = objects
    let actor = makeActor({ position: { x: 12, y: 12 }, stats: { energy: 0.4, morale: 0.5, focus: 0.5, confidence: 0.5 } })
    const run = (def: ActionDefinition, targetId: string) => {
      const outcome = evaluateActionInteraction(def, actor, makeWorld(state, [actor]), { targetObjectId: targetId })
      expect(outcome.status).toBe('applied')
      if (outcome.status === 'applied') {
        state = applyUpdates(state, outcome.objectUpdates)
        actor = { ...actor, stats: outcome.nextStats }
      }
    }

    const readClue = inspectClue({ id: 'read_clue', targetId: 'board', clueId: 'clue_one' }).definition
    const takeKey = collectItem({
      id: 'take_key',
      targetId: 'pedestal',
      itemId: 'key_one',
      requires: [{ op: 'objectActive', objectId: 'clue_one', value: true }],
    }).definition
    const flipLever = pressSwitch({ id: 'flip_lever', targetId: 'lever' }).definition
    const openGate = unlockGate({ id: 'open_gate', targetId: 'lever', gateId: 'door', keyId: 'key_one' }).definition
    const grabSupply = collectResource({ id: 'grab_supply', targetId: 'supply', energy: 0.25 }).definition
    const useBench = restAtStation({ id: 'use_bench', targetId: 'bench', energy: 0.4 }).definition

    // Key cannot be taken before the clue is inspected.
    expect(evaluateActionInteraction(takeKey, actor, makeWorld(state, [actor]), { targetObjectId: 'pedestal' }).status).toBe('rejected')
    run(readClue, 'board')
    run(takeKey, 'pedestal')
    run(flipLever, 'lever')
    run(openGate, 'lever')
    run(grabSupply, 'supply')
    expect(actor.stats.energy).toBeCloseTo(0.65)
    run(useBench, 'bench')
    expect(actor.stats.energy).toBeCloseTo(1)
    // Rest station rejects once energy is already full.
    expect(evaluateActionInteraction(useBench, actor, makeWorld(state, [actor]), { targetObjectId: 'bench' }).status).toBe('rejected')
    expect(state.find(o => o.contentId === 'door')?.active).toBe(false)
    expect(state.find(o => o.contentId === 'key_one')?.active).toBe(false)
    expect(state.find(o => o.contentId === 'lever')?.active).toBe(true)
    expect(state.find(o => o.contentId === 'supply')?.active).toBe(false)
  })

  it('validates timed object schedules, phase offsets, and action authoring invariants', () => {
    const spec = {
      objectId: 'phase_gate',
      actionId: 'timed-passage--60--20--phase_gate',
      kind: 'passage' as const,
      periodTicks: 60,
      openTicks: 20,
      phaseOffsetTicks: 15,
      respawnCooldownTicks: 0,
    }
    expect(validateTimedObjectSpec(spec, new Set(['phase_gate']), new Set(['timed-passage--60--20--phase_gate'])).ok).toBe(true)
    expect(validateTimedObjectSpec({ ...spec, phaseOffsetTicks: 60 }).ok).toBe(false)
    expect(validateTimedObjectSpec({ ...spec, openTicks: 61 }).ok).toBe(false)

    // With offset 15: tick 0 -> phase 15 (open), tick 5 -> phase 20 (closed), tick 45 -> phase 0 (open).
    expect(timedObjectPhase(spec, 0)).toBe(15)
    expect(isTimedObjectOpen(spec, 0)).toBe(true)
    expect(isTimedObjectOpen(spec, 5)).toBe(false)
    expect(nextTimedObjectOpenTick(spec, 5)).toBe(45)
    expect(timedObjectWindowAt(spec, 5)?.cycleIndex).toBe(0)
    expect(isTimedObjectOpen(spec, 45)).toBe(true)

    const validAction = timedPassage({ id: 'phase_gate', targetId: 'phase_gate', periodTicks: 60, openTicks: 20, tokenId: 'token_a' }).definition
    expect(validateActionDefinitionAuthoring(validAction, new Set(['phase_gate', 'token_a'])).ok).toBe(true)
    expect(validateActionDefinitionAuthoring({ ...validAction, id: 'timed-passage--60--0--phase_gate' }).ok).toBe(false)
    expect(validateActionDefinitionAuthoring(validAction, new Set(['phase_gate'])).ok).toBe(false)

    const swAction = teamSwitch('vault', 'vault_gate').definition
    expect(validateActionDefinitionAuthoring(swAction, new Set(['vault_gate']), [
      { contentId: 'plate_a', kind: 'switch', actionIds: [swAction.id] },
      { contentId: 'plate_b', kind: 'switch', actionIds: [swAction.id] },
    ]).ok).toBe(true)
    expect(validateActionDefinitionAuthoring(swAction, new Set(['vault_gate']), [
      { contentId: 'plate_a', kind: 'switch', actionIds: [swAction.id] },
    ]).ok).toBe(false)
  })
})
