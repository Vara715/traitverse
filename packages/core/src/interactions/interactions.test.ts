import type { ActionDefinition } from '@traitverse/schema/content'
import { LIMITS } from '@traitverse/schema/shared'

interface TestExpectation {
  toBe(expected: unknown): void
  toBeCloseTo(expected: number): void
  toEqual(expected: unknown): void
  toHaveLength(expected: number): void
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
  overlapsObject,
  validateDeclarativePredicate,
  validateInteractionRule,
} from './index'
import type { ActorState, InteractionRule, InteractionWorldState, WorldObjectState } from './index'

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
