import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { availableParallelism, arch, cpus, platform, totalmem } from 'node:os'
import { expect, it } from 'vitest'
import { LIMITS, parseConfiguration } from '../../packages/schema/src/index'
import type { Configuration } from '../../packages/schema/src/index'
import { EVENT_CAPACITY, Run } from '../../packages/core/src/simulation/run'
import type { CoreEvent } from '../../packages/core/src/simulation/run'
import { defaultSearchLimits } from '../../packages/core/src/planning/search'
import { committedReplay } from '../../packages/core/src/simulation/replay'
import { ReplayStepper, verifyReplay } from '../../packages/core/src/replay/seek'
import { buildExperimentPlan } from '../../packages/analytics/src/plan'
import { generateSeededCourse } from '../../packages/content/src/generation/index'
import { runExperimentBatch } from '../../apps/web/src/batch-worker/pool'
import {
  encodeScenarioFragment, exportConfiguration, exportReplay, exportTemplate, importConfiguration,
  importReplay, importTemplate, MAX_CONFIGURATION_IMPORT_BYTES, parseScenarioFragment,
} from '../../apps/web/src/sharing/index'
import { course, historyHash } from '../integration/first-course/history'
import { slotControls } from './slots'

it('distinguishes tied lanes from physical head starts in 100 paired races per condition', () => slotControls(course))

function finite(value: unknown) {
  if (typeof value === 'number') assert.ok(Number.isFinite(value), 'Non-finite simulation value')
  else if (value && typeof value === 'object') for (const child of Object.values(value)) finite(child)
}

// Check raw values before JSON cloning can turn NaN and infinities into null.
function validate(run: Run) {
  const { width, height } = run.config.scenario
  const epsilon = 1e-8
  assert.ok(run.outbox.length <= EVENT_CAPACITY)
  finite(run.outbox)
  for (const [index, a] of run.actors.entries()) {
    const { x, y } = a.position
    finite([a.position, a.radius, a.velocity, a.stats, a.dimensions, a.lastPlanning])
    assert.ok(a.radius > 0 && a.stats.energy >= 0 && a.stats.energy <= 1)
    assert.ok(Math.min(x, width - x, y, height - y) >= a.radius - epsilon, a.id)
    for (const b of run.actors.slice(0, index)) {
      assert.ok(Math.hypot(x - b.position.x, y - b.position.y) >= a.radius + b.radius - epsilon,
        `${a.id} overlaps ${b.id} at ${run.tick}`)
    }
    for (const o of run.objects.values()) {
      if (!o.active || (o.kind !== 'wall' && o.kind !== 'gate')) continue
      const dx = Math.max(0, o.position.x - x, x - o.position.x - o.width)
      const dy = Math.max(0, o.position.y - y, y - o.position.y - o.height)
      assert.ok(Math.hypot(dx, dy) >= a.radius - epsilon, `${a.id} inside ${o.id} at ${run.tick}`)
    }
    if (a.lastPlanning) {
      assert.ok(a.lastPlanning.nodes <= defaultSearchLimits.maxNodes)
      assert.ok(a.lastPlanning.steps.length <= defaultSearchLimits.maxDepth)
    }
    const d = a.lastDecision
    if (d) {
      assert.ok(d.observations.length <= LIMITS.observations)
      assert.ok(d.alternatives.length <= LIMITS.actions)
      assert.ok(d.selected === null || d.alternatives.some(row => row.feasible && row.actionId === d.selected))
    }
  }
}

