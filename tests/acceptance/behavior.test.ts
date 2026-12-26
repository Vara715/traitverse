import assert from 'node:assert/strict'
import { expect, it } from 'vitest'
import { course } from '../integration/first-course/history'
import { allianceTransition, limitedSight, plannerBudgets, plannerOracle, staleReport } from './behavior'
import { clueInTransit, socialTraffic } from './social'
import { createPersonalityConfig } from '../../packages/core/src/personality/config'
import {
  createAgentLearningState, recordLearningEpisode, restartAgentLearning, restoreAgentLearning,
  serializeAgentLearning, snapshotAgentLearning, stepLearningDecay,
} from '../../packages/core/src/learning/store'
import { collectResource, restAtStation } from '../../packages/core/src/actions/puzzle'
import { evaluateActionInteraction, evaluateZoneInteractions } from '../../packages/core/src/interactions'
import type { ActorState, InteractionRule, WorldObjectState } from '../../packages/core/src/interactions'

it('matches an exhaustive bounded optimum on 64 seeded graphs', plannerOracle)
it('restricts new agent beliefs to visible, in-range and unoccluded subjects', limitedSight)
it('integrates delayed clues only on successful delivery after restore', clueInTransit)
it('reproduces ordered social events and bounds rolling storage over 2048 ticks', socialTraffic)
it('enforces node, depth and successor-call budgets across 128 seeded trees', plannerBudgets)
it('prefers direct sight to a stale report after JSON restore and eventually forgets it', staleReport)
it('breaks commitments, revokes shared access and rejects duplicate acceptance after restore', allianceTransition)

it('preserves emerging traits across restore, bounds repeated learning and resets to the template', () => {
  const base = createPersonalityConfig({ template: course.characters[0]!, catalog: course.traits,
    budgetMode: { mode: 'unrestricted' } })
  const original = structuredClone(base.template)
  const state = createAgentLearningState(base, 'run:discover')
  function discover(target: typeof state, tick: number) {
    recordLearningEpisode(target, { tick, kind: 'discovery', outcome: 'success', actionId: 'explore',
      reward: 0.85, salience: 0.8, confidence: 1, tags: ['exploration', 'shortcut'],
      contextKey: 'explore|energy:high', evidenceRef: { decisionTick: tick, eventSequence: tick } })
  }
  for (const tick of [10, 35, 65]) discover(state, tick)
  expect(snapshotAgentLearning(state).emergence.activeTraitCount).toBe(0)
  const restored = restoreAgentLearning(JSON.parse(JSON.stringify(serializeAgentLearning(state))), base)
  for (const tick of [95, 125]) {
    discover(restored, tick)
    discover(state, tick)
  }
  const snapshot = snapshotAgentLearning(restored)
  expect(snapshot).toEqual(snapshotAgentLearning(state))
  expect(snapshot.effectiveTraits).toContainEqual(expect.objectContaining({ traitId: 'pathfinder', source: 'runtime' }))
  expect(snapshot.emergence.provenance[0]!.episodeIds.length).toBeGreaterThanOrEqual(5)
  expect(snapshot.practice.totalGain).toBeGreaterThan(0)
  expect(snapshot.actionStats.contexts[0]).toMatchObject({ count: 5, successCount: 5 })
  expect(snapshot.actionStats.contexts[0]!.estimatedValue).toBeGreaterThan(state.actionStats.config.priorValue)
  const transitions = stepLearningDecay(state, 700)
  expect(transitions).toContainEqual(expect.objectContaining({ traitId: 'pathfinder', transition: 'deactivated' }))
  expect(snapshotAgentLearning(state).emergence.activeTraitCount).toBe(0)
  for (let tick = 126; tick <= 2125; tick++) discover(restored, tick)
  const learned = snapshotAgentLearning(restored)
  expect(learned.episodicMemory.count).toBeLessThanOrEqual(restored.memory.capacity)
  expect(restored.memory.totalEvicted).toBeGreaterThan(0)
  expect(restored.events).toHaveLength(restored.maxEventBuffer)
  expect(learned.practice.totalGain).toBeLessThanOrEqual(learned.practice.maxTotalRunGain + 1e-9)
  expect(learned.emergence.totalActivations).toBeLessThanOrEqual(learned.emergence.maxTotalActivationsPerRun)
  const reset = snapshotAgentLearning(restartAgentLearning(restored, 'run:clean'))
  expect(reset).toMatchObject({ originalTemplate: original, episodicMemory: { count: 0 },
    actionStats: { contextCount: 0 }, practice: { totalGain: 0 }, emergence: { activeTraitCount: 0, provenance: [] } })
  expect(base.template).toEqual(original)
}, 30_000)

