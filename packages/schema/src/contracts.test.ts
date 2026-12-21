import { describe, expect, expectTypeOf, it } from 'vitest'
import { ConfigurationSchema, DecisionRecordSchema, ENGINE_VERSION, EffectSchema, LIMITS, PredicateSchema,
  WorldObjectSchema, parseConfiguration, parseReplay, parseWorkerRequest, parseWorkerResponse } from '@traitverse/schema/index'
import type { ActionDefinition, CharacterTemplate, Objective, Predicate, Scenario, SimulationCommand,
  TraitDefinition, WorldObject } from '@traitverse/schema/index'

function config() {
  const goal = { id: 'exit', kind: 'goal', position: { x: 8, y: 0 }, width: 1, height: 8, active: true, actionIds: ['walk'] }
  return {
    kind: 'configuration', configVersion: 1, seed: 42,
    scenario: { id: 'course', name: 'Course', width: 10, height: 10, tickLimit: 900,
      starts: ['ada', 'sol'].map((templateId, y) => ({ templateId, position: { x: 1, y } })),
      objects: [goal], objectives: [{ id: 'finish', name: 'Finish', completeWhen: { op: 'atObject', objectId: 'exit' } }] },
    traits: [{ id: 'focus', name: 'Focus', color: '#abcdef', description: '', modifiers: [{ dimension: 'planning', value: 0.5 }] }],
    characters: ['ada', 'sol'].map(id => ({ id, name: id, color: '#ffffff', traits: [{ traitId: 'focus', intensity: 1 }] })),
    actions: [{ id: 'walk', name: 'Walk', handler: 'move', durationTicks: 1, energyCost: 0,
      interruptible: true, precondition: { op: 'always' }, effects: [] }],
  }
}

const runId = 'run:demo'
const command = { runId, tick: 1, sequence: 1, command: { type: 'removeObject', objectId: 'object:temporary' } }
const replay = () => ({ kind: 'replay', replayVersion: 1, engineVersion: ENGINE_VERSION, runId,
  throughTick: 2, initialConfig: config(), commands: [], checkpoints: [] })
const header = { protocolVersion: 1, requestId: 0, runId }
const snapshot = { runId, tick: 1, status: 'running', objects: [], agents: ['ada', 'sol'].map(id =>
  ({ id: 'agent:' + id, position: { x: 1, y: 1 }, radius: 0.25, energy: 1, result: { status: 'active' }, lastDecision: null })) }

