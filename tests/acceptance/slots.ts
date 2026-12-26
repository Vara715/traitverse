import assert from 'node:assert/strict'
import { aggregateExperiment } from '../../packages/analytics/src/aggregate'
import { buildExperimentPlan } from '../../packages/analytics/src/plan'
import { createRunRecord } from '../../packages/analytics/src/record'
import { crossed, move } from '../../packages/core/src/physics/movement'
import { RandomStream } from '../../packages/core/src/random/stream'
import type { AgentId, Configuration, Event, RunId, WorldObject } from '../../packages/schema/src/index'

// Straight parallel lanes isolate slot accounting from planning and contention.
// Deliberately advantage a single physical start in the second control.
export function slotControls(course: Configuration) {
  const characters = course.characters.slice(0, 5)
  const { width, height } = course.scenario
  for (const headStart of [0, 4]) {
    const starts = characters.map(({ id }, i) => ({
      templateId: id, position: { x: i === 0 ? 10 + headStart : 10, y: 10 + i * 10 },
    }))
    const config = { ...course, characters, scenario: { ...course.scenario, starts } }
    const plan = buildExperimentPlan({ config, seeds: '1-20' })
    const records = plan.runs.map(job => {
      const goal: WorldObject = { id: 'goal', kind: 'goal', position: { x: 40 + new RandomStream(job.seed).next() * 40, y: 0 },
        width: 2, height, active: true, actionIds: [] }
      const runId: RunId = `run:lanes-${job.index}`
      function race(reverse: boolean) {
        const bodies = job.startAssignments.map(a => ({ id: `agent:${a.templateId}` as AgentId, radius: 1.8,
          position: { ...a.position }, velocity: { x: 0, y: 0 }, finished: false }))
        if (reverse) bodies.reverse()
        const events: Event[] = []
        for (let tick = 1; tick <= 120; tick++) {
          const arrivals = []
          for (const body of bodies) {
            if (body.finished) continue
            const target = { x: goal.position.x, y: body.position.y }
            const path = move(body, target, width, height, [], bodies)
            if (crossed(path, body.radius, goal)) {
              body.finished = true
              arrivals.push(body.id)
            }
          }
          for (const agentId of arrivals.sort()) events.push({ type: 'goalCrossed', objectiveId: 'finish',
            runId, agentId: agentId as AgentId, tick, sequence: events.length + 1 })
          if (events.length === bodies.length) {
            events.push({ type: 'ended', reason: 'completed', runId, tick, sequence: events.length + 1 })
            return events
          }
        }
        throw new Error('Straight lane did not finish within 120 ticks')
      }
      const events = race(false)
      assert.deepEqual(race(true), events)
      const record = createRunRecord({ ...job, runId, events, createdAtMs: 0, config: { ...job.config,
        scenario: { ...job.config.scenario, objects: [goal], objectives: [
          { id: 'finish', name: 'Finish', completeWhen: { op: 'atObject', objectId: goal.id } },
        ] }, actions: [] } })
      assert.equal(record.topTie, !headStart)
      for (const agent of record.agents) {
        assert.equal(agent.rank, !headStart || agent.startIndex === 0 ? 1 : 2)
      }
      return record
    })
    const result = aggregateExperiment(records)
    assert.equal(result.counts.completed, 100)
    assert.deepEqual(result.startSlots.map(s => s.wins), headStart ? [100, 0, 0, 0, 0] : [100, 100, 100, 100, 100])
    assert.deepEqual(result.agents.map(a => a.wins), Array(5).fill(headStart ? 20 : 100))
    const reversed = aggregateExperiment([...records].reverse()).startSlots
    assert.equal(reversed.length, result.startSlots.length)
    for (const [i, slot] of result.startSlots.entries()) {
      const other = reversed[i]!
      // The order of the floating-point variance sum can move the last bit.
      // Counts, ranks, rates, tick means and the event streams remain exact.
      for (const key of ['sd', 'stderr', 'lower', 'upper'] as const) {
        const a = slot.finishTick[key], b = other.finishTick[key]
        assert.ok(a !== null && b !== null && Math.abs(a - b) <= 1e-12)
      }
      assert.deepEqual(other, { ...slot, finishTick: { ...slot.finishTick, sd: other.finishTick.sd,
        stderr: other.finishTick.stderr, lower: other.finishTick.lower, upper: other.finishTick.upper } })
    }
    console.info('Straight lanes', { headStart, slotWins: result.startSlots.map(s => s.wins),
      identityWins: result.agents.map(a => a.wins) })
  }
}