function trace(config: Configuration) {
  const run = new Run(config, 'run:invariants')
  const events: CoreEvent[] = []
  let searched = false
  validate(run)
  while (!run.ended && run.tick < 1800) {
    run.step()
    validate(run)
    searched ||= run.actors.some(a => (a.lastPlanning?.nodes ?? 0) > 0)
    events.push(...run.drain())
  }
  assert.ok(run.ended)
  assert.equal(events.at(-1)?.type, 'ended')
  assert.equal(events.filter(e => e.type === 'ended').length, 1)
  assert.ok(events.some(e => e.type === 'decision'))
  assert.ok(!events.some(e => e.type === 'commandRejected'))
  const crossings = events.filter(e => e.type === 'goalCrossed')
  for (const actor of run.actors) {
    const finishes = crossings.filter(e => e.agentId === actor.id)
    if (actor.result.status === 'finished') {
      assert.equal(finishes.length, 1)
      assert.equal(finishes[0]!.tick, actor.result.finishTick)
    } else {
      assert.equal(actor.result.status, 'dnf')
      assert.equal(finishes.length, 0)
    }
  }
  return { digest: historyHash(events, run.id), snapshot: run.snapshot(), searched }
}

for (const [scenario, seed] of [['obstacle-course', 0], ['coop-gate', 12345], ['clue-puzzle', 0xffffffff]] as const) {
  it(`${scenario} seed ${seed} preserves geometry, budgets and the ordered history under roster permutation`, () => {
    const fixture = parseConfiguration(readFileSync(new URL(`../../content/scenarios/${scenario}.json`, import.meta.url), 'utf8'))
    const config = { ...fixture, seed }
    const result = trace(config)
    if (scenario === 'clue-puzzle') expect(result.searched).toBe(true)
    expect(trace(config)).toEqual(result)
    expect(trace({ ...config, characters: [...config.characters].reverse() })).toEqual(result)
    expect(trace({ ...config, scenario: { ...config.scenario, starts: [...config.scenario.starts].reverse() } })).toEqual(result)
    expect(trace({ ...config, characters: [...config.characters].reverse(),
      scenario: { ...config.scenario, starts: [...config.scenario.starts].reverse() } })).toEqual(result)
    console.info({ scenario, seed, tick: result.snapshot.tick, digest: result.digest })
  }, 120_000)
}

for (const [template, participantCount] of [['lanes', 2], ['gauntlet', 6], ['courtyard', 10]] as const) {
  it(`runs generated ${template} through a bounded tick limit and reproduces its event digest`, () => {
    const options = { template, participantCount, seed: 42, tickLimit: 120, maxAttempts: 8, fallbackOnExhaustion: false }
    const generated = generateSeededCourse(options)
    const repeat = generateSeededCourse(options)
    assert.ok(generated.ok && repeat.ok)
    expect(generated.usedFallback).toBe(false)
    expect(generated.attempts).toBeLessThanOrEqual(options.maxAttempts)
    expect(repeat.fingerprint).toBe(generated.fingerprint)
    const result = trace(parseConfiguration(generated.config))
    expect(result.snapshot.agents).toHaveLength(participantCount)
    expect(result.snapshot.tick).toBeLessThanOrEqual(options.tickLimit)
    expect(trace(parseConfiguration(repeat.config))).toEqual(result)
    console.info({ template, participantCount, seed: options.seed, tick: result.snapshot.tick, digest: result.digest })
  }, 60_000)
}

