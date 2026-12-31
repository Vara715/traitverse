import assert from 'node:assert/strict'
import { it } from 'vitest'
import { course, historyHash, referenceRun } from '../../integration/first-course/history'
import { createWorkerRuntime } from '../../../apps/web/src/worker/runtime'
import { createSimulation, explainDecision } from '../../../packages/core/src/index'
import { defineAction } from '../../../packages/core/src/actions/registry'
import { checkReplayCompatibility, recordReplay, verifyReplayCheckpoints } from '../../../packages/core/src/replay/index'
import { parseConfiguration, parseReplay, parseSimulationSave, parseWorkerResponse } from '../../../packages/schema/src/index'
import type { WorkerResponse } from '../../../packages/schema/src/index'

const runId = 'run:phaseb'
const world = {
  mode: 'custom', eligibleObjectIds: ['gate'], severity: 1, durationTicks: 10, cooldownTicks: 2,
  probabilities: { temporaryRoute: 1, resourceChange: 0, obstacleVariation: 0,
    discovery: 0, interactionOpportunity: 0, minorSetback: 0 },
}
const experiments = { uncertainty: true, traits: true, transientStates: true, learning: true, explanations: true }
const options = {
  version: 1, experiments, explanations: { history: 64 },
  traits: [{ traitId: 'focus', weight: 0 }],
  uncertainty: { perceptionNoise: 0.3, choiceNoise: 0.3, executionFailure: 0.5, environmentVariability: 1, world },
  transientStates: { recoveryTicks: 12, maxChange: 0.15 },
  learning: { rate: 0.35, retention: 0.98, pacing: 'standard' },
}
const wait = defineAction('wait', { energyCost: 0.05 }).definition
const fixture = {
  ...course, seed: 1, actions: [wait],
  characters: course.characters.slice(0, 2).map(c => ({ ...c, traits: [{ traitId: 'focus', intensity: 1 }] })),
  traits: [{ id: 'focus', name: 'Focus', color: '#110088', description: '', modifiers: [
    { dimension: 'selfControl', value: 1 }, { dimension: 'emotionalStability', value: -1 },
  ] }],
  scenario: { ...course.scenario, width: 120, height: 60, tickLimit: 300,
    starts: course.scenario.starts.slice(0, 2),
    objects: [
      { id: 'gate', kind: 'gate', active: true, position: { x: 25, y: 8 }, width: 4, height: 18, actionIds: [] },
      { id: 'exit', kind: 'goal', active: true, position: { x: 112, y: 0 }, width: 3, height: 60, actionIds: [] },
    ],
    objectives: [{ id: 'finish', name: 'Finish', completeWhen: { op: 'atObject', objectId: 'exit' } }],
  },
}
function configure(v3: unknown = options, actions = fixture.actions) {
  return parseConfiguration({ ...fixture, actions, runtime: { version: 1, v3 } })
}
const edit = { type: 'addObject', object: { id: 'marker', kind: 'checkpoint', active: true,
  position: { x: 72, y: 45 }, width: 1, height: 1, actionIds: [] } } as const

