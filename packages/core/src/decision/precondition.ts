import type { Predicate, WorldObject } from '@traitverse/schema/index'
import { evaluate } from '../world/rules'
import type { Stats } from '../world/rules'

/** Unknown is contagious under negation. A known branch can still prove an any/all. */
export function believedTruth(rule: Predicate, stats: Stats, known: ReadonlyMap<string, WorldObject>,
  touches: (object: WorldObject) => boolean): boolean | undefined {
  if (rule.op === 'not') {
    const child = believedTruth(rule.child, stats, known, touches)
    return child === undefined ? undefined : !child
  }
  if ('children' in rule) {
    const decisive = rule.op === 'any'
    let unknown = false
    for (const child of rule.children) {
      const value = believedTruth(child, stats, known, touches)
      if (value === decisive) return decisive
      if (value === undefined) unknown = true
    }
    return unknown ? undefined : !decisive
  }
  if ('objectId' in rule && !known.has(rule.objectId)) return undefined
  return evaluate(rule, stats, known, touches)
}
