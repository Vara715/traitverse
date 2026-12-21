import type { Predicate, WorldObject } from '@traitverse/schema/index'

export type Stats = Record<'energy' | 'morale' | 'confidence' | 'focus', number>

export function evaluate(rule: Predicate, stats: Stats, objects: ReadonlyMap<string, WorldObject>,
  overlaps: (object: WorldObject) => boolean): boolean {
  switch (rule.op) {
    case 'always': return true
    case 'not': return !evaluate(rule.child, stats, objects, overlaps)
    case 'any': return rule.children.some(child => evaluate(child, stats, objects, overlaps))
    case 'all': return rule.children.every(child => evaluate(child, stats, objects, overlaps))
    case 'atObject': {
      const obj = objects.get(rule.objectId)
      return !!obj && overlaps(obj)
    }
    case 'objectActive': return objects.get(rule.objectId)?.active === rule.value
    case 'compareStat': {
      const n = stats[rule.stat]
      switch (rule.cmp) {
        case 'lt': return n < rule.value
        case 'lte': return n <= rule.value
        case 'eq': return n === rule.value
        case 'gte': return n >= rule.value
        case 'gt': return n > rule.value
      }
    }
  }
}

export function references(rule: Predicate, id: string): boolean {
  if ('objectId' in rule) return rule.objectId === id
  if (rule.op === 'not') return references(rule.child, id)
  return 'children' in rule && rule.children.some(child => references(child, id))
}