it('matches worker frames, accepted edits, a restored prefix and termination in all 16 combinations', () => {
  for (let mask = 0; mask < 16; mask++) {
    const flags = { uncertainty: !!(mask & 1), traits: !!(mask & 2),
      transientStates: !!(mask & 4), learning: !!(mask & 8), explanations: true }
    const config = configure({ ...options, experiments: flags })
    const direct = createSimulation(config, runId)
    const messages: WorkerResponse[] = []
    const worker = createWorkerRuntime({ emit: m => messages.push(parseWorkerResponse(structuredClone(m))) })
    let requestId = 0
    const send = (request: object) => {
      messages.length = 0
      worker.handleMessage({ protocolVersion: 1, runId, requestId: ++requestId, ...request })
      assert.deepEqual(messages.filter(m => m.type === 'error'), [])
    }
    try {
      send({ type: 'start', config })
      for (let tick = 1; tick <= 15; tick++) {
        if (tick === 4 || tick === 15) {
          const command = tick === 4 ? edit : { type: 'stop' as const }
          send({ type: 'dispatch', command })
          direct.dispatch({ runId, tick, sequence: tick === 4 ? 1 : 2, command })
        }
        if (tick === 6) send({ type: 'restore', replay: direct.serializeReplay() })
        direct.step()
        send({ type: 'step' })
        const frame = messages.find(m => m.type === 'frame')
        assert.ok(frame?.type === 'frame')
        assert.deepEqual(frame.events, direct.events())
        assert.deepEqual(frame.snapshot, direct.snapshot())
      }
      send({ type: 'serialize' })
      const reply = messages.find(m => m.type === 'replay')
      assert.ok(reply?.type === 'replay')
      assert.deepEqual(reply.replay, direct.serializeReplay())
      const view = direct.snapshot().v3!.agents[0]!
      assert.equal(!!view.learning, flags.learning)
      assert.equal(!!view.transientStates, flags.transientStates)
      assert.equal(!!view.traits, flags.traits)
      if (!flags.uncertainty) {
        assert.ok(direct.snapshot().v3!.history.every(e => e.change.type !== 'uncertaintySampled'))
      }
    } finally {
      worker.dispose()
    }
  }
}, 30_000)

it('rebuilds an active gate, pending work, named streams and subsequent feedback across multiple expiries', () => {
  const live = createSimulation(configure(), runId)
  for (let tick = 1; tick <= 5; tick++) live.step()
  live.events()
  assert.equal(live.snapshot().objects.find(o => o.id === 'object:gate')!.active, false)
  assert.equal(live.snapshot().v3!.uncertainty!.active!.expiresAt, 11)
  const replay = live.serializeReplay()
  assert.equal(replay.engineVersion, '1.1.0')
  assert.equal(verifyReplayCheckpoints(replay).ok, true)
  const old = { ...replay, engineVersion: '1.0.0' }
  assert.equal(checkReplayCompatibility(old).status, 'snapshot-only')
  assert.throws(() => parseReplay(old))
  const pending = { runId, tick: 6, sequence: 1, command: edit } as const
  live.dispatch(pending)
  const saved = parseSimulationSave(JSON.stringify(live.serialize()))
  const resumed = createSimulation(course)
  resumed.restore(saved)
  const replayed = createSimulation(course)
  replayed.restore(replay)
  replayed.dispatch(pending)
  const corrupt = structuredClone(saved)
  corrupt.streams![0]!.words.world = (corrupt.streams![0]!.words.world ^ 1) >>> 0
  assert.throws(() => resumed.restore(corrupt), /stream/i)
  assert.deepEqual(resumed.serialize(), saved)
  for (let tick = 6; tick <= 51; tick++) {
    live.step()
    const events = live.events()
    for (const other of [resumed, replayed]) {
      other.step()
      assert.deepEqual(other.events(), events)
      assert.deepEqual(other.snapshot(), live.snapshot())
    }
    if (tick === 11) assert.equal(live.snapshot().objects.find(o => o.id === 'object:gate')!.active, true)
  }
  assert.deepEqual(resumed.serialize(), live.serialize())
  assert.deepEqual(replayed.serialize(), live.serialize())
  assert.deepEqual(resumed.telemetry(), live.telemetry())
  resumed.reset('run:again')
  assert.deepEqual(resumed.snapshot(), createSimulation(configure(), 'run:again').snapshot())
}, 15_000)

