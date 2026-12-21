import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createSimulation } from '../../../packages/core/src/index'
import type { CoreEvent, CoreSimulation } from '../../../packages/core/src/index'
import { parseConfiguration } from '../../../packages/schema/src/index'
import type { Configuration, RunId, Snapshot } from '../../../packages/schema/src/index'

const fixture = new URL('../../../content/scenarios/obstacle-course.json', import.meta.url)
export const course = parseConfiguration(readFileSync(fixture, 'utf8'))

export function finishRun(sim: CoreSimulation, limit: number, events: CoreEvent[] = []) {
  for (let remaining = limit; remaining > 0; remaining--) {
    sim.step()
    const batch = sim.events()
    events.push(...batch)
    if (batch.some(event => event.type === 'ended')) return { snapshot: sim.snapshot(), events }
  }
  throw new Error(`No terminal event within ${limit} additional ticks`)
}

export function referenceRun(id: RunId, config: Configuration = course) {
  assert.ok(config.scenario.tickLimit !== null)
  return finishRun(createSimulation(config, id), config.scenario.tickLimit)
}

export function verifyCourseFinish(events: readonly CoreEvent[], snapshot: Snapshot) {
  const end = events.at(-1)
  assert.ok(end?.type === 'ended')
  assert.equal(end.reason, 'completed')
  assert.equal(end.tick, snapshot.tick)
  assert.equal(snapshot.status, 'ended')
  assert.equal(events.filter(event => event.type === 'ended').length, 1)
  const crossings = events.filter(event => event.type === 'goalCrossed')
  assert.equal(crossings.length, 6)
  assert.deepEqual(snapshot.agents.map(a => a.id).sort(), course.characters.map(c => 'agent:' + c.id).sort())
  for (const actor of snapshot.agents) {
    const crossing = crossings.find(event => event.agentId === actor.id)
    assert.ok(crossing?.objectiveId === 'finish', actor.id)
    assert.deepEqual(actor.result, { status: 'finished', finishTick: crossing.tick })
  }
  for (const event of events) {
    assert.notEqual(event.type, 'commandRejected')
    if (event.type === 'decision' && event.decision.selected !== null) {
      assert.ok(event.decision.alternatives.some(a => a.feasible && a.actionId === event.decision.selected))
    }
  }
  return crossings
}

// Key order may change at the schema/structured-clone boundary. Array order and
// numeric precision are part of the comparison. Check run IDs before omitting
// the per-launch ID from the digest so it is comparable between browser runs.
export function historyHash(events: readonly CoreEvent[], runId: RunId) {
  const hash = createHash('sha256')
  let lastTick = 0
  for (const [i, { runId: owner, ...event }] of events.entries()) {
    assert.equal(owner, runId)
    assert.equal(event.sequence, i + 1)
    assert.ok(event.tick >= lastTick)
    lastTick = event.tick
    hash.update(JSON.stringify(event, (_key, value: unknown) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return value
      const record = value as Record<string, unknown>
      return Object.fromEntries(Object.keys(record).sort().map(key => [key, record[key]]))
    }) + '\n')
  }
  return hash.digest('hex')
}
