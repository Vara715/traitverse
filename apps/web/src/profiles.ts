export const profileNames = ['Balanced', 'Focused'] as const
export type Profile = (typeof profileNames)[number]

const traits = [
  { trait: 'Ego', Balanced: 2, Focused: 1 },
  { trait: 'Discipline', Balanced: 2, Focused: 4 },
  { trait: 'Talent', Balanced: 2, Focused: 1 },
  { trait: 'Hard Work', Balanced: 2, Focused: 3 },
  { trait: 'Obsession', Balanced: 2, Focused: 1 },
  { trait: 'Motivation', Balanced: 2, Focused: 2 },
] as const

export function traitMix(profile: Profile) {
  return traits.map(row => ({ trait: row.trait, weight: row[profile] }))
}