it.each([0, 20261220])('continues moving agents after history eviction for seed %i', seed => {
  const config = parseConfiguration({ ...course, seed, runtime: { version: 1, v3: {
    ...options, traits: [{ traitId: 'ego', weight: -0.25 }], explanations: { history: 3 },
    uncertainty: { perceptionNoise: 0.1, choiceNoise: 0.15, executionFailure: 0.05,
      environmentVariability: 0.25, world: { mode: 'low' } },
  } } })
  const direct = createSimulation(config, runId)
  const recorded = recordReplay(config, { runId, throughTick: 55, checkpointInterval: 18 })
  assert.equal(recorded.engineVersion, '1.1.0')
  assert.equal(recorded.checkpoints.length, 5)
  for (let i = 0; i < 55; i++) direct.step()
  direct.events()
  const saved = parseSimulationSave(JSON.stringify(direct.serialize()))
  const view = direct.snapshot().v3!
  assert.ok(view.history[0]!.sequence > 1)
  assert.ok(view.agents.some(a => a.learning!.some(row => row.samples > 1)))
  const resumed = createSimulation(course)
  resumed.restore(saved)
  const replayed = createSimulation(course)
  replayed.restore(parseReplay(JSON.stringify(recorded)))
  for (let tick = 56; tick <= 121; tick++) {
    direct.step()
    const events = direct.events()
    for (const sim of [resumed, replayed]) {
      sim.step()
      assert.deepEqual(sim.events(), events)
      if (tick % 6 === 1) assert.deepEqual(sim.snapshot(), direct.snapshot())
    }
  }
  for (const sim of [resumed, replayed]) {
    assert.deepEqual(sim.serialize(), direct.serialize())
    assert.deepEqual(sim.telemetry(), direct.telemetry())
  }
}, 20_000)

it('records a failed draft without spending energy, recovers and revises the estimate after observed success', () => {
  const sim = createSimulation(configure(), runId)
  sim.step()
  const first = sim.snapshot()
  const actor = first.v3!.agents[0]!
  assert.equal(first.agents[0]!.energy, 1)
  assert.ok(first.v3!.history.some(e => e.agentId === actor.agentId && e.change.type === 'executionFailed'))
  assert.ok(actor.transientStates!.frustration > 0)
  assert.ok(actor.learning![0]!.value < 0)
  for (let tick = 2; tick <= 6; tick++) sim.step()
  assert.ok(sim.snapshot().v3!.agents[0]!.transientStates!.frustration < actor.transientStates!.frustration)
  sim.step()
  const next = sim.snapshot()
  assert.equal(next.agents[0]!.energy, 0.95)
  assert.ok(next.v3!.agents[0]!.learning![0]!.value > 0)
  const decision = next.agents[0]!.lastDecision!
  const explanation = explainDecision(decision)
  assert.ok(explanation.selected!.influences!.learned < 0)
  assert.notEqual(explanation.selected!.influences!.state, 0)
  const recorded = next.v3!.history.find(e => e.agentId === actor.agentId && e.tick === 7 && e.change.type === 'decisionExplained')
  assert.deepEqual(recorded!.change, { type: 'decisionExplained', explanation })
})

it('changes the winner through weighted traits while keeping hidden and predicate-blocked actions excluded', () => {
  const actions = [wait, defineAction('rest', { durationTicks: 1 }).definition,
    defineAction('wait', { id: 'hidden', precondition: { op: 'objectActive', objectId: 'exit', value: true } }).definition,
    defineAction('wait', { id: 'blocked', precondition: { op: 'compareStat', stat: 'energy', cmp: 'lt', value: 0 } }).definition]
  function choice(weight: number) {
    const sim = createSimulation(configure({ ...options, experiments: { traits: true },
      traits: [{ traitId: 'focus', weight }] }, actions), runId)
    sim.step()
    const record = sim.snapshot().agents[0]!.lastDecision!
    for (const id of ['hidden', 'blocked']) assert.equal(record.alternatives.find(a => a.actionId === id)?.feasible, false)
    return record.selected
  }
  assert.equal(choice(0), 'rest')
  assert.equal(choice(-1), 'wait')
  assert.equal(fixture.characters[0]!.traits[0]!.intensity, 1)
})

