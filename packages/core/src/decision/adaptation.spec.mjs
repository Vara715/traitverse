import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildActionContextKey, observedPeers, tuneActions } from './adaptation.ts'

const neutral = Object.freeze({
  moveSpeed: 0.5, maxEnergy: 0.5, perceptionRange: 0.5, puzzleProficiency: 0.5,
  interactionSkill: 0.5, planningCapacity: 0.5, learningCapacity: 0.5, memoryCapacity: 0.5,
})
const registry = ['puzzle', 'pickup', 'send', 'walk'].map(id => Object.freeze({
  definition: Object.freeze({ id, handler: id === 'walk' ? 'move' : 'interact', durationTicks: 12, energyCost: 0.3 }),
}))

test('neutral capabilities leave the shared action registry untouched', () => {
  assert.equal(tuneActions(registry, undefined, undefined, []).registry, registry)
  assert.equal(tuneActions(registry, undefined, neutral, []).registry, registry)
})

test('known puzzle and interaction costs agree with planner and social definitions', () => {
  const social = new Map([['send', registry[2]]])
  const abilities = { ...neutral, puzzleProficiency: 1, interactionSkill: 0 }
  const known = [{ kind: 'puzzle', actionIds: ['puzzle'] }]
  const adjusted = tuneActions(registry, social, abilities, known)
  const [puzzle, pickup, send, walk] = adjusted.registry
  assert.equal(puzzle.definition.durationTicks, 10)
  assert.equal(puzzle.definition.energyCost, 0.3 / 1.25)
  assert.equal(pickup.definition.durationTicks, 16)
  assert.equal(pickup.definition.energyCost, 0.3 / 0.75)
  assert.equal(send.definition, adjusted.socialEntries.get('send').definition)
  assert.equal(walk, registry[3])
  assert.equal(social.get('send').definition.durationTicks, 12)
  assert.equal(tuneActions(registry, social, abilities, []).registry[0].definition.durationTicks, 16)
})

test('bounded normalized costs and action commitments at extreme profiles', () => {
  const actions = [{ definition: { id: 'heavy', handler: 'interact', durationTicks: 3600, energyCost: 1 } }]
  const result = tuneActions(actions, undefined, { ...neutral, maxEnergy: 0, interactionSkill: 0 }, [])
  assert.deepEqual(result.registry, actions)
  assert.equal(buildActionContextKey('work', 0.349, 'switch'), 'work|switch|low')
  assert.equal(buildActionContextKey('walk', 0.35), 'walk|none|medium')
  assert.equal(buildActionContextKey('rest', 0.7), 'rest|none|high')
})

test('social candidates only use active peers seen this decision round', () => {
  const self = 'agent:a'
  const positions = new Map(['a', 'b', 'c', 'd', 'e', 'f'].map(id => ['agent:' + id, { x: 1, y: 2 }]))
  const activeAgents = new Set(positions.keys())
  activeAgents.delete('agent:f')
  const sight = { source: { type: 'sight' }, tick: 7, position: { x: 3, y: 4 } }
  const view = observedPeers(self, { positions, activeAgents }, [
    { ...sight, subject: 'agent:b' },
    { ...sight, subject: 'agent:c', tick: 1 },
    { ...sight, subject: 'agent:d', source: { type: 'report', from: 'agent:b' } },
    { ...sight, subject: 'agent:f' },
  ], 7)
  assert.deepEqual([...view.activeAgents], [self, 'agent:b'])
  assert.equal(view.positions.get('agent:b'), sight.position)
  assert.equal(view.positions.size, 2)
  assert.equal(positions.size, 6)
})