it('bounds undrained histories and reports DNF behind a sealed wall after 3,600 ticks', () => {
  const barrier = { id: 'seal', position: { x: 18, y: 2 }, kind: 'wall', width: 2, height: 68,
    active: true, actionIds: [] }
  const config = parseConfiguration({ ...course, scenario: { ...course.scenario, tickLimit: 3600,
    objects: [...course.scenario.objects, barrier] } })
  const run = new Run(config, 'run:sealed')
  let peakReplayBytes = 0, peakEpisodes = 0
  for (let tick = 1; tick <= 3600; tick++) {
    run.step()
    assert.equal(run.tick, tick)
    assert.ok(run.outbox.length <= EVENT_CAPACITY)
    if (tick % 120 !== 0) continue
    validate(run)
    const { messaging, dialogue } = run.social
    assert.ok(messaging.history.length <= messaging.config.maxMessageHistory)
    assert.ok(messaging.inTransit.length <= messaging.config.maxPendingMessages)
    assert.ok(dialogue.history.length <= dialogue.config.maxHistorySize && dialogue.outbox.length <= dialogue.config.maxBufferSize)
    assert.ok(run.social.eventOutbox.length <= run.social.maxLifecycleEvents)
    for (const { memory: m, learning: l, position, radius } of run.actors) {
      assert.ok(position.x + radius <= 18 + 1e-8)
      assert.ok(m.grid.states.length <= 1024 && m.objects.size <= m.config.maxObjectBeliefs)
      assert.ok(m.agents.size <= m.config.maxAgentBeliefs && m.hypotheses.size <= m.config.maxHypotheses)
      assert.ok(m.recentChanges.length <= m.config.maxRecentChanges)
      assert.ok(l.memory.entries.length <= l.memory.capacity && l.memory.events.length <= l.memory.config.maxEventBuffer)
      assert.ok(l.events.length <= l.maxEventBuffer && l.actionStats.contexts.size <= l.actionStats.config.maxActionContexts)
      peakEpisodes = Math.max(peakEpisodes, l.memory.entries.length)
      finite([m.grid.confidences, l.memory.entries, ...l.actionStats.contexts.values()])
    }
    const bytes = Buffer.byteLength(JSON.stringify(committedReplay(run)))
    expect(bytes).toBeLessThanOrEqual(LIMITS.replayBytes)
    peakReplayBytes = Math.max(peakReplayBytes, bytes)
  }
  console.info('Sealed course', { tick: run.tick, published: run.eventSequence, retained: run.outbox.length,
    sampleInterval: 120, peakReplayBytes, peakEpisodes })
  expect(run.eventSequence).toBeGreaterThan(EVENT_CAPACITY)
  expect(run.outbox).toHaveLength(EVENT_CAPACITY)
  expect(run.outbox.at(-1)).toMatchObject({ type: 'ended', reason: 'tickLimit', tick: 3600 })
  expect(run.actors.every(a => a.result.status === 'dnf')).toBe(true)
  run.drain()
  run.step()
  expect(run.drain()).toEqual([])
}, 120_000)

it('shares a configuration and replays edits forward, backward and through a tampered checkpoint', async () => {
  const config = await parseScenarioFragment(await encodeScenarioFragment(importConfiguration(exportConfiguration(course))))
  expect(config).toEqual(course)
  const run = new Run(config, 'run:edit')
  const events: CoreEvent[] = []
  const marker = { id: 'marker', kind: 'resource' as const, active: true, actionIds: [],
    position: { x: 20, y: 5 }, width: 1, height: 1 }
  for (let tick = 1; tick <= 24; tick++) {
    if (tick === 2) run.dispatch({ runId: run.id, sequence: 1, tick, command: { type: 'addObject', object: marker } })
    if (tick === 8) run.dispatch({ runId: run.id, sequence: 2, tick,
      command: { type: 'removeObject', objectId: 'object:marker' } })
    run.step()
    events.push(...run.drain())
  }
  const replay = importReplay(exportReplay(committedReplay(run)))
  expect(replay.commands.map(c => c.tick)).toEqual([2, 8])
  expect(verifyReplay(replay)).toMatchObject({ ok: true, checkpointsVerified: 1, throughTick: 24 })
  for (const commands of [[...replay.commands].reverse(),
    replay.commands.map(c => ({ ...c, runId: 'run:wrong' })),
    replay.commands.map(c => ({ ...c, sequence: 1 }))]) {
    expect(() => importReplay({ ...replay, commands })).toThrow()
  }
  const player = new ReplayStepper(replay)
  for (const invalid of [-1, 0.5, 25, NaN]) expect(() => player.seek(invalid)).toThrow()
  for (const tick of [24, 7, 1, 2, 8, 24]) {
    const frame = player.seek(tick)
    expect(frame.snapshot.objects.some(o => o.id === 'object:marker')).toBe(tick >= 2 && tick < 8)
    expect(historyHash(frame.events, run.id)).toBe(historyHash(events.filter(e => e.tick <= tick), run.id))
    if (tick === 24) expect(frame.snapshot).toEqual(run.snapshot())
  }
  const bad = { ...replay, checkpoints: replay.checkpoints.map(c => ({ ...c,
    snapshot: { ...c.snapshot, agents: c.snapshot.agents.map(a => ({ ...a, energy: a.energy === 1 ? 0 : 1 })) } })) }
  expect(verifyReplay(bad)).toMatchObject({ ok: false, checkpointsVerified: 0, issues: [{ tick: 24 }] })
  run.dispatch({ runId: run.id, tick: 25, sequence: 3, command: { type: 'removeObject', objectId: 'object:goal_finish' } })
  run.step()
  expect(run.drain()).toContainEqual(expect.objectContaining({ type: 'commandRejected', commandSequence: 3 }))
  expect(run.objects.has('goal_finish')).toBe(true)
  expect(committedReplay(run).commands).toEqual(replay.commands)
})

