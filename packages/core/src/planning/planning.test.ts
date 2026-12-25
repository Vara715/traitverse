import type { Configuration, DecisionRecord, WorldObject } from '@traitverse/schema/index'
import { parseConfiguration } from '@traitverse/schema/index'
import { defineAction, createActionRegistry } from '../actions/registry'
import type { RegisteredAction } from '../actions/registry'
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
import type { DecisionEvidence } from '../decision/evidence'
import { DECISION_INTERVAL } from '../decision/kernel'
import { createSimulation } from '../index'
import { createPlanningHook, defaultSearchLimits, planDecision, uniformCostSearch } from './index'
import type { PlanningGoal, SearchAction } from './index'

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

const zeroFactors = {
  progress: 0,
  personality: 0,
  learned: 0,
  social: 0,
  information: 0,
  cost: 0,
  uncertainty: 0,
  repeatedFailure: 0,
  noise: 0,
}

function makeEvidence(overrides: Partial<DecisionEvidence> & { knownObjects: readonly WorldObject[] }): DecisionEvidence {
  return {
    tick: 1,
    agentId: 'agent:ada',
    position: { x: 2, y: 12 },
    radius: 0.6,
    stats: { energy: 1, morale: 0.5, focus: 0.5, confidence: 0.5 },
    incumbent: null,
    remainingTicks: 0,
    proposed: null,
    lastFailure: null,
    options: [],
    ...overrides,
  }
}

function makeRecord(overrides: Partial<DecisionRecord> & {
  alternatives: DecisionRecord['alternatives']
  selected: string | null
}): DecisionRecord {
  return {
    tick: 1,
    agentId: 'agent:ada',
    observations: [],
    ...overrides,
  }
}

function feasibleRow(actionId: string, utility = 0.5): DecisionRecord['alternatives'][number] {
  return { feasible: true, actionId, utility, factors: zeroFactors }
}

function makeOption(id: string, overrides?: Partial<DecisionEvidence['options'][number]>): DecisionEvidence['options'][number] {
  return {
    id,
    targetId: null,
    destination: null,
    cooldownUntil: 0,
    continuing: false,
    inputs: null,
    ...overrides,
  }
}

function makeCourseConfig(objects: readonly WorldObject[], actions: readonly RegisteredAction[]): Configuration {
  return parseConfiguration({
    kind: 'configuration',
    configVersion: 1,
    seed: 101,
    scenario: {
      id: 'clue_puzzle',
      name: 'Clue Puzzle',
      width: 40,
      height: 24,
      tickLimit: 600,
      objects: [...objects],
      starts: [
        { templateId: 'ada', position: { x: 7, y: 12 } },
        { templateId: 'sol', position: { x: 4, y: 20 } },
      ],
      objectives: [
        { id: 'unlock_exit', name: 'Unlock Exit', completeWhen: { op: 'objectActive', objectId: 'exit_gate', value: false } },
        { id: 'finish', name: 'Finish', completeWhen: { op: 'atObject', objectId: 'exit_goal' } },
      ],
    },
    traits: [{ id: 'focus', name: 'Focus', description: '', color: '#123456', modifiers: [{ dimension: 'planning', value: 0.5 }] }],
    characters: [
      { id: 'ada', name: 'Ada', color: '#123456', traits: [{ traitId: 'focus', intensity: 1 }] },
      { id: 'sol', name: 'Sol', color: '#654321', traits: [{ traitId: 'focus', intensity: 1 }] },
    ],
    actions: actions.map(entry => entry.definition),
  })
}