it('keeps disabled settings inert with the other three features running', () => {
  for (const name of ['uncertainty', 'traits', 'transientStates', 'learning'] as const) {
    const flags = { ...experiments, [name]: false }
    const full = { ...options, experiments: flags }
    const { [name]: _unused, ...without } = full
    const a = createSimulation(configure(full), runId)
    const b = createSimulation(configure(without), runId)
    for (let i = 0; i < 20; i++) {
      a.step()
      b.step()
      assert.deepEqual(a.events(), b.events())
      assert.deepEqual(a.snapshot(), b.snapshot())
    }
    assert.deepEqual(a.serialize().streams, b.serialize().streams)
  }
})

it('uses configured learning rate and retention only on later evidence', () => {
  function estimate(rate: number, retention: number) {
    const sim = createSimulation(configure({ ...options, experiments: { learning: true },
      learning: { rate, retention, pacing: 'disabled' } }), runId)
    sim.step()
    const first = sim.snapshot().v3!.agents[0]!.learning![0]!.value
    for (let i = 2; i <= 7; i++) sim.step()
    return [first, sim.snapshot().v3!.agents[0]!.learning![0]!.value] as const
  }
  const kept = estimate(0.3, 1)
  const forgotten = estimate(0.3, 0)
  assert.ok(estimate(0.1, 1)[0] < kept[0])
  assert.equal(kept[0], forgotten[0])
  assert.ok(kept[1] > forgotten[1])
})

it('does not draw for an unaffordable interaction or let uncertainty bypass a live reservation', () => {
  const collect = defineAction('collect', { targetId: 'pickup', energyCost: 0.8 }).definition
  const config = configure({ ...options, uncertainty: {
    ...options.uncertainty, environmentVariability: 0, executionFailure: 0.000001,
  } })
  const pickup = { id: 'pickup', kind: 'resource', position: { x: 10, y: 10 },
    width: 3, height: 12, active: true, actionIds: ['collect'] }
  const input = { ...config, actions: [collect], scenario: { ...config.scenario, objects: [...config.scenario.objects, pickup] } }
  const sim = createSimulation(parseConfiguration(input), runId)
  sim.step()
  const snapshot = sim.snapshot()
  assert.ok(snapshot.agents.every(a => a.lastDecision?.selected === 'collect'))
  assert.equal(snapshot.agents.filter(a => a.energy < 1).length, 1)
  const draws = snapshot.v3!.history.filter(e => e.change.type === 'uncertaintySampled' && e.change.stream === 'execution')
  assert.equal(draws.length, 1)
  assert.equal(draws[0]!.agentId, 'agent:ada')
  const costly = createSimulation(parseConfiguration({ ...input, actions: [wait, { ...collect,
    energyCost: 1, precondition: { op: 'compareStat', stat: 'energy', cmp: 'lt', value: 1 },
  }] }), runId)
  for (let i = 0; i < 7; i++) costly.step()
  const last = costly.snapshot().agents[0]!.lastDecision!
  const samples = costly.snapshot().v3!.history.filter(e => e.agentId === 'agent:ada' && e.tick === 7 &&
    e.change.type === 'uncertaintySampled' && e.change.stream === 'choice')
  assert.equal(samples.length, 1)
  assert.deepEqual(last.alternatives.find(a => a.actionId === 'collect'),
    { actionId: 'collect', feasible: false, reason: 'cost' })
})

it('keeps all disabled parameters inert over the complete Quick Start run', () => {
  const config = parseConfiguration({ ...course, runtime: { version: 1, v3: {
    ...options, experiments: {}, traits: [{ traitId: 'ego', weight: -1 }],
    uncertainty: { ...options.uncertainty, world: { mode: 'high' } },
  } } })
  const legacy = referenceRun(runId)
  const off = referenceRun(runId, config)
  assert.deepEqual(off, legacy)
  assert.equal(historyHash(off.events, runId), 'd61b1815b472aef60f8d1eade079b44106400e699ceee7f023a90e2c71e92e2b')
}, 30_000)