describe('configuration import', () => {
  it('shares component types between frozen configuration, core handlers and worker commands', () => {
    const parsed = parseConfiguration(config())
    expectTypeOf(parsed.scenario).toMatchTypeOf<Scenario>()
    expectTypeOf(parsed.characters).items.toMatchTypeOf<CharacterTemplate>()
    expectTypeOf(parsed.traits).items.toMatchTypeOf<TraitDefinition>()
    expectTypeOf(parsed.actions).items.toMatchTypeOf<ActionDefinition>()
    expectTypeOf(parsed.scenario.objectives).items.toMatchTypeOf<Objective>()
    expectTypeOf(parsed.actions[0]!.precondition).toMatchTypeOf<Predicate>()
    const object = parsed.scenario.objects[0]!
    expectTypeOf(object).toMatchTypeOf<WorldObject>()
    const command: SimulationCommand = { type: 'addObject', object }
    expect(parseWorkerRequest({ ...header, type: 'dispatch', command })).toEqual({ ...header, type: 'dispatch', command })
    expect(Object.isFrozen(WorldObjectSchema.parse(object).actionIds)).toBe(true)
  })
  it('isolates inputs and freezes every nested template', () => {
    const input = config()
    const result = parseConfiguration(input)
    expect(parseConfiguration(JSON.stringify(input))).toEqual(result)
    input.characters[0]!.traits[0]!.intensity = 0
    expect(result.characters[0]!.traits[0]!.intensity).toBe(1)
    expect(Object.isFrozen(result.characters[0]!.traits[0])).toBe(true)
    expect(Object.isFrozen(input)).toBe(false)
  })
  it('reports invalid references and duplicate IDs at the content field', () => {
    const input = config()
    input.characters[0]!.traits[0]!.traitId = 'missing'
    input.scenario.objects.push(input.scenario.objects[0]!)
    const result = ConfigurationSchema.safeParse(input)
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error.issues.map(e => e.path)).toEqual(expect.arrayContaining([
      ['scenario', 'objects', 1, 'id'], ['characters', 0, 'traits', 0, 'traitId'],
    ]))
  })
  it('rejects invalid versions, syntax, code, non-finite numbers and excess bytes', () => {
    const base = config()
    for (const bad of ['{', replay(), { ...base, configVersion: 2 }, { ...base, script: 'run()' },
      { ...base, seed: Infinity }, { ...base, seed: () => 1 }, { ...base, seed: new Date() },
      ' '.repeat(LIMITS.configBytes) + '{}', { ...base, name: '😀'.repeat(LIMITS.configBytes / 3) }]) {
      expect(() => parseConfiguration(bad)).toThrow()
    }
    let invoked = false
    expect(() => parseConfiguration({ get seed() { invoked = true; return 1 } })).toThrow(/data property/)
    expect(invoked).toBe(false)
    const cycle = { ...base, extra: {} }
    cycle.extra = cycle
    expect(() => parseConfiguration(cycle)).toThrow(/Circular/)
  })
})

describe('rule bounds', () => {
  const leaf = { op: 'always' }
  const group = (children: unknown[]) => ({ op: 'all', children })
  it('checks depth, node and reference counts independently', () => {
    let tree: unknown = leaf
    for (let i = 1; i < LIMITS.ruleDepth; i++) tree = { op: 'not', child: tree }
    expect(PredicateSchema.safeParse(tree).success).toBe(true)
    expect(() => PredicateSchema.parse({ op: 'not', child: tree })).toThrow(/depth/)
    const eight = group(Array(8).fill(leaf))
    expect(() => PredicateSchema.parse(group(Array(8).fill(eight)))).toThrow(/node limit/)
    const refs = group(Array(8).fill({ op: 'atObject', objectId: 'exit' }))
    expect(() => PredicateSchema.parse(group([refs, refs, refs]))).toThrow(/references/)
  })
  it('resolves object operands inside nested predicates and effects', () => {
    const input = config()
    const action = { ...input.actions[0], precondition: { op: 'not', child: { op: 'atObject', objectId: 'gone' } },
      effects: [{ op: 'setObjectActive', objectId: 'gone', value: false }] }
    const parsed = ConfigurationSchema.safeParse({ ...input, actions: [action] })
    expect(parsed.success).toBe(false)
    if (!parsed.success) expect(parsed.error.issues.map(e => e.path)).toEqual(expect.arrayContaining([
      ['actions', 0, 'precondition', 'child', 'objectId'], ['actions', 0, 'effects', 0, 'objectId'],
    ]))
  })
  it('accepts only literal operations, fields and bounded operands', () => {
    for (const op of [{ op: 'eval', source: 'x' }, { op: 'always', script: 'x' },
      { op: 'compareStat', stat: 'energy', cmp: 'gt', value: 2 }]) expect(PredicateSchema.safeParse(op).success).toBe(false)
    expect(EffectSchema.safeParse({ op: 'changeStat', stat: 'energy', delta: -1 }).success).toBe(true)
    expect(EffectSchema.safeParse({ op: 'changeStat', stat: 'actor.energy', delta: 1 }).success).toBe(false)
  })
})