it('learns opposite values from the same action in two contexts and evicts old contexts under churn', () => {
  const base = createPersonalityConfig({ template: course.characters[0]!, catalog: course.traits,
    budgetMode: { mode: 'unrestricted' } })
  const state = createAgentLearningState(base, 'run:contexts', { config: { actionStats: { maxActionContexts: 8 } } })
  for (let tick = 1; tick <= 112; tick++) {
    const success = tick % 2 === 0
    const contextKey = tick > 16 ? 'route:' + tick : success ? 'clear' : 'blocked'
    const { actionUpdate } = recordLearningEpisode(state, { tick, kind: 'actionOutcome', actionId: 'walk',
      outcome: success ? 'success' : 'failure', reward: success ? 1 : -1, contextKey })
    assert.ok(actionUpdate)
    assert.ok(Math.abs(actionUpdate.delta) <= state.actionStats.config.maxStepDelta + 1e-9)
    assert.ok(state.actionStats.contexts.size <= 8)
    if (tick === 16) {
      const { contexts } = snapshotAgentLearning(state).actionStats
      expect(contexts.find(c => c.contextKey === 'clear')!.estimatedValue).toBeGreaterThan(0)
      expect(contexts.find(c => c.contextKey === 'blocked')!.estimatedValue).toBeLessThan(0)
    }
  }
  expect(snapshotAgentLearning(state).actionStats).toMatchObject({ contextCount: 8, evictedContexts: 90, totalUpdates: 112 })
})

const actor: ActorState = { agentId: 'agent:ada', position: { x: 5, y: 5 }, radius: 0.5,
  status: 'active', eliminatedAtTick: null, teamId: null, recoveryCount: 0,
  stats: { energy: 0, confidence: 0.5, morale: 0.5, focus: 0.5 } }
const supply: WorldObjectState = { id: 'object:supply', contentId: 'supply', kind: 'resource',
  position: { x: 4, y: 4 }, width: 2, height: 2, active: true, actionIds: ['take'] }
const bench: WorldObjectState = { ...supply, id: 'object:bench', contentId: 'bench', kind: 'rest', actionIds: ['rest'] }

it('consumes a finite supply once across agents while the rest station remains reusable', () => {
  const take = collectResource({ id: 'take', targetId: 'supply', energy: 0.4 }).definition
  const rest = restAtStation({ id: 'rest', targetId: 'bench', energy: 0.4 }).definition
  const applied = evaluateActionInteraction(take, actor, { tick: 1, actors: [actor], objects: [supply] },
    { targetObjectId: 'supply' })
  assert.equal(applied.status, 'applied')
  expect(applied.nextStats.energy).toBeCloseTo(0.4)
  expect(applied.objectUpdates).toContainEqual(expect.objectContaining({ contentId: 'supply', active: false }))
  const other: ActorState = { ...actor, agentId: 'agent:sol' }
  expect(evaluateActionInteraction(take, other, { tick: 2, actors: [other],
    objects: [{ ...supply, active: applied.objectUpdates[0]!.active }] }, { targetObjectId: 'supply' }).status).toBe('rejected')
  let current = { ...actor, stats: applied.nextStats }
  for (const [i, energy] of [0.8, 1].entries()) {
    const outcome = evaluateActionInteraction(rest, current, { tick: 10 + i * 10,
      actors: [current], objects: [bench] }, { targetObjectId: 'bench' })
    assert.equal(outcome.status, 'applied')
    expect(outcome.nextStats.energy).toBeCloseTo(energy)
    current = { ...current, stats: outcome.nextStats }
  }
})

it('allows recovery exactly at both window edges and enforces the lifetime cap', () => {
  const eliminate: InteractionRule = { id: 'empty', name: 'Exhaustion', kind: 'eliminate', priority: 10,
    when: { op: 'compareStat', stat: 'energy', cmp: 'eq', value: 0 }, effects: [], targetObjectId: null,
    reason: 'empty', maxRecoveries: 0, recoveryWindowTicks: null, recoveryCooldownTicks: 0 }
  const recover: InteractionRule = { id: 'revive', name: 'Recovery', kind: 'recover', priority: 5,
    when: { op: 'atObject', objectId: 'bench' }, targetObjectId: 'bench', reason: 'rest',
    effects: [{ op: 'changeStat', stat: 'energy', delta: 0.4 }], maxRecoveries: 1,
    recoveryWindowTicks: 30, recoveryCooldownTicks: 5 }
  const rules = [eliminate, recover]
  const first = evaluateZoneInteractions(rules, { tick: 10, actors: [actor], objects: [bench] })
  expect(first.skippedRules).toEqual([])
  expect(first.eliminations.map(e => e.agentId)).toEqual([actor.agentId])
  expect(first.recoveries).toHaveLength(0)
  const eliminated: ActorState = { ...actor, status: 'eliminated', eliminatedAtTick: 10 }
  const rest = restAtStation({ id: 'rest', targetId: 'bench', energy: 0.4 }).definition
  expect(evaluateActionInteraction(rest, eliminated, { tick: 11, actors: [eliminated], objects: [bench] },
    { targetObjectId: 'bench' })).toMatchObject({ status: 'rejected', reason: 'inactiveActor' })
  for (const [tick, count, eligible] of [[14, 0, false], [15, 0, true], [40, 0, true],
    [41, 0, false], [15, 1, false]] as const) {
    const result = evaluateZoneInteractions(rules, { tick, objects: [bench],
      actors: [{ ...actor, status: 'eliminated', eliminatedAtTick: 10, recoveryCount: count }] })
    expect(result.recoveries).toHaveLength(eligible ? 1 : 0)
    if (eligible) expect(result.actorStats.get(actor.agentId)?.energy).toBeCloseTo(0.4)
  }
})
