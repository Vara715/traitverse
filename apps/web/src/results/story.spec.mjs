import assert from 'node:assert/strict'
import { test } from 'node:test'
import { earnedMedals, emptyCollection, parseCollection, unlock } from '../progression/collection.ts'
import { decisionNote, dimensionDeltas, highlights, podium, resourceSummary, traitTimeline } from './story.ts'

const actors = [{ id: 'ada', name: 'Ada' }, { id: 'sol', name: 'Sol' }]
const setup = { characters: actors, actions: [{ id: 'route', name: 'Find a path' }], traits: [{ id: 'resolve', name: 'Resolve' }] }
const finish = {
  ended: true, endReason: 'completed', finishedCount: 2, terminalTick: 72,
  rows: actors.map(actor => ({ agentId: 'agent:' + actor.id, name: actor.name, rank: 1, tied: true, finishTime: '2.4s' })),
}
const telemetry = {
  tick: 72,
  socialSummary: { activeAlliances: [{ memberIds: ['agent:ada', 'agent:sol'], createdTick: 12 }] },
  learningByAgent: {
    'agent:ada': {
      originalTemplate: actors[0], practice: { totalGain: 0.21 }, alliances: { relations: [] },
      emergence: { totalActivations: 1, provenance: [{ traitId: 'resolve', tick: 55, transition: 'activated' }] },
      episodicMemory: { episodes: [{ tick: 7, kind: 'setback', actionId: 'route' }] },
    },
  },
}

test('collection can only equip known, earned cosmetic titles and tolerates malformed records', () => {
  for (const input of [null, '{', 'null', '{}', '{"version":2}', 'x'.repeat(4096)]) assert.deepEqual(parseCollection(input), emptyCollection)
  const raw = { version: 1, enabled: true, unlocked: ['photo', 'photo', 'unknown'], equipped: 'finish' }
  assert.deepEqual(parseCollection(JSON.stringify(raw)), { ...raw, unlocked: ['photo'], equipped: null })
  assert.equal(parseCollection(JSON.stringify({ ...raw, equipped: 'photo' })).equipped, 'photo')
})

test('terminal medals are idempotent and skip incomplete telemetry and disabled collections', () => {
  assert.deepEqual(earnedMedals({ ...finish, ended: false }, telemetry), [])
  assert.deepEqual(earnedMedals(finish, { ...telemetry, tick: 71 }), ['finish', 'photo'])
  const disabled = { ...emptyCollection, enabled: false }
  const before = JSON.stringify({ setup, finish, telemetry })
  const earned = earnedMedals(finish, telemetry)
  assert.deepEqual(earned, ['finish', 'photo', 'alliance', 'practice', 'emergence'])
  assert.equal(unlock(disabled, earned), disabled)
  const next = unlock(emptyCollection, earned)
  assert.equal(unlock(next, earned), next)
  assert.equal(JSON.stringify({ setup, finish, telemetry }), before)
})

test('the podium preserves competition ties and suppresses stops, DNF and missing mode results', () => {
  assert.deepEqual(podium(finish, null, setup).map(row => [row.name, row.rank]), [['Ada', 1], ['Sol', 1]])
  assert.deepEqual(podium({ ...finish, endReason: 'stopped' }, null, setup), [])
  assert.deepEqual(podium({ ...finish, rows: [{ rank: null }] }, null, setup), [])
  const config = { ...setup, runtime: { ruleset: { teams: [{ id: 'mint', name: 'Mint' }] } } }
  assert.deepEqual(podium(finish, null, config), [])
  const rankings = { ended: true, mode: 'teamObjective', teamRankings: [{ teamId: 'mint', rank: 1, finishTick: 72 }] }
  assert.equal(podium(finish, { rankings }, config)[0].name, 'Mint')
})

test('retained events are sorted by recorded tick, without invented chronology', () => {
  assert.deepEqual(highlights(telemetry, setup), [
    { tick: 55, text: 'Ada · Resolve activated.' },
    { tick: 12, text: 'Ada + Sol formed an alliance.' },
    { tick: 7, text: 'Ada hit a setback · Find a path.' },
  ])
  assert.deepEqual(highlights({ socialSummary: { activeAlliances: [] }, learningByAgent: {} }, setup), [])
})

test('decision summary follows the selected alternative and keeps signed contributions', () => {
  const alternative = { feasible: true, actionId: 'route', utility: 0.23, factors: { cost: -0.15, progress: 0.12 } }
  const decision = { tick: 42, selected: 'route', alternatives: [alternative] }
  assert.equal(decisionNote(decision, setup), 'Tick 42 · Find a path scored 0.230 · largest weight cost -0.150.')
  assert.equal(decisionNote({ ...decision, selected: null }, setup), null)
  assert.equal(decisionNote({ ...decision, alternatives: [] }, setup), null)
})

test('trait timeline, dimension deltas and resource summary reflect recorded telemetry only', () => {
  const richTelemetry = {
    learningByAgent: {
      'agent:sol': {
        originalTemplate: actors[1],
        emergence: { provenance: [{ traitId: 'resolve', tick: 18, transition: 'steppedDown', nextIntensity: 0.25 }] },
      },
      'agent:ada': {
        originalTemplate: actors[0],
        emergence: { provenance: [{ traitId: 'resolve', tick: 55, transition: 'activated', nextIntensity: 0.4 }] },
      },
    },
  }
  assert.deepEqual(traitTimeline(richTelemetry, setup), [
    { tick: 18, agentName: 'Sol', traitId: 'resolve', traitName: 'Resolve', transition: 'weakened', nextIntensity: 0.25 },
    { tick: 55, agentName: 'Ada', traitId: 'resolve', traitName: 'Resolve', transition: 'activated', nextIntensity: 0.4 },
  ])
  assert.deepEqual(
    dimensionDeltas({ planning: 0.4, curiosity: 0.1 }, { planning: 0.55, curiosity: 0.102 }),
    [{ dimension: 'planning', before: 0.4, after: 0.55, delta: 0.55 - 0.4 }],
  )
  const scenarioConfig = {
    scenario: { objects: [{ kind: 'resource', actionIds: ['pickup'] }, { kind: 'switch', actionIds: ['flip'] }] },
  }
  assert.deepEqual(
    resourceSummary(0.62, scenarioConfig, [
      { actionId: 'pickup', successCount: 2, failureCount: 1, totalCount: 3 },
      { actionId: 'flip', successCount: 5, failureCount: 0, totalCount: 5 },
    ]),
    { energyRemainingPct: 62, energySpentPct: 38, resourceSuccesses: 2, resourceFailures: 1, resourceAttempts: 3 },
  )
})
