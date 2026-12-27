import { parseConfiguration, parseReplay, SnapshotSchema, TICKS_PER_SECOND } from '@traitverse/schema/index'
import type { WorldObject } from '@traitverse/schema/index'
import { asWorkerSimulation, createSimulation, DECISION_INTERVAL, EVENT_CAPACITY, RandomStream } from '../index'
import { distanceToRect, move } from '../physics/movement'
import type { Body } from '../physics/movement'

// Keep Vitest's Node ambient types out of the ES2022-only core project.
const testRunner = 'vitest'
const { describe, expect, it } = await import(testRunner)

const goal: WorldObject = { id: 'exit', kind: 'goal', active: true, position: { x: 28, y: 0 },
  width: 1, height: 16, actionIds: ['walk'] }
const wall: WorldObject = { ...goal, id: 'panel', kind: 'wall', position: { x: 12, y: 4 },
  width: 0.001, height: 8, actionIds: [] }

function configuration(limit = 600, objects = [goal], moveEnabled = true) {
  const ids = ['ada', 'sol']
  return parseConfiguration({ kind: 'configuration', configVersion: 1, seed: 42,
    scenario: { id: 'course', name: 'Course', width: 32, height: 16, tickLimit: limit, objects,
      starts: ids.map((templateId, i) => ({ templateId, position: { x: 2, y: 5 + i * 6 } })),
      objectives: [{ id: 'finish', name: 'Finish', completeWhen: { op: 'atObject', objectId: goal.id } }] },
    traits: [{ id: 'focus', name: 'Focus', description: '', color: '#123456', modifiers: [] }],
    characters: ids.map(id => ({ id, name: id, color: '#123456', traits: [{ traitId: 'focus', intensity: 1 }] })),
    actions: [{ id: 'walk', name: 'Walk', handler: moveEnabled ? 'move' : 'wait', durationTicks: 1,
      energyCost: 0, interruptible: true, precondition: { op: 'always' }, effects: [] }] })
}

const runId = 'run:local'
const add = (sequence: number, object: WorldObject, tick = 1) => ({
  runId, sequence, tick, command: { type: 'addObject' as const, object },
} as const)