describe('uniformCostSearch', () => {
  it('validates search budgets, unique action IDs, and finite nonnegative costs', () => {
    const idKey = (s: string) => s
    const noop: SearchAction<string> = { id: 'a', cost: 0, apply: s => s }
    expect(() => uniformCostSearch('s', () => false, idKey, [noop], { maxDepth: -1, maxNodes: 10 })).toThrow(RangeError)
    expect(() => uniformCostSearch('s', () => false, idKey, [noop], { maxDepth: 2, maxNodes: 0 })).toThrow(RangeError)
    expect(() => uniformCostSearch('s', () => false, idKey, [noop], { maxDepth: 1.5, maxNodes: 4 })).toThrow(RangeError)
    expect(() => uniformCostSearch('s', () => false, idKey, [noop], { maxDepth: 2, maxNodes: 2.5 })).toThrow(RangeError)
    expect(() => uniformCostSearch<string>('s', () => false, idKey, [{ id: 'neg', cost: -1e-9, apply: s => s }])).toThrow(RangeError)
    expect(() => uniformCostSearch<string>('s', () => false, idKey, [{ id: 'nan', cost: Number.NaN, apply: s => s }])).toThrow(RangeError)
    expect(() => uniformCostSearch<string>('s', () => false, idKey, [{ id: 'inf', cost: Number.POSITIVE_INFINITY, apply: s => s }])).toThrow(RangeError)
    expect(() => uniformCostSearch('s', () => false, idKey, [noop, { ...noop }])).toThrow(RangeError)
  })

  it('returns the optimal nonnegative path, ignores zero-cost cycles, and breaks ties stably', () => {
    const graph: Record<string, Record<string, { next: string; cost: number }>> = {
      start: {
        z_cycle: { next: 'loop', cost: 0 },
        b_path: { next: 'mid_b', cost: 2 },
        a_path: { next: 'mid_a', cost: 2 },
      },
      loop: { back: { next: 'start', cost: 0 } },
      mid_a: { finish_a: { next: 'goal', cost: 3 } },
      mid_b: { finish_b: { next: 'goal', cost: 3 } },
    }
    const actionIds = ['z_cycle', 'back', 'b_path', 'a_path', 'finish_b', 'finish_a']
    const makeActions = (ids: readonly string[]): SearchAction<string>[] =>
      ids.map(id => ({
        id,
        cost: id === 'z_cycle' || id === 'back' ? 0 : id.startsWith('finish') ? 3 : 2,
        apply: state => graph[state]?.[id]?.next ?? null,
      }))

    const forward = uniformCostSearch('start', s => s === 'goal', s => s, makeActions(actionIds))
    const reversed = uniformCostSearch('start', s => s === 'goal', s => s, makeActions([...actionIds].reverse()))
    expect(forward).toEqual({ status: 'found', steps: ['a_path', 'finish_a'], cost: 5, nodes: 5 })
    expect(reversed).toEqual(forward)

    // Zero-cost cycle with no goal terminates as unreachable via duplicate-state detection.
    const cycleActions: SearchAction<string>[] = [
      { id: 'ab', cost: 0, apply: s => (s === 'a' ? 'b' : null) },
      { id: 'ba', cost: 0, apply: s => (s === 'b' ? 'a' : null) },
    ]
    expect(uniformCostSearch('a', s => s === 'never', s => s, cycleActions)).toEqual({ status: 'unreachable', nodes: 2 })
  })

  it('preserves Pareto-nondominated (cost, depth) labels and supersedes dominated arrivals', () => {
    const edges: Record<string, { id: string; next: string; cost: number }[]> = {
      start: [
        { id: 'fast', next: 'x', cost: 5 },
        { id: 'slow1', next: 'y', cost: 1 },
      ],
      y: [{ id: 'slow2', next: 'z', cost: 1 }],
      z: [{ id: 'slow3', next: 'x', cost: 0 }],
      x: [{ id: 'end', next: 'goal', cost: 1 }],
    }
    const ids = ['fast', 'slow1', 'slow2', 'slow3', 'end']
    const actions: SearchAction<string>[] = ids.map(id => ({
      id,
      cost: id === 'fast' ? 5 : id === 'slow3' ? 0 : 1,
      apply: s => edges[s]?.find(e => e.id === id)?.next ?? null,
    }))

    // Tight depth budget cannot finish via the cheaper 3-step route to x, so it takes the 2-step route.
    expect(uniformCostSearch('start', s => s === 'goal', s => s, actions, { maxDepth: 2, maxNodes: 32 })).toEqual({
      status: 'found',
      steps: ['fast', 'end'],
      cost: 6,
      nodes: 5,
    })

    // Larger depth budget selects the cheaper 4-step path.
    const optimal = uniformCostSearch('start', s => s === 'goal', s => s, actions, { maxDepth: 5, maxNodes: 32 })
    expect(optimal).toEqual({
      status: 'found',
      steps: ['slow1', 'slow2', 'slow3', 'end'],
      cost: 3,
      nodes: 6,
    })
  })

  it('terminates within depthLimit and nodeLimit and handles root-goal and cost overflow', () => {
    const inc: SearchAction<number> = { id: 'inc', cost: 1, apply: n => n + 1 }
    expect(uniformCostSearch(0, n => n === 0, String, [inc], { maxDepth: 0, maxNodes: 1 })).toEqual({
      status: 'found',
      steps: [],
      cost: 0,
      nodes: 1,
    })
    expect(uniformCostSearch(0, n => n === 5, String, [inc], { maxDepth: 0, maxNodes: 1 })).toEqual({
      status: 'depthLimit',
      nodes: 1,
    })
    expect(uniformCostSearch(0, n => n === 5, String, [inc], { maxDepth: 2, maxNodes: 32 })).toEqual({
      status: 'depthLimit',
      nodes: 3,
    })
    const nodeLimited = uniformCostSearch(0, n => n === 100, String, [inc], { maxDepth: 50, maxNodes: 4 })
    expect(nodeLimited).toEqual({ status: 'nodeLimit', nodes: 4 })

    const overflow: SearchAction<number> = { id: 'huge', cost: Number.MAX_VALUE, apply: n => n + 1 }
    expect(uniformCostSearch(0, n => n === 2, String, [overflow], defaultSearchLimits)).toEqual({
      status: 'unreachable',
      nodes: 2,
    })

    const firstStepFlags: boolean[] = []
    const probe: SearchAction<number> = {
      id: 'step',
      cost: 1,
      apply: (n, firstStep) => {
        firstStepFlags.push(firstStep)
        return n < 2 ? n + 1 : null
      },
    }
    uniformCostSearch(0, n => n === 2, String, [probe])
    expect(firstStepFlags).toEqual([true, false])
  })
})

