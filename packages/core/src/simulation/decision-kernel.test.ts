import type { ActionDefinition, Configuration, DecisionRecord } from '@traitverse/schema/index'
import { parseConfiguration, SnapshotSchema } from '@traitverse/schema/index'
import { defineAction } from '../actions/registry'
import { scoreAction, selectAction } from '../decision/utility'
import { createSimulation } from '../index'

const runner = 'vitest'
const assertions = 'node:assert/strict'
const fixture = '../../../../content/scenarios/obstacle-course.json'
const { it } = await import(runner)
const { default: assert } = await import(assertions)
const course = parseConfiguration((await import(fixture, { with: { type: 'json' } })).default)

function withActions(actions: readonly ActionDefinition[]): Configuration {
  const barrier = { id: 'screen', kind: 'wall', position: { x: 25, y: 0 }, width: 2, height: 72, active: true, actionIds: [] }
  const goal = { ...barrier, id: 'exit', kind: 'goal', position: { x: 110, y: 0 } }
  return parseConfiguration({ ...course, actions, scenario: { ...course.scenario, tickLimit: 19, objects: [goal, barrier],
    objectives: [{ id: 'finish', name: 'Finish', completeWhen: { op: 'atObject', objectId: 'exit' } }] } })
}

it('reproduces six finish crossings and reconstructs every score from the sampled inputs', () => {
  const actions = new Set<string>()
  function race() {
    const sim = createSimulation(course, 'run:course', (record, evidence) => {
      assert.equal(record.tick, evidence.tick)
      assert.equal(record.selected, selectAction(record.alternatives, evidence.incumbent))
      for (const [i, alternative] of record.alternatives.entries()) {
        const details = evidence.options[i]!
        assert.equal(alternative.actionId, details.id)
        if (!alternative.feasible) { assert.equal(details.inputs, null); continue }
        assert.ok(alternative.utility >= 0 && alternative.utility <= 1)
        assert.ok(Math.abs(alternative.factors.noise) <= 0.008)
        assert.deepEqual(alternative, scoreAction(details.id, details.inputs!))
        if (details.targetId) assert.ok(record.observations.some(o => o.subject === 'object:' + details.targetId))
      }
      if (record.selected) actions.add(record.selected)
      return record.selected
    })
    const crossings = []
    for (let i = 0; i < course.scenario.tickLimit!; i++) {
      sim.step()
      const events = sim.events()
      for (const event of events) if (event.type === 'goalCrossed') crossings.push(event)
      if (events.some(e => e.type === 'ended')) break
    }
    const end = SnapshotSchema.parse(sim.snapshot())
    assert.equal(crossings.length, 6)
    assert.equal(end.agents.length, 6)
    assert.ok(crossings.every(e => e.objectiveId === 'finish'))
    assert.ok(end.agents.every(a => a.result.status === 'finished'))
    return { crossings, end }
  }
  assert.deepEqual(race(), race())
  assert.ok(actions.has('walk'))
  assert.ok(actions.has('collect_south_resource') || actions.has('collect_north_resource'))
})

it('keeps occluded state unknown through negation and records missing interaction targets', () => {
  const hidden = defineAction('wait', { id: 'conditional',
    precondition: { op: 'not', child: { op: 'objectActive', objectId: 'exit', value: true } } })
  const config = withActions([hidden.definition, defineAction('wait').definition, defineAction('collect').definition])
  function first(active: boolean) {
    const input = parseConfiguration({ ...config, scenario: { ...config.scenario,
      objects: config.scenario.objects.map(o => o.id === 'exit' ? { ...o, active } : o) } })
    const sim = createSimulation(input)
    sim.step()
    return sim.snapshot().agents.map(a => a.lastDecision!)
  }
  const records = first(true)
  assert.deepEqual(records, first(false))
  for (const record of records) {
    assert.equal(record.selected, 'wait')
    assert.ok(!record.observations.some(o => o.subject === 'object:exit'))
    assert.deepEqual(record.alternatives.filter(a => !a.feasible), [
      { feasible: false, actionId: 'collect', reason: 'noTarget' },
      { feasible: false, actionId: 'conditional', reason: 'precondition' },
    ])
  }
})