it('rejects broken, oversized, executable-looking and cross-kind imports', async () => {
  const valid = exportConfiguration(course)
  let reads = 0
  const accessor = Object.defineProperty({ ...course }, 'seed', { enumerable: true, get() { reads++; return 1 } })
  for (const input of [valid.slice(0, -1), valid + ' '.repeat(MAX_CONFIGURATION_IMPORT_BYTES + 1),
    accessor, new Uint8Array([0xc3, 0x28]), { ...JSON.parse(valid), shareVersion: 999 },
    { ...course, configVersion: 999 }, { ...course, seed: Infinity },
    { ...course, unexpectedField: true },
    { ...course, scenario: { ...course.scenario, unknownFlag: 1 } },
    { ...course, actions: [{ ...course.actions[0], handler: 'eval' }, ...course.actions.slice(1)] },
    { ...course, characters: [course.characters[0], course.characters[0]] }]) {
    expect(() => importConfiguration(input)).toThrow()
  }
  expect(reads).toBe(0)
  expect(() => importReplay(valid)).toThrow()
  const run = new Run(course, 'run:version-check')
  const replayJson = exportReplay(committedReplay(run))
  const replayPayload = JSON.parse(replayJson) as { data: Record<string, unknown> }
  expect(() => importReplay({ ...replayPayload, data: { ...replayPayload.data, engineVersion: '9.9.9' } })).toThrow()
  expect(() => importReplay({ ...replayPayload, data: { ...replayPayload.data, unexpectedField: true } })).toThrow()
  const templateJson = exportTemplate(course.characters[0]!)
  expect(importTemplate(templateJson)).toEqual(course.characters[0])
  expect(() => importTemplate(valid)).toThrow()
  expect(() => importTemplate({ ...course.characters[0]!, extra: true })).toThrow()
  for (const badFragment of ['', '#other=value', '#scenario=v99.abc', '#scenario=v1.', '#scenario=v1.%%%']) {
    await expect(parseScenarioFragment(badFragment)).rejects.toThrow()
  }
  expect(importConfiguration(valid)).toEqual(course)
})