describe('headless lifecycle', () => {
  it('preserves staged and committed work, inspector data and subsequent random draws across JSON', () => {
    const config = configuration()
    const a = createSimulation(config)
    for (let i = 0; i < 25; i++) a.step()
    a.events()
    a.dispatch(add(1, { ...wall, position: { x: 10, y: 0 } }, 26))
    const b = createSimulation(config, 'run:other')
    const record = JSON.parse(JSON.stringify(a.serialize()))
    b.restore(record)
    expect(b.snapshot()).toEqual(a.snapshot())
    expect(b.events()).toEqual([])
    for (let i = 0; i < 50; i++) { a.step(); b.step() }
    expect(a.mapRevision).toBe(1)
    expect(b.mapRevision).toBe(1)
    expect(b.events()).toEqual(a.events())
    expect(b.serialize()).toEqual(a.serialize())
  })

  it('commits valid edits in sequence, rejects invalid edits, and clears the run on reset', () => {
    const s = createSimulation(configuration())
    s.dispatch(add(1, wall))
    s.dispatch(add(2, wall))
    s.dispatch(add(3, { ...wall, id: 'occupied', position: { x: 2, y: 5 } }))
    s.dispatch({ runId, sequence: 4, tick: 1, command: { type: 'removeObject', objectId: 'object:exit' } })
    expect(s.snapshot().objects).toHaveLength(1)
    expect(s.events()).toEqual([])
    s.step()
    expect(s.mapRevision).toBe(1)
    expect(s.snapshot().objects).toHaveLength(2)
    const rejected = s.events().filter(e => e.type === 'commandRejected')
    expect(rejected.map(e => e.commandSequence)).toEqual([2, 3, 4])
    expect(rejected.map(e => e.reason)).toEqual(['Duplicate object ID', 'Object overlaps an agent', 'Object is required by an objective'])
    const copy = createSimulation(configuration())
    copy.restore(JSON.parse(JSON.stringify(s.serialize())))
    for (const sim of [s, copy]) {
      sim.dispatch({ runId, sequence: 4, tick: 2, command: { type: 'stop' } })
      sim.dispatch({ runId, sequence: 5, tick: 2, command: { type: 'removeObject', objectId: 'object:panel' } })
      sim.step()
    }
    expect(copy.events()).toEqual(s.events())
    expect(copy.mapRevision).toBe(2)
    s.dispatch({ runId, sequence: 6, tick: 3, command: { type: 'stop' } })
    s.reset('run:new')
    expect(s.mapRevision).toBe(0)
    expect(s.snapshot()).toEqual(createSimulation(configuration(), 'run:new').snapshot())
    expect(s.events()).toEqual([])
    s.step()
    expect(s.snapshot().status).toBe('running')
  })

  it('verifies strict replay checkpoints before replacing a running simulation', () => {
    const s = createSimulation(configuration())
    s.step()
    const snapshot = s.snapshot()
    snapshot.agents[0]!.position.x = 100
    expect(s.snapshot().agents[0]!.position.x).toBeLessThan(3)
    const record = parseReplay(s.serialize())
    record.checkpoints[0]!.snapshot.agents[0]!.position.x = 8
    expect(() => s.restore(record)).toThrow(/checkpoint/i)
    expect(s.snapshot().tick).toBe(1)
    expect(s.events().length).toBeGreaterThan(0)
  })

  it('produces same-tick finish ties and exactly one terminal event', () => {
    const sim = createSimulation(configuration())
    for (let i = 0; i < 600; i++) sim.step()
    const end = SnapshotSchema.parse(sim.snapshot())
    expect(end.status).toBe('ended')
    expect(end.agents.map(a => a.result)).toEqual(Array(2).fill({ status: 'finished', finishTick: end.tick }))
    const events = sim.events()
    expect(events.filter(e => e.type === 'goalCrossed')).toHaveLength(2)
    expect(events.at(-1)).toMatchObject({ type: 'ended', reason: 'completed', tick: end.tick })
    expect(sim.events()).toEqual([])
  })

  it('resolves simultaneous writes once per round and rotates the winning ID', () => {
    const base = configuration(20)
    const station = { ...wall, id: 'station', kind: 'switch', position: { x: 1, y: 0 }, width: 2, height: 16, actionIds: ['press'] }
    const press = { ...base.actions[0], id: 'press', handler: 'interact', energyCost: 0.1 }
    const input = { ...base, actions: [press], scenario: { ...base.scenario, objects: [{ ...goal, actionIds: [] }, station] } }
    const simulate = (reverse: boolean) => {
      const s = createSimulation(parseConfiguration({ ...input,
        characters: reverse ? [...base.characters].reverse() : base.characters }))
      s.step()
      expect(s.snapshot().agents.map(a => a.energy)).toEqual([0.9, 1])
      for (let i = 0; i < DECISION_INTERVAL; i++) s.step()
      expect(s.snapshot().agents.map(a => a.energy)).toEqual([0.9, 0.9])
      return s.events()
    }
    expect(simulate(true)).toEqual(simulate(false))
  })

  it('navigates around a thin wall without penetrating it or another agent', () => {
    const sim = createSimulation(configuration(900, [goal, wall]))
    for (let i = 0; i < 900; i++) {
      sim.step()
      const state = sim.snapshot()
      const [a, b] = state.agents
      expect(Math.hypot(a!.position.x - b!.position.x, a!.position.y - b!.position.y)).toBeGreaterThanOrEqual(a!.radius + b!.radius - 1e-12)
      for (const actor of state.agents) expect(distanceToRect(actor.position, wall)).toBeGreaterThanOrEqual(actor.radius - 1e-12)
      if (state.status === 'ended') break
    }
    expect(sim.snapshot().agents.every(a => a.result.status === 'finished')).toBe(true)
  })

  it('terminates at the limit and invokes the decision hook only at a fixed tick cadence', () => {
    const ticks: number[] = []
    const s = createSimulation(configuration(14), runId, record => { ticks.push(record.tick); return null })
    for (let i = 0; i < 30; i++) s.step()
    expect(ticks).toEqual([1, 1, 1 + DECISION_INTERVAL, 1 + DECISION_INTERVAL, 13, 13])
    expect(s.snapshot().tick).toBe(14)
    expect(s.snapshot().agents.every(a => a.result.status === 'dnf')).toBe(true)
    expect(s.events().at(-1)).toMatchObject({ type: 'ended', reason: 'tickLimit' })
  })

  it('bounds undrained events while preserving crossings and termination', () => {
    const s = createSimulation(configuration())
    for (let i = 0; i < 600; i++) s.step()
    for (let i = 0; i < EVENT_CAPACITY * 2; i++) s.dispatch(add(1, wall))
    const events = s.events()
    expect(events).toHaveLength(EVENT_CAPACITY)
    expect(events.filter(e => e.type === 'goalCrossed')).toHaveLength(2)
    expect(events.filter(e => e.type === 'ended')).toHaveLength(1)
    expect(events.every((e, i) => !i || e.sequence > events[i - 1]!.sequence)).toBe(true)
  })

  it('keeps the worker-facing V1 export and event stream within the wire schemas', () => {
    const core = createSimulation(configuration())
    const reasons: string[] = []
    const worker = asWorkerSimulation(core, e => reasons.push(e.reason))
    worker.dispatch(add(1, wall))
    worker.dispatch(add(2, wall))
    expect(parseReplay(worker.serialize()).commands).toEqual([])
    worker.step()
    expect(worker.events().map(e => e.type)).toEqual(['commandApplied', 'decision', 'decision'])
    expect(reasons).toEqual(['Duplicate object ID'])
    expect(parseReplay(worker.serialize()).commands).toHaveLength(1)
  })
})

