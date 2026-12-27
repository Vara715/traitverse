import { test } from 'node:test'
import assert from 'node:assert/strict'
import { movePoints, fitTraitsToBudget } from './allocation.ts'

test('every balanced slider change conserves points across sparse and capped builds', () => {
  for (let count = 1; count <= 6; count++) {
    const traits = Array.from({ length: count }, (_, i) => ({ traitId: String(i), intensity: i % 2 }))
    for (let budget = 0; budget <= count; budget += 0.25) {
      let entries = fitTraitsToBudget(traits, budget)
      for (let index = 0; index < count; index++) {
        for (const value of [0, 0.05, 0.3, 0.95, 1]) {
          entries = movePoints(entries, String(index), value, budget)
          assert.ok(entries.every(entry => entry.intensity >= 0 && entry.intensity <= 1))
          assert.ok(Math.abs(entries.reduce((sum, t) => sum + t.intensity, 0) - budget) < 1e-9)
          assert.deepEqual(entries.map(t => t.traitId), traits.map(t => t.traitId))
        }
      }
    }
  }
})

test('sandbox edits are independent and invalid inputs do not mutate the template', () => {
  const traits = [{ traitId: 'ego', intensity: 0.8 }]
  assert.deepEqual(movePoints(traits, 'talent', 1, null), [...traits, { traitId: 'talent', intensity: 1 }])
  assert.throws(() => movePoints(traits, 'ego', NaN, null))
  assert.throws(() => movePoints(traits, 'ego', 1, 3))
  assert.deepEqual(traits, [{ traitId: 'ego', intensity: 0.8 }])
})