describe('run boundaries', () => {
  it('round-trips a recording and checks version and ordered commands', () => {
    const add = { ...command, command: { type: 'addObject', object: { ...config().scenario.objects[0], id: 'temporary' } } }
    const remove = { ...command, sequence: 2 }
    const valid = { ...replay(), commands: [add, remove], checkpoints: [{ snapshot, checksum: '0123abcd' }] }
    expect(parseReplay(JSON.stringify(valid))).toEqual(valid)
    for (const bad of [config(), { ...valid, replayVersion: 2 }, { ...valid, engineVersion: '2.0.0' },
      { ...valid, initialConfig: { ...config(), configVersion: 2 } }, { ...valid, commands: [remove, add] },
      { ...valid, commands: [add, command] }, { ...valid, commands: [{ ...add, runId: 'run:other' }] },
      { ...valid, commands: [{ ...add, tick: 3 }] }, { ...valid, throughTick: 0 }]) {
      expect(() => parseReplay(bad)).toThrow()
    }
  })
  it('applies independent limits to every envelope, including nested configurations', () => {
    expect(() => parseReplay(' '.repeat(LIMITS.replayBytes + 1))).toThrow(/bytes/)
    expect(() => parseWorkerRequest(' '.repeat(LIMITS.messageBytes + 1))).toThrow(/bytes/)
    const oversized = { ...config(), extra: 'x'.repeat(LIMITS.configBytes) }
    expect(() => parseReplay({ ...replay(), initialConfig: oversized })).toThrow(/bytes/)
    expect(() => parseWorkerRequest({ ...header, type: 'start', config: oversized })).toThrow(/bytes/)
    expect(() => parseReplay({ ...replay(), throughTick: LIMITS.replayTicks + 1 })).toThrow()
  })
  it('validates nested frames, event order, and scheduling requests', () => {
    const event = { runId, tick: 1, sequence: 1, type: 'goalCrossed', agentId: 'agent:ada', objectiveId: 'finish' }
    const frame = { ...header, requestId: null, type: 'frame', tick: 1, snapshot, events: [event] }
    expect(parseWorkerRequest({ ...header, type: 'start', config: config() }).type).toBe('start')
    expect(parseWorkerResponse(frame)).toEqual(frame)
    expect(() => parseWorkerResponse({ ...frame, events: [event, event] })).toThrow(/sequence/i)
    expect(() => parseWorkerResponse({ ...frame, tick: 0 })).toThrow(/tick/)
    expect(() => parseWorkerRequest({ ...header, type: 'reset', newRunId: runId })).toThrow(/fresh/)
    expect(() => parseWorkerRequest({ ...header, type: 'pause', protocolVersion: 0 })).toThrow()
  })
  it('correlates queue acknowledgements and replay transfers with the run and tick', () => {
    const queued = { ...header, type: 'queued', tick: 0, envelope: command }
    expect(parseWorkerResponse(queued)).toEqual(queued)
    expect(() => parseWorkerResponse({ ...queued, tick: 1 })).toThrow(/next tick/)
    const recording = replay()
    const restore = { ...header, type: 'restore', replay: recording }
    const exported = { ...header, type: 'replay', tick: recording.throughTick, replay: recording }
    expect(parseWorkerRequest(restore)).toEqual(restore)
    expect(parseWorkerResponse(exported)).toEqual(exported)
    expect(() => parseWorkerRequest({ ...restore, runId: 'run:other' })).toThrow(/recorded run/)
    expect(() => parseWorkerResponse({ ...exported, tick: 0 })).toThrow(/run and tick/)
  })
  it('requires a feasible recorded alternative and contemporaneous observations', () => {
    const choice = { tick: 1, agentId: 'agent:ada', selected: 'walk', observations: [],
      alternatives: [{ actionId: 'walk', feasible: false, reason: 'cost' }] }
    expect(() => DecisionRecordSchema.parse(choice)).toThrow(/feasible/)
    expect(() => DecisionRecordSchema.parse({ ...choice, selected: null, observations: [
      { tick: 2, subject: 'object:exit', position: { x: 1, y: 1 }, source: { type: 'sight' }, confidence: 1 },
    ] })).toThrow(/later/)
  })
})