describe('planDecision and puzzle composition', () => {
  const clueBoard: WorldObject = {
    id: 'clue_board', kind: 'puzzle', position: { x: 10, y: 10 }, width: 4, height: 4, active: true, actionIds: ['read_clue'],
  }
  const clueFact: WorldObject = {
    id: 'clue_fact', kind: 'checkpoint', position: { x: 1, y: 1 }, width: 1, height: 1, active: false, actionIds: [],
  }
  const keyPedestal: WorldObject = {
    id: 'key_pedestal', kind: 'resource', position: { x: 18, y: 10 }, width: 4, height: 4, active: true, actionIds: ['take_key'],
  }
  const keyItem: WorldObject = {
    id: 'key_item', kind: 'checkpoint', position: { x: 3, y: 1 }, width: 1, height: 1, active: false, actionIds: [],
  }
  const gateLock: WorldObject = {
    id: 'gate_lock', kind: 'switch', position: { x: 26, y: 10 }, width: 4, height: 4, active: false, actionIds: ['unlock_gate'],
  }
  const exitGate: WorldObject = {
    id: 'exit_gate', kind: 'gate', position: { x: 32, y: 0 }, width: 2, height: 24, active: true, actionIds: [],
  }
  const exitGoal: WorldObject = {
    id: 'exit_goal', kind: 'goal', position: { x: 36, y: 8 }, width: 2, height: 8, active: true, actionIds: [],
  }

  const walk = defineAction('navigate', { id: 'walk' })
  const wait = defineAction('wait', { id: 'wait', durationTicks: DECISION_INTERVAL })
  const readClue = inspectClue({ id: 'read_clue', targetId: 'clue_board', clueId: 'clue_fact' })
  const takeKey = collectItem({
    id: 'take_key',
    targetId: 'key_pedestal',
    itemId: 'key_item',
    requires: [{ op: 'objectActive', objectId: 'clue_fact', value: true }],
  })
  const unlock = unlockGate({ id: 'unlock_gate', targetId: 'gate_lock', gateId: 'exit_gate', keyId: 'key_item' })

  it('selects the highest-utility unsatisfied finite positive goal with lexical tie-breaking', () => {
    const registry = [walk, wait]
    const knownObjects = [clueFact, exitGoal]
    const evidence = makeEvidence({
      knownObjects,
      options: [makeOption('wait')],
    })
    const record = makeRecord({ alternatives: [feasibleRow('wait', 0.2)], selected: 'wait' })
    const goals: PlanningGoal[] = [
      { id: 'already_done', completeWhen: { op: 'objectActive', objectId: 'clue_fact', value: false }, utility: 10 },
      { id: 'zero', completeWhen: { op: 'atObject', objectId: 'exit_goal' }, utility: 0 },
      { id: 'neg', completeWhen: { op: 'atObject', objectId: 'exit_goal' }, utility: -2 },
      { id: 'nan', completeWhen: { op: 'atObject', objectId: 'exit_goal' }, utility: () => Number.NaN },
      { id: 'inf', completeWhen: { op: 'atObject', objectId: 'exit_goal' }, utility: () => Number.POSITIVE_INFINITY },
      { id: 'beta', completeWhen: { op: 'atObject', objectId: 'exit_goal' }, utility: 0.7 },
      { id: 'alpha', completeWhen: { op: 'atObject', objectId: 'exit_goal' }, utility: () => 0.7 },
    ]
    const decision = planDecision(registry, goals, record, evidence)
    expect(decision.goalId).toBe('alpha')
    expect(decision.selected).toBe('wait')

    const noGoal = planDecision(registry, [goals[0]!, goals[1]!], record, evidence)
    expect(noGoal).toEqual({ goalId: null, status: 'noGoal', steps: [], selected: 'wait', nodes: 0 })
  })

  it('plans a clue-based multi-step goal by composing registered actions', () => {
    const registry = [walk, wait, readClue, takeKey, unlock]
    const knownObjects = [clueBoard, clueFact, keyPedestal, keyItem, gateLock, exitGate, exitGoal]
    const evidence = makeEvidence({
      position: { x: 7, y: 12 },
      knownObjects,
      options: [
        makeOption('walk', { targetId: 'clue_board', destination: { x: 10, y: 12 } }),
        makeOption('wait'),
      ],
    })
    const record = makeRecord({
      alternatives: [feasibleRow('walk', 0.6), feasibleRow('wait', 0.1)],
      selected: 'wait',
    })
    const goals: PlanningGoal[] = [
      {
        id: 'escape',
        completeWhen: {
          op: 'all',
          children: [
            { op: 'objectActive', objectId: 'exit_gate', value: false },
            { op: 'atObject', objectId: 'exit_goal' },
          ],
        },
        utility: 1,
      },
    ]

    const decision = planDecision(registry, goals, record, evidence)
    expect(decision.goalId).toBe('escape')
    expect(decision.status).toBe('found')
    expect(decision.selected).toBe('walk')
    expect(decision.steps).toEqual([
      { actionId: 'walk', targetId: 'clue_board' },
      { actionId: 'read_clue', targetId: 'clue_board' },
      { actionId: 'walk', targetId: 'key_pedestal' },
      { actionId: 'take_key', targetId: 'key_pedestal' },
      { actionId: 'walk', targetId: 'gate_lock' },
      { actionId: 'unlock_gate', targetId: 'gate_lock' },
      { actionId: 'walk', targetId: 'exit_goal' },
    ])
  })

  it('plans energy recovery, timed-passage waits, cooldown waits, and switch activation', () => {
    const restStation: WorldObject = {
      id: 'rest_pad', kind: 'rest', position: { x: 1, y: 11 }, width: 4, height: 4, active: true, actionIds: ['nap'],
    }
    const supply: WorldObject = {
      id: 'supply', kind: 'resource', position: { x: 8, y: 11 }, width: 4, height: 4, active: true, actionIds: ['grab'],
    }
    const lever: WorldObject = {
      id: 'lever', kind: 'switch', position: { x: 16, y: 11 }, width: 4, height: 4, active: false, actionIds: ['flip'],
    }
    const nap = restAtStation({ id: 'nap', targetId: 'rest_pad', energy: 0.6 })
    const grab = collectResource({ id: 'grab', targetId: 'supply', energy: 0.2 })
    const flip = defineAction('inspect', {
      ...pressSwitch({ id: 'flip', targetId: 'lever' }).definition,
      energyCost: 0.5,
    })
    const evidence = makeEvidence({
      position: { x: 2, y: 12 },
      stats: { energy: 0.1, morale: 0.5, focus: 0.5, confidence: 0.5 },
      knownObjects: [restStation, supply, lever],
      options: [
        makeOption('nap', { targetId: 'rest_pad' }),
        makeOption('walk', { targetId: 'lever', destination: { x: 16, y: 12 } }),
        makeOption('wait'),
      ],
    })
    const record = makeRecord({
      alternatives: [feasibleRow('nap', 0.3), feasibleRow('walk', 0.5), feasibleRow('wait', 0.1)],
      selected: 'wait',
    })
    const restGoal: PlanningGoal = {
      id: 'flip_lever',
      completeWhen: { op: 'objectActive', objectId: 'lever', value: true },
      utility: 1,
    }
    const energyPlan = planDecision([walk, wait, nap, grab, flip], [restGoal], record, evidence)
    expect(energyPlan.status).toBe('found')
    expect(energyPlan.selected).toBe('nap')
    expect(energyPlan.steps.map(s => s.actionId)).toEqual(['nap', 'walk', 'flip'])

    // Timed passage closed at tick 7 (7 % 12 = 7 >= 6) waits until tick 13 (13 % 12 = 1 < 6) and respects cooldowns.
    const arch: WorldObject = {
      id: 'arch', kind: 'puzzle', position: { x: 1, y: 11 }, width: 4, height: 4, active: true,
      actionIds: ['timed-passage--12--6--arch'],
    }
    const marker: WorldObject = {
      id: 'token', kind: 'checkpoint', position: { x: 8, y: 11 }, width: 1, height: 1, active: false, actionIds: [],
    }
    const passage = timedPassage({ id: 'arch', targetId: 'arch', periodTicks: 12, openTicks: 6, tokenId: 'token' })
    const malformed = defineAction('inspect', { id: 'timed-passage--0--0--bad', name: 'bad' })
    const timedGoal: PlanningGoal = {
      id: 'earn_token',
      completeWhen: { op: 'objectActive', objectId: 'token', value: true },
      utility: 1,
    }
    const closedEvidence = makeEvidence({
      tick: 7,
      knownObjects: [arch, marker],
      options: [
        makeOption(passage.definition.id, { targetId: 'arch', cooldownUntil: 13 }),
        makeOption('wait'),
      ],
    })
    const closedRecord = makeRecord({
      tick: 7,
      alternatives: [feasibleRow(passage.definition.id, 0.9), feasibleRow('wait', 0.1)],
      selected: passage.definition.id,
    })
    const timedPlan = planDecision([wait, passage, malformed], [timedGoal], closedRecord, closedEvidence)
    expect(timedPlan.status).toBe('found')
    expect(timedPlan.selected).toBe('wait')
    expect(timedPlan.steps).toEqual([
      { actionId: 'wait', targetId: null },
      { actionId: passage.definition.id, targetId: 'arch' },
    ])

    // On an open tick (13), no goal falls back away from a still-closed action and handles malformed IDs cleanly.
    const closedNoGoal = planDecision([wait, passage, malformed], [], closedRecord, closedEvidence)
    expect(closedNoGoal.selected).toBe('wait')
  })

  it('interrupts invalidated continuing actions and rejects unsafe team switches', () => {
    const gate: WorldObject = {
      id: 'gate_t', kind: 'gate', position: { x: 30, y: 0 }, width: 2, height: 20, active: true, actionIds: [],
    }
    const plateA: WorldObject = {
      id: 'plate_a', kind: 'switch', position: { x: 1, y: 11 }, width: 4, height: 4, active: false, actionIds: ['team-switch--pair'],
    }
    const plateB: WorldObject = {
      id: 'plate_b', kind: 'switch', position: { x: 20, y: 11 }, width: 4, height: 4, active: false, actionIds: ['team-switch--pair'],
    }
    const pair = teamSwitch('pair', 'gate_t')
    const openGoal: PlanningGoal = {
      id: 'open_pair',
      completeWhen: { op: 'objectActive', objectId: 'gate_t', value: false },
      utility: 1,
    }

    // Continuing interruptible action whose precondition became false is dropped in favor of safe fallback.
    const hold = defineAction('wait', {
      id: 'hold',
      durationTicks: 12,
      interruptible: true,
      precondition: { op: 'objectActive', objectId: 'gate_t', value: true },
    })
    const invalidated = planDecision(
      [hold, wait],
      [],
      makeRecord({ alternatives: [feasibleRow('hold', 0.9), feasibleRow('wait', 0.1)], selected: 'hold' }),
      makeEvidence({
        knownObjects: [{ ...gate, active: false }],
        incumbent: 'hold',
        remainingTicks: 6,
        options: [makeOption('hold', { continuing: true }), makeOption('wait')],
      }),
    )
    expect(invalidated.selected).toBe('wait')

    // Stale or reported peer observations do not authorize a team switch.
    const stalePeerRecord = makeRecord({
      tick: 7,
      observations: [
        { subject: 'agent:sol', position: { x: 22, y: 13 }, tick: 1, confidence: 1, source: { type: 'sight' } },
        { subject: 'agent:vex', position: { x: 22, y: 13 }, tick: 7, confidence: 0.9, source: { type: 'report', from: 'agent:sol' } },
      ],
      alternatives: [feasibleRow(pair.definition.id, 0.9), feasibleRow('wait', 0.1)],
      selected: pair.definition.id,
    })
    const pairEvidence = makeEvidence({
      tick: 7,
      knownObjects: [plateA, plateB, gate],
      options: [makeOption(pair.definition.id, { targetId: 'plate_a' }), makeOption('wait')],
    })
    const denied = planDecision([pair, wait], [openGoal], stalePeerRecord, pairEvidence)
    expect(denied.status).toBe('unreachable')
    expect(denied.selected).toBe('wait')

    // A fresh sight observation of a partner on the second plate enables the team switch.
    const livePeerRecord = makeRecord({
      tick: 7,
      observations: [
        { subject: 'agent:sol', position: { x: 22, y: 13 }, tick: 7, confidence: 1, source: { type: 'sight' } },
      ],
      alternatives: [feasibleRow(pair.definition.id, 0.9), feasibleRow('wait', 0.1)],
      selected: 'wait',
    })
    const approved = planDecision([pair, wait], [openGoal], livePeerRecord, pairEvidence)
    expect(approved.status).toBe('found')
    expect(approved.selected).toBe(pair.definition.id)
    expect(approved.steps).toEqual([{ actionId: pair.definition.id, targetId: 'plate_a' }])

    // If no safe action remains, fallback returns null.
    const noSafe = planDecision(
      [pair],
      [openGoal],
      makeRecord({ tick: 7, alternatives: [feasibleRow(pair.definition.id, 0.9)], selected: pair.definition.id }),
      makeEvidence({ tick: 7, knownObjects: [plateA, plateB, gate], options: [makeOption(pair.definition.id, { targetId: 'plate_a' })] }),
    )
    expect(noSafe.selected).toBe(null)
  })

  it('terminates impossible goals within configured budgets and respects negated unknown facts', () => {
    const registry = [walk, wait, readClue, takeKey, unlock]
    // Missing clue_fact keeps the negated goal unsatisfied and search terminates within budget.
    const knownWithoutGate = [clueBoard, keyPedestal, keyItem, gateLock]
    const evidence = makeEvidence({
      position: { x: 7, y: 12 },
      knownObjects: knownWithoutGate,
      options: [makeOption('walk', { targetId: 'clue_board', destination: { x: 10, y: 12 } }), makeOption('wait')],
    })
    const record = makeRecord({
      alternatives: [feasibleRow('walk', 0.6), feasibleRow('wait', 0.1)],
      selected: 'walk',
    })
    const impossible: PlanningGoal = {
      id: 'impossible',
      completeWhen: { op: 'not', child: { op: 'objectActive', objectId: 'exit_gate', value: true } },
      utility: 1,
    }
    const tight = planDecision(registry, [impossible], record, evidence, { maxDepth: 4, maxNodes: 6 })
    expect(tight.goalId).toBe('impossible')
    expect(tight.selected).toBe('walk')
    expect(tight.steps).toEqual([])
    expect(tight.nodes <= 6).toBe(true)
    expect(tight.status === 'nodeLimit' || tight.status === 'depthLimit' || tight.status === 'unreachable').toBe(true)
  })

  it('completes the clue-based multi-step goal end-to-end inside createSimulation', () => {
    const consumeClue = {
      ...readClue.definition,
      effects: [...readClue.definition.effects, { op: 'setObjectActive' as const, objectId: 'clue_board', value: false }],
    }
    const consumeLock = {
      ...unlock.definition,
      effects: [...unlock.definition.effects, { op: 'setObjectActive' as const, objectId: 'gate_lock', value: true }],
    }
    const registry = createActionRegistry([
      walk.definition,
      wait.definition,
      consumeClue,
      takeKey.definition,
      consumeLock,
    ])
    const config = makeCourseConfig(
      [clueBoard, clueFact, keyPedestal, keyItem, gateLock, exitGate, exitGoal],
      registry.filter(entry => entry.definition.id !== 'explore' && entry.definition.id !== 'replan'),
    )
    const goals: PlanningGoal[] = [
      { id: 'unlock_exit', completeWhen: { op: 'objectActive', objectId: 'exit_gate', value: false }, utility: 1 },
      { id: 'reach_exit', completeWhen: { op: 'atObject', objectId: 'exit_goal' }, utility: 0.5 },
    ]
    const selectedByAda: string[] = []
    const hook = createPlanningHook(registry, goals, { maxDepth: 10, maxNodes: 256 })
    const sim = createSimulation(config, 'run:clue', (record, evidence) => {
      const choice = hook(record, evidence)
      if (record.agentId === 'agent:ada' && choice) selectedByAda.push(choice)
      return choice
    })
    for (let tick = 0; tick < 600; tick++) {
      sim.step()
      if (sim.snapshot().status === 'ended') break
    }
    const end = sim.snapshot()
    expect(end.objects.find(o => o.id === 'object:exit_gate')?.active).toBe(false)
    expect(end.objects.find(o => o.id === 'object:key_pedestal')?.active).toBe(false)
    expect(end.objects.find(o => o.id === 'object:clue_fact')?.active).toBe(true)
    expect(end.agents.every(a => a.result.status === 'finished')).toBe(true)
    expect(selectedByAda.includes('read_clue')).toBe(true)
    expect(selectedByAda.includes('take_key')).toBe(true)
    expect(selectedByAda.includes('unlock_gate')).toBe(true)
  })
})