describe('movement and random streams', () => {
  it('sweeps high-speed circles against a thin wall and another circle', () => {
    for (const obstacle of ['wall', 'agent']) {
      const body: Body = { position: { x: 2, y: 6 }, velocity: { x: 6000, y: 0 }, radius: 0.5 }
      const neighbor = { position: { x: 12, y: 6 }, radius: 0.5 }
      move(body, { x: 31, y: 6 }, 32, 16, obstacle === 'wall' ? [wall] : [], obstacle === 'agent' ? [body, neighbor] : [body])
      expect(body.position.x).toBeCloseTo(obstacle === 'wall' ? 11.5 : 11)
      expect(body.velocity.x).toBe(0)
      if (obstacle === 'wall') expect(distanceToRect(body.position, wall)).toBeGreaterThanOrEqual(body.radius)
    }
  })
  it('accelerates gradually and bounds normal movement speed', () => {
    const body: Body = { position: { x: 1, y: 1 }, velocity: { x: 0, y: 0 }, radius: 0.5 }
    const advance = () => move(body, { x: 100, y: 1 }, 120, 10, [], [body])
    advance()
    expect(body.velocity.x).toBeCloseTo(0.5 * 72 / TICKS_PER_SECOND)
    for (let i = 0; i < 20; i++) advance()
    expect(body.velocity.x).toBe(6)
  })
  it('resumes a named stream at its exact state, independently of other draws', () => {
    const a = RandomStream.named(0, 'agent:ada'), b = RandomStream.named(0, 'agent:ada')
    const world = RandomStream.named(0, 'world')
    for (let i = 0; i < 32; i++) { world.next(); expect(a.next()).toBe(b.next()) }
    const recovered = new RandomStream(a.serialize())
    expect(recovered.next()).toBe(a.next())
    expect(world.next()).not.toBe(a.next())
  })
})

const neutralAbilities = {
  moveSpeed: 0.5, maxEnergy: 0.5, perceptionRange: 0.5, puzzleProficiency: 0.5,
  interactionSkill: 0.5, planningCapacity: 0.5, learningCapacity: 0.5, memoryCapacity: 0.5,
}

