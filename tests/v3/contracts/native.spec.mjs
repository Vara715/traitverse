import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RandomStream } from '../../../packages/core/src/random/stream.ts'
import { DISABLED_EXPERIMENTS, STREAM_NAMES, TICK_PHASES, streamKey } from '../../../packages/schema/src/v3/keys.ts'
import { buildExperimentPlan } from '../../../packages/analytics/src/plan.ts'
import course from '../../../content/scenarios/obstacle-course.json' with { type: 'json' }

test('stable stream keys and uint32 golden vectors including legacy decision jitter', () => {
  assert.deepEqual(STREAM_NAMES, ['decision', 'perception', 'choice', 'execution', 'learning', 'evolution', 'social', 'world'])
  assert.deepEqual(STREAM_NAMES.map(name => RandomStream.named(course.seed, streamKey(name, 'agent:ada')).serialize()),
    [906489020, 3217293020, 4135578716, 4015785063, 1644962261, 2666692244, 1327824760, 2647371557])
  assert.throws(() => streamKey('unknown', 'agent:ada'))
  assert.equal(streamKey('decision', 'agent:ada'), 'agent:ada')
})

test('stream round trips survive different actor iteration and extra draws in other streams', () => {
  for (const seed of [0, 0xffffffff]) {
    const names = course.characters.flatMap(c => STREAM_NAMES.map(name => streamKey(name, 'agent:' + c.id)))
    const live = new Map(names.map(name => [name, RandomStream.named(seed, name)]))
    for (const stream of live.values()) stream.next()
    const saved = JSON.parse(JSON.stringify(Array.from(live, ([name, stream]) => [name, stream.serialize()])))
    const restored = new Map(saved.reverse().map(([name, word]) => [name, new RandomStream(word)]))
    const noisy = streamKey('world', 'agent:ada')
    for (let i = 0; i < 100; i++) restored.get(noisy).next()
    for (const [name, stream] of live) {
      if (name !== noisy) assert.equal(restored.get(name).next(), stream.next())
    }
  }
})

test('phase order and opt-in defaults are fixed independently of property enumeration', () => {
  assert.deepEqual(TICK_PHASES, ['commands', 'resources', 'social', 'decay', 'perception', 'decision', 'actions',
    'movement', 'outcomes', 'decisionEvents', 'objectives', 'termination', 'checkpoint', 'publish'])
  assert.ok(Object.isFrozen(TICK_PHASES))
  assert.ok(Object.isFrozen(DISABLED_EXPERIMENTS))
  assert.ok(Object.values(DISABLED_EXPERIMENTS).every(flag => flag === false))
})

test('job identity survives rotation and distinguishes tournament rounds', () => {
  const plan = config => buildExperimentPlan({ config, seeds: [0], rotations: [0, 1] })
  const legacy = plan(course)
  assert.equal(legacy.runs[0].runId, 'run:exp-0000-s0-r0')
  const jobs = [1, 2].flatMap(round => plan({ ...course, runtime: { version: 1, v3: {
    version: 1, experiments: { tournament: true }, tournament: { id: 'cup', round, carryTraits: false, carryLearning: false },
  } } }).runs)
  assert.equal(new Set(jobs.map(job => job.runId)).size, 4)
  for (const job of jobs) {
    assert.deepEqual(job.startAssignments.map(a => a.agentId).sort(), course.characters.map(c => 'agent:' + c.id).sort())
  }
})
