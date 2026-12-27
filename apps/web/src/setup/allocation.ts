import type { CharacterTemplate } from '@traitverse/schema/index'

export const BUDGET_EPSILON = 1e-9

function clampUnit(value: number): number {
  return Math.max(0, Math.min(1, value))
}

/**
 * Fit existing trait assignments to an equal budget using capped proportional scaling.
 * Entries are capped at 1.0; if the budget exceeds the entry count, every entry is 1.0.
 */
export function fitTraitsToBudget(
  traits: CharacterTemplate['traits'],
  budget: number,
): CharacterTemplate['traits'] {
  if (traits.length === 0) return traits
  const target = Math.max(0, Math.min(budget, traits.length))
  const currentTotal = traits.reduce((sum, entry) => sum + Math.max(0, entry.intensity), 0)
  if (Math.abs(currentTotal - target) <= BUDGET_EPSILON && traits.every((entry) => entry.intensity <= 1)) {
    return traits
  }
  const original = traits.map((entry) => Math.max(0, Math.min(1, entry.intensity)))
  const result = traits.map((entry, index) => ({ ...entry, intensity: original[index]! }))
  if (target <= BUDGET_EPSILON) {
    for (const entry of result) entry.intensity = 0
    return result
  }
  let remaining = target
  let free = result.map((_, index) => index)
  while (free.length > 0 && remaining > BUDGET_EPSILON) {
    const weightSum = free.reduce((sum, index) => sum + original[index]!, 0)
    const weights = free.map((index) => (weightSum > BUDGET_EPSILON ? original[index]! : 1))
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0)
    const startRemaining = remaining
    let capped = false
    for (let i = 0; i < free.length; i += 1) {
      const index = free[i]!
      const share = (startRemaining * weights[i]!) / totalWeight
      if (share >= 1 - BUDGET_EPSILON) {
        result[index]!.intensity = 1
        remaining -= 1
        capped = true
      } else {
        result[index]!.intensity = clampUnit(share)
      }
    }
    if (!capped) break
    free = free.filter((index) => result[index]!.intensity < 1 - BUDGET_EPSILON)
  }
  return result
}


/** Reserve the chosen intensity, then share the remaining budget among the other traits. */
export function movePoints(
  traits: CharacterTemplate['traits'],
  traitId: string,
  requested: number,
  budget: number | null,
): CharacterTemplate['traits'] {
  if (!Number.isFinite(requested) || (budget !== null && (!Number.isFinite(budget) || budget < 0))) {
    throw new RangeError('Expected finite, non-negative trait points.')
  }
  const entries = traits.some(entry => entry.traitId === traitId)
    ? traits : [...traits, { traitId, intensity: 0 }]
  const others = entries.filter(entry => entry.traitId !== traitId)
  if (budget !== null && budget > entries.length) throw new RangeError('Add more traits to use this budget.')
  const intensity = budget === null ? clampUnit(requested)
    : Math.max(budget - others.length, Math.min(budget, clampUnit(requested)))
  const fitted = budget === null ? others : fitTraitsToBudget(others, budget - intensity)
  let index = 0
  return entries.map(entry => entry.traitId === traitId ? { traitId, intensity } : fitted[index++]!)
}