describe('workshop profiles and run-scoped adaptation', () => {
  const profile = (overrides: Partial<typeof neutralAbilities> = {}, adaptive = false) =>
    parseConfiguration({ ...configuration(), runtime: {
      version: 1, adaptive, capabilitiesByCharacterId: { ada: { ...neutralAbilities, ...overrides } },
    } })

  it('rejects partial, nonfinite, out-of-range, extended and unassigned profiles', () => {
    for (const invalid of [
      { ada: { moveSpeed: 1 } },
      { ada: { ...neutralAbilities, moveSpeed: Infinity } },
      { ada: { ...neutralAbilities, learningCapacity: -0.01 } },
      { ada: { ...neutralAbilities, interactionSkill: 1.01 } },
      { ada: { ...neutralAbilities, unknown: 1 } },
      { missing: neutralAbilities },
    ]) {
      expect(() => parseConfiguration({ ...configuration(),
        runtime: { version: 1, capabilitiesByCharacterId: invalid } })).toThrow()
    }
  })

  it('leaves canonical events and physical positions unchanged for neutral inputs', () => {
    const original = createSimulation(configuration())
    const neutral = createSimulation(profile())
    for (let tick = 0; tick < 200; tick++) {
      original.step()
      neutral.step()
      expect(neutral.events()).toEqual(original.events())
    }
    expect(neutral.snapshot()).toEqual(original.snapshot())
  })

  it('changes sight and speed independently without revealing distant goals', () => {
    const near = createSimulation(profile({ perceptionRange: 0 }))
    const quick = createSimulation(profile({ moveSpeed: 1 }))
    const slow = createSimulation(profile({ moveSpeed: 0 }))
    near.step()
    const observations = near.snapshot().agents.map(a => a.lastDecision!.observations.map(o => o.subject))
    expect(observations[0]).not.toContain('object:exit')
    expect(observations[1]).toContain('object:exit')
    for (let i = 0; i < 20; i++) { quick.step(); slow.step() }
    expect(quick.snapshot().agents[0]!.position.x).toBeGreaterThan(slow.snapshot().agents[0]!.position.x)
    expect(quick.snapshot().agents[1]!.position).toEqual(slow.snapshot().agents[1]!.position)
  })

  it('charges the scored energy fraction during execution', () => {
    const cost = 0.15
    const config = profile({ maxEnergy: 1 })
    const sim = createSimulation(parseConfiguration({ ...config,
      actions: config.actions.map(action => ({ ...action, energyCost: cost })) }))
    sim.step()
    const [ada, sol] = sim.snapshot().agents
    expect(ada!.energy).toBeCloseTo(1 - cost / 1.25)
    expect(sol!.energy).toBeCloseTo(1 - cost)
    const chosen = ada!.lastDecision!.alternatives.find(a => a.actionId === ada!.lastDecision!.selected)
    expect(chosen?.feasible && chosen.factors.cost).toBeCloseTo(-0.12 * (0.8 * cost / 1.25 + 0.2 / 30))
  })

  it('weighs unexplored space against known progress across seeds without fixing a winner', () => {
    const checkpoint = { ...goal, id: 'post', kind: 'checkpoint' as const, position: { x: 8, y: 0 } }
    const base = configuration(60, [goal, checkpoint])
    const opening = (seed: number, curiosity: number, perceptionRange: number) => {
      const sim = createSimulation(parseConfiguration({
        ...base, seed,
        traits: [{ ...base.traits[0], modifiers: [
          { dimension: 'planning', value: -curiosity }, { dimension: 'curiosity', value: curiosity },
        ] }],
        runtime: { version: 1, adaptive: true,
          capabilitiesByCharacterId: { ada: { ...neutralAbilities, perceptionRange } } },
      }))
      sim.step()
      return sim.snapshot().agents[0]!.lastDecision!.selected
    }
    for (const seed of [0, 900, 20261220]) {
      // Same character, starting slot and world. The exit lies beyond short sight.
      expect(opening(seed, 1, 0)).toBe('explore')
      expect(opening(seed, -1, 0)).toBe('walk')
      expect(opening(seed, 1, 1)).toBe('walk')
    }
  })

  it('replays adaptive movement exactly across seeds and resets learned changes', () => {
    for (const seed of [0, 42, 0xffffffff]) {
      const config = parseConfiguration({ ...profile({ moveSpeed: 0.65, learningCapacity: 0.8 }, true), seed })
      const sim = createSimulation(config)
      for (let tick = 0; tick < 40; tick++) sim.step()
      const practice = sim.telemetry().learningByAgent['agent:ada']!.practice
      expect(practice.baseCapabilities.values.moveSpeed).toBe(0.65)
      expect(practice.effectiveCapabilities.values.moveSpeed).toBeGreaterThan(0.65)
      expect(practice.totalGain).toBeLessThanOrEqual(practice.maxTotalRunGain)
      const replay = parseReplay(JSON.stringify(sim.serializeReplay()))
      const restored = createSimulation(configuration())
      restored.restore(replay)
      sim.events()
      for (let tick = 0; tick < 40; tick++) { sim.step(); restored.step() }
      expect(restored.events()).toEqual(sim.events())
      expect(restored.snapshot()).toEqual(sim.snapshot())
      expect(restored.telemetry()).toEqual(sim.telemetry())
      sim.reset('run:fresh')
      expect(sim.telemetry().learningByAgent['agent:ada']!.practice.totalGain).toBe(0)
      const fresh = createSimulation(config, 'run:fresh')
      for (let tick = 0; tick < 40; tick++) { sim.step(); fresh.step() }
      expect(sim.snapshot()).toEqual(fresh.snapshot())
      expect(sim.events()).toEqual(fresh.events())
    }
  })
})
