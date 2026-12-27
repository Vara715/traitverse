import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const hooks = registerHooks({
  resolve(specifier, context, next) {
    return next(specifier.startsWith('.') && !specifier.endsWith('.ts') ? specifier + '.ts' : specifier, context)
  },
})
const { buildConceptCharacter } = await import('./conceptBuilder.ts')
hooks.deregister()

test('concept builder maps plain-text cues deterministically to built-in traits', () => {
  const first = buildConceptCharacter({
    name: 'Vera',
    description: 'Calm strategic planner who is cooperative and reliable',
    budgetMode: { mode: 'unrestricted' },
  })
  const second = buildConceptCharacter({
    name: 'Vera',
    description: 'Calm strategic planner who is cooperative and reliable',
    budgetMode: { mode: 'unrestricted' },
  })
  assert.equal(first.ok, true)
  assert.deepEqual(first, second)
  assert.equal(first.draft.id, 'vera')
  assert.equal(first.draft.name, 'Vera')
  const discipline = first.draft.traits.find(t => t.traitId === 'discipline')?.intensity ?? 0
  const hardWork = first.draft.traits.find(t => t.traitId === 'hard-work')?.intensity ?? 0
  assert.ok(discipline >= 0.7 && hardWork >= 0.7)
  assert.ok(first.draft.traits.every(t => t.intensity >= 0 && t.intensity <= 1))
})

test('concept builder enforces exact Balanced mode budgets across edge cases', () => {
  for (const budget of [0, 1.5, 3, 6]) {
    const result = buildConceptCharacter({
      name: 'Scout',
      description: 'Bold curious explorer with relentless puzzle focus',
      budgetMode: { mode: 'equal', budget },
    })
    assert.equal(result.ok, true)
    assert.equal(result.draft.traits.length, 6)
    const total = result.draft.traits.reduce((sum, t) => sum + t.intensity, 0)
    assert.ok(Math.abs(total - budget) < 1e-9, `expected ${budget}, got ${total}`)
    assert.ok(result.draft.traits.every(t => t.intensity >= 0 && t.intensity <= 1))
  }
})

test('concept builder rejects empty or unmatched descriptions without inventing traits', () => {
  assert.equal(buildConceptCharacter({ name: 'X', description: '   ', budgetMode: { mode: 'unrestricted' } }).ok, false)
  const unmatched = buildConceptCharacter({ name: 'X', description: 'purple teapot umbrella', budgetMode: { mode: 'unrestricted' } })
  assert.equal(unmatched.ok, false)
  assert.match(unmatched.message, /No matching trait cues/)
})
