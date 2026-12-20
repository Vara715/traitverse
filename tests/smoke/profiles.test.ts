import { expect, it } from 'vitest'
import { profileNames, traitMix } from '../../apps/web/src/profiles'

it.each(profileNames)('%s allocates twelve points across six distinct traits', profile => {
  const mix = traitMix(profile)
  expect(new Set(mix.map(row => row.trait)).size).toBe(6)
  expect(mix.reduce((sum, row) => sum + row.weight, 0)).toBe(12)
})

it('gives Discipline more weight in the focused profile', () => {
  expect(traitMix('Focused')).toContainEqual({ trait: 'Discipline', weight: 4 })
  expect(traitMix('Balanced')).toContainEqual({ trait: 'Discipline', weight: 2 })
})