it('charges a commitment once and enforces locks, interruption cooldown and energy gates', () => {
  for (const interruptible of [false, true]) {
    const work = defineAction('wait', { id: 'work', durationTicks: 13, interruptible, energyCost: 0.8,
      effects: [{ op: 'changeStat', stat: 'energy', delta: 0.1 }] }).definition
    const config = withActions([work, defineAction('wait').definition])
    const records: DecisionRecord[] = []
    const sim = createSimulation(config, 'run:commit', r => {
      if (r.agentId === 'agent:ada') records.push(r)
      return r.tick === 1 ? 'work' : r.alternatives.find(a => a.feasible && a.actionId === 'wait')?.actionId ?? 'work'
    })
    for (let tick = 1; tick <= 19; tick++) sim.step()
    assert.ok(sim.snapshot().agents.every(a => Math.abs(a.energy - 0.3) < 1e-12))
    const option = (i: number, id: string) => records[i]!.alternatives.find(a => a.actionId === id)
    if (interruptible) {
      assert.equal(option(1, 'wait')?.feasible, true)
      assert.deepEqual(option(2, 'work'), { actionId: 'work', feasible: false, reason: 'cooldown' })
    } else {
      assert.deepEqual(option(1, 'wait'), { actionId: 'wait', feasible: false, reason: 'cooldown' })
      assert.equal(option(2, 'work')?.feasible, true)
    }
    assert.deepEqual(option(3, 'work'), { actionId: 'work', feasible: false, reason: 'cost' })
  }
})

it('retains a feasible incumbent within the switch margin and abandons an infeasible one', () => {
  const factors = { progress: 0.5, personality: 0, social: 0, learned: 0, information: 0,
    cost: 0, uncertainty: 0, repeatedFailure: 0, noise: 0 }
  const a = { feasible: true as const, actionId: 'a', utility: 0.5, factors }
  const b = { ...a, actionId: 'b', utility: 0.52 }
  assert.equal(selectAction([a, b], 'a'), 'a')
  assert.equal(selectAction([a, { ...b, utility: 0.54 }], 'a'), 'b')
  assert.equal(selectAction([{ feasible: false, actionId: 'a', reason: 'cost' }, b], 'a'), 'b')
})

it('commits a contested pickup once and backs off failed contenders before retrying', () => {
  const collect = defineAction('collect', { energyCost: 0.2 }).definition
  const base = withActions([collect, defineAction('replan').definition, defineAction('wait').definition])
  const pickup = { id: 'supply', kind: 'resource', position: { x: 8, y: 5 }, width: 5, height: 61,
    active: true, actionIds: ['collect'] }
  const config = parseConfiguration({ ...base, scenario: { ...base.scenario, objects: [...base.scenario.objects, pickup] } })
  const failures: string[] = []
  const sim = createSimulation(config, 'run:pickup', (record, evidence) => {
    if (record.tick === 7 && record.agentId !== 'agent:ada') {
      assert.equal(evidence.lastFailure?.tick, 1)
      failures.push(evidence.lastFailure!.reason)
      assert.equal(record.selected, 'replan')
    }
    if (record.tick === 13 && record.agentId !== 'agent:ada') {
      assert.deepEqual(record.alternatives.find(a => a.actionId === 'collect'),
        { actionId: 'collect', feasible: false, reason: 'cooldown' })
    }
    return record.selected
  })
  for (let tick = 1; tick <= 13; tick++) sim.step()
  const snapshot = sim.snapshot()
  assert.deepEqual(snapshot.agents.map(a => a.energy), [0.8, 1, 1, 1, 1, 1])
  assert.equal(snapshot.objects.find(o => o.id === 'object:supply')?.active, false)
  assert.deepEqual(failures, Array(5).fill('staleTarget'))
})