it('executes 100 seeded jobs, counts outcomes by physical slot and releases the pool', async () => {
  const config = parseConfiguration({ ...course, characters: course.characters.slice(0, 5),
    scenario: { ...course.scenario, starts: course.scenario.starts.slice(0, 5) } })
  const plan = buildExperimentPlan({ config, seeds: '1-20' })
  const result = await runExperimentBatch(plan, { mode: 'direct', maxWorkers: 2 })
  expect(result.aggregate.counts).toMatchObject({ planned: 100, terminal: 100, failed: 0, cancelled: 0 })
  expect(result.aggregate.counts.completed).toBeGreaterThan(0)
  expect(result.orderedRecords.map(r => r.runId)).toEqual(plan.runs.map(job => job.runId))
  for (const character of config.characters) {
    const starts = result.orderedRecords.map(r => r.startAssignments.find(s => s.templateId === character.id)!.slot)
    for (let slot = 0; slot < 5; slot++) expect(starts.filter(s => s === slot)).toHaveLength(20)
  }
  expect(result.aggregate.startSlots).toHaveLength(5)
  // Cross-check actual positions and first-place ties independently of the
  // dashboard's aggregation. Incomplete records must never improve a slot.
  const wins = config.characters.map(() => 0)
  for (const record of result.orderedRecords) {
    const job = plan.runs[record.index!]!
    for (const assignment of record.startAssignments) {
      const slot = (config.characters.findIndex(c => c.id === assignment.templateId) + record.rotation) % 5
      const position = config.scenario.starts[slot]!.position
      assert.equal(assignment.slot, slot)
      assert.deepEqual(assignment.position, position)
      assert.deepEqual(job.config.scenario.starts.find(s => s.templateId === assignment.templateId)?.position, position)
    }
    if (!record.completed) continue
    const first = Math.min(...record.agents.map(a => a.finishTick ?? Infinity))
    assert.ok(Number.isFinite(first))
    for (const agent of record.agents) {
      const slot = record.startAssignments.find(s => s.agentId === agent.agentId)!.slot
      assert.equal(agent.startIndex, slot)
      if (agent.finishTick === first) wins[slot] = wins[slot]! + 1
    }
  }
  for (const slot of result.aggregate.startSlots) {
    expect(slot.runs).toBe(result.aggregate.counts.completed)
    expect(slot.wins).toBe(wins[slot.startIndex])
  }
  console.info('Physical start outcomes', result.aggregate.startSlots.map(s => ({ slot: s.startIndex, wins: s.wins, runs: s.runs })))
  expect(result.cleanup).toMatchObject({ workersCreated: 2, workersReleased: 2, activeWorkers: 0, disposed: true })
}, 300_000)

it('cancels both active and queued jobs after progress without counting them as finishes', async () => {
  const abort = new AbortController()
  const plan = buildExperimentPlan({ config: course, seeds: '1-100', rotationCount: 1 })
  const result = await runExperimentBatch(plan, { mode: 'direct', maxWorkers: 1, signal: abort.signal,
    sampleInterval: 10, onProgress: p => {
      if (p.activeJobs.some(job => job.tick >= 10)) abort.abort()
    } })
  expect(result.aggregate.counts).toMatchObject({ cancelled: 100, terminal: 0, completed: 0, failed: 0 })
  expect(result.aggregate.startSlots).toHaveLength(0)
  expect(result.orderedRecords[0]).toMatchObject({ started: true, cancelledAtTick: 10, partial: true })
  expect(result.orderedRecords.slice(1).every(r => !r.started)).toBe(true)
  expect(result.cleanup).toMatchObject({ queuedCancelled: 99, workersReleased: 1, activeWorkers: 0, disposed: true })
})

it('measures ten-agent core capacity including event delivery and snapshot copying', () => {
  const characters = Array.from({ length: 10 }, (_, i) => ({ ...course.characters[i % 6]!, id: 'runner' + i }))
  const starts = characters.map(({ id }, i) => ({ templateId: id, position: { x: 10, y: 7 + i * 6 } }))
  const config = parseConfiguration({ ...course, characters, scenario: { ...course.scenario, starts } })
  function measure(count: number) {
    const run = new Run(config, 'run:throughput')
    const start = performance.now()
    for (let i = 0; i < count; i++) {
      run.step()
      run.drain()
      assert.equal(run.snapshot().tick, i + 1)
    }
    return count * 1000 / (performance.now() - start)
  }
  measure(60)
  const rates = [measure(240), measure(240), measure(240)]
  console.info('Core ticks/s', { node: process.version, platform: platform(), arch: arch(), cpu: cpus()[0]?.model,
    parallelism: availableParallelism(), memoryGiB: totalmem() / 2 ** 30, seed: config.seed, rates })
  expect(Math.min(...rates)).toBeGreaterThanOrEqual(30)
}, 60_000)
