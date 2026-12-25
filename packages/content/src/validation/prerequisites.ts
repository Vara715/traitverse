import { computeReachability, isRectReachable, type FreeGrid, type ReachGrid } from './grid'
import { pointDistance, type Rect } from './geometry'

export type PredicateTruth = 'true' | 'false' | 'unknown'

export interface AbstractObject extends Rect {
  readonly id: string
  readonly kind: string
  readonly active: boolean
}

export interface AbstractAction {
  readonly id: string
  readonly index: number
  readonly handler: string
  readonly precondition: unknown
  readonly effects: readonly unknown[]
}

export interface PrerequisiteObject {
  readonly id: string
  readonly path: readonly (string | number)[]
  readonly rect: Rect
}

export interface UnlockAnalysis {
  readonly reach: ReachGrid
  readonly active: ReadonlyMap<string, boolean>
  readonly appliedActions: ReadonlySet<string>
  readonly reachableObjects: ReadonlySet<string>
  readonly unsatisfiedActions: readonly {
    readonly action: AbstractAction
    readonly reason: string
  }[]
  readonly lockedGateIds: readonly string[]
  readonly iterations: number
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function collectPredicateObjectIds(value: unknown): string[] {
  const ids: string[] = []
  const seen = new Set<unknown>()
  function visit(node: unknown): void {
    if (!isRecord(node) || seen.has(node)) return
    seen.add(node)
    if (typeof node['objectId'] === 'string') ids.push(node['objectId'])
    if ('child' in node) visit(node['child'])
    if (Array.isArray(node['children'])) {
      for (const child of node['children']) visit(child)
    }
  }
  visit(value)
  return ids
}

export function visitRawPredicate(
  value: unknown,
  visit: (node: Record<string, unknown>, path: readonly (string | number)[]) => void,
  path: readonly (string | number)[] = [],
): void {
  if (!isRecord(value)) return
  visit(value, path)
  if ('child' in value && isRecord(value['child'])) {
    visitRawPredicate(value['child'], visit, [...path, 'child'])
  }
  if (Array.isArray(value['children'])) {
    value['children'].forEach((child, index) => {
      visitRawPredicate(child, visit, [...path, 'children', index])
    })
  }
}

function evalPredicateWithReasons(
  node: unknown,
  active: ReadonlyMap<string, boolean>,
  reachable: ReadonlySet<string>,
  reasons: string[],
  depth = 0,
): PredicateTruth {
  if (depth > 64 || !isRecord(node)) {
    reasons.push('precondition is malformed')
    return 'false'
  }
  const op = node['op']
  if (op === 'always') return 'true'
  if (op === 'atObject') {
    const objectId = node['objectId']
    if (typeof objectId !== 'string') {
      reasons.push('atObject is missing an object ID')
      return 'false'
    }
    if (reachable.has(objectId)) return 'true'
    reasons.push(`object '${objectId}' is unreachable`)
    return 'false'
  }
  if (op === 'objectActive') {
    const objectId = node['objectId']
    const expected = node['value']
    if (typeof objectId !== 'string' || typeof expected !== 'boolean') {
      reasons.push('objectActive is missing an object or value')
      return 'false'
    }
    const actual = active.get(objectId)
    if (actual === undefined) {
      reasons.push(`object '${objectId}' does not exist`)
      return 'false'
    }
    if (actual === expected) return 'true'
    reasons.push(`object '${objectId}' is ${actual ? 'active' : 'inactive'}, expected ${expected ? 'active' : 'inactive'}`)
    return 'false'
  }
  if (op === 'compareStat') return 'unknown'
  if (op === 'not') {
    const childReasons: string[] = []
    const child = evalPredicateWithReasons(node['child'], active, reachable, childReasons, depth + 1)
    if (child === 'false') return 'true'
    if (child === 'true') {
      reasons.push(childReasons.length > 0 ? `negated condition is satisfied: ${childReasons[0]}` : 'negated condition is already satisfied')
      return 'false'
    }
    return 'unknown'
  }
  if (op === 'all' || op === 'any') {
    const children = Array.isArray(node['children']) ? node['children'] : []
    if (children.length === 0) {
      reasons.push(`${op} has no children`)
      return 'false'
    }
    let sawFalse = false
    let sawUnknown = false
    for (const child of children) {
      const childReasons: string[] = []
      const truth = evalPredicateWithReasons(child, active, reachable, childReasons, depth + 1)
      if (op === 'all') {
        if (truth === 'false') {
          sawFalse = true
          for (const reason of childReasons) if (!reasons.includes(reason)) reasons.push(reason)
        } else if (truth === 'unknown') sawUnknown = true
      } else {
        if (truth === 'true') return 'true'
        if (truth === 'unknown') sawUnknown = true
        if (truth === 'false') {
          sawFalse = true
          for (const reason of childReasons) if (!reasons.includes(reason)) reasons.push(reason)
        }
      }
    }
    if (op === 'all') return sawFalse ? 'false' : sawUnknown ? 'unknown' : 'true'
    return sawFalse && !sawUnknown ? 'false' : 'unknown'
  }
  reasons.push(`unsupported predicate operation '${String(op)}'`)
  return 'false'
}

export function evaluatePredicateAbstract(
  predicate: unknown,
  active: ReadonlyMap<string, boolean>,
  reachable: ReadonlySet<string>,
): { truth: PredicateTruth; reasons: readonly string[] } {
  const reasons: string[] = []
  const truth = evalPredicateWithReasons(predicate, active, reachable, reasons, 0)
  return { truth, reasons }
}

export function predicateReferencesValue(predicate: unknown, objectId: string, value: boolean): boolean {
  let found = false
  visitRawPredicate(predicate, node => {
    if (node['op'] === 'objectActive' && node['objectId'] === objectId && node['value'] === value) found = true
  })
  return found
}

export function predicateContradiction(predicate: unknown): string | null {
  interface Analysis {
    readonly contradiction: string | null
    readonly forced: ReadonlyMap<string, boolean> | null
  }
  const combineAll = (results: readonly Analysis[]): Analysis => {
    const forced = new Map<string, boolean>()
    for (const result of results) {
      if (result.contradiction !== null) return { contradiction: result.contradiction, forced: null }
      if (result.forced === null) continue
      for (const [id, value] of result.forced) {
        const existing = forced.get(id)
        if (existing !== undefined && existing !== value) {
          return {
            contradiction: `object '${id}' is required to be both active and inactive`,
            forced: null,
          }
        }
        forced.set(id, value)
      }
    }
    return { contradiction: null, forced: forced.size > 0 ? forced : null }
  }
  const combineAny = (results: readonly Analysis[]): Analysis => {
    const satisfiable = results.filter(result => result.contradiction === null)
    if (satisfiable.length === 0) {
      return { contradiction: 'no alternative prerequisite can be satisfied', forced: null }
    }
    let forced: Map<string, boolean> | null = null
    for (const result of satisfiable) {
      if (result.forced === null) {
        forced = null
        break
      }
      if (forced === null) {
        forced = new Map(result.forced)
        continue
      }
      for (const [id, value] of forced) {
        if (result.forced.get(id) !== value) forced.delete(id)
      }
    }
    return { contradiction: null, forced: forced !== null && forced.size > 0 ? forced : null }
  }
  const analyze = (node: unknown, negated: boolean, depth: number): Analysis => {
    if (depth > 64 || !isRecord(node)) return { contradiction: null, forced: null }
    const op = node['op']
    if (op === 'not') return analyze(node['child'], !negated, depth + 1)
    if (op === 'always') {
      return negated
        ? { contradiction: 'condition is always true but is negated', forced: null }
        : { contradiction: null, forced: null }
    }
    if (op === 'objectActive') {
      const objectId = node['objectId']
      const value = node['value']
      if (typeof objectId !== 'string' || typeof value !== 'boolean') {
        return { contradiction: null, forced: null }
      }
      return {
        contradiction: null,
        forced: new Map([[objectId, negated ? !value : value]]),
      }
    }
    if (op === 'all' || op === 'any') {
      const children = Array.isArray(node['children']) ? node['children'] : []
      if (children.length === 0) {
        return negated === (op === 'all')
          ? { contradiction: 'empty prerequisite cannot be satisfied', forced: null }
          : { contradiction: null, forced: null }
      }
      const results = children.map(child => analyze(child, negated, depth + 1))
      const conjunction = (op === 'all') !== negated
      return conjunction ? combineAll(results) : combineAny(results)
    }
    return { contradiction: null, forced: null }
  }
  return analyze(predicate, false, 0).contradiction
}

function blockersForState(
  objects: readonly AbstractObject[],
  active: ReadonlyMap<string, boolean>,
): Rect[] {
  const blockers: Rect[] = []
  for (const object of objects) {
    const isActive = active.get(object.id) ?? object.active
    if (isActive && (object.kind === 'wall' || object.kind === 'gate')) {
      blockers.push(object)
    }
  }
  return blockers
}

function reachableObjectIds(
  objects: readonly AbstractObject[],
  reach: ReachGrid,
  radius: number,
): Set<string> {
  const result = new Set<string>()
  for (const object of objects) {
    if (isRectReachable(reach, object, radius + 1e-6)) result.add(object.id)
  }
  return result
}

function applyEffects(
  effects: readonly unknown[],
  active: Map<string, boolean>,
  validIds: ReadonlySet<string>,
): boolean {
  let changed = false
  let blank = true
  for (const effect of effects) {
    if (!isRecord(effect)) continue
    blank = false
    if (effect['op'] === 'setObjectActive' && typeof effect['objectId'] === 'string' && typeof effect['value'] === 'boolean') {
      const id = effect['objectId']
      if (validIds.has(id) && active.get(id) !== effect['value']) {
        active.set(id, effect['value'])
        changed = true
      }
    }
  }
  return blank ? false : changed
}

export function analyzePrerequisites(
  objects: readonly AbstractObject[],
  actions: readonly AbstractAction[],
  starts: readonly { readonly x: number; readonly y: number }[],
  width: number,
  height: number,
  radius: number,
  buildGrid: (blockers: readonly Rect[]) => FreeGrid,
  maxIterations = 64,
): UnlockAnalysis {
  const active = new Map<string, boolean>()
  for (const object of objects) active.set(object.id, object.active)
  const validIds = new Set(objects.map(object => object.id))
  const applied = new Set<string>()
  let reach = computeReachability(buildGrid(blockersForState(objects, active)), starts, radius)
  let reachable = reachableObjectIds(objects, reach, radius)
  let iterations = 0
  const limit = Math.max(1, Math.min(256, Math.floor(maxIterations)))

  for (; iterations < limit; iterations += 1) {
    let changed = false
    for (const action of actions) {
      if (applied.has(action.id)) continue
      const evaluation = evaluatePredicateAbstract(action.precondition, active, reachable)
      if (evaluation.truth === 'false') continue
      applied.add(action.id)
      const effectChanged = applyEffects(action.effects, active, validIds)
      changed = effectChanged || changed
      if (action.effects.some(effect => isRecord(effect) && effect['op'] === 'setObjectActive')) changed = true
    }
    if (!changed) break
    reach = computeReachability(buildGrid(blockersForState(objects, active)), starts, radius)
    reachable = reachableObjectIds(objects, reach, radius)
  }

  const unsatisfiedActions: { action: AbstractAction; reason: string }[] = []
  for (const action of actions) {
    if (applied.has(action.id)) continue
    const evaluation = evaluatePredicateAbstract(action.precondition, active, reachable)
    if (evaluation.truth === 'false' || evaluation.reasons.length > 0) {
      unsatisfiedActions.push({
        action,
        reason: evaluation.reasons.length > 0 ? evaluation.reasons.join('; ') : 'precondition cannot be satisfied',
      })
    }
  }

  const lockedGateIds = objects
    .filter(object => object.kind === 'gate' && (active.get(object.id) ?? object.active) === true)
    .map(object => object.id)

  return {
    reach,
    active,
    appliedActions: applied,
    reachableObjects: reachable,
    unsatisfiedActions,
    lockedGateIds,
    iterations: Math.min(iterations + 1, limit),
  }
}


export function findPrerequisiteCycles(
  actions: readonly AbstractAction[],
  active: ReadonlyMap<string, boolean>,
  applied: ReadonlySet<string>,
  initial: ReadonlyMap<string, boolean>,
): string[][] {
  const pending = actions.filter(action => !applied.has(action.id))
  const pendingIds = new Set(pending.map(action => action.id))
  const provided = new Map<string, string[]>()
  for (const action of actions) {
    for (const effect of action.effects) {
      if (!isRecord(effect) || effect['op'] !== 'setObjectActive') continue
      const objectId = effect['objectId']
      const value = effect['value']
      if (typeof objectId !== 'string' || typeof value !== 'boolean') continue
      const key = `${objectId}:${String(value)}`
      const list = provided.get(key) ?? []
      list.push(action.id)
      provided.set(key, list)
    }
  }
  const dependencies = new Map<string, string[]>()
  for (const action of pending) {
    const deps = new Set<string>()
    const visit = (node: unknown, path: readonly (string | number)[], negated: boolean): void => {
      if (!isRecord(node)) return
      if (node['op'] === 'not') {
        visit(node['child'], [...path, 'child'], !negated)
        return
      }
      if (node['op'] === 'objectActive') {
        const objectId = node['objectId']
        const value = node['value']
        if (typeof objectId !== 'string' || typeof value !== 'boolean') return
        const requiredValue = negated ? !value : value
        if (initial.get(objectId) === requiredValue) return
        if (active.get(objectId) === requiredValue) return
        for (const provider of provided.get(`${objectId}:${String(requiredValue)}`) ?? []) {
          if (pendingIds.has(provider)) deps.add(provider)
        }
        return
      }
      if ((node['op'] === 'all' || node['op'] === 'any') && Array.isArray(node['children'])) {
        for (const child of node['children']) visit(child, path, negated)
      }
    }
    visit(action.precondition, [], false)
    dependencies.set(action.id, [...deps])
  }
  const cycleKeys = new Set<string>()
  const cycles: string[][] = []
  const state = new Map<string, number>()
  const stack: string[] = []
  const visit = (id: string): void => {
    state.set(id, 1)
    stack.push(id)
    for (const next of dependencies.get(id) ?? []) {
      const nextState = state.get(next) ?? 0
      if (nextState === 1) {
        const startIndex = stack.indexOf(next)
        const cycle = startIndex >= 0 ? stack.slice(startIndex) : [next]
        const key = [...cycle].sort().join('|')
        if (!cycleKeys.has(key)) {
          cycleKeys.add(key)
          cycles.push([...cycle, next])
        }
      } else if (nextState === 0) {
        visit(next)
      }
    }
    stack.pop()
    state.set(id, 2)
  }
  for (const action of pending) {
    if ((state.get(action.id) ?? 0) === 0) visit(action.id)
  }
  return cycles
}

export function findBlockingGates(
  objects: readonly AbstractObject[],
  active: ReadonlyMap<string, boolean>,
  starts: readonly { readonly x: number; readonly y: number }[],
  target: Rect,
  width: number,
  height: number,
  radius: number,
  buildGrid: (blockers: readonly Rect[]) => FreeGrid,
): string[] {
  const walls: Rect[] = []
  const activeGates: AbstractObject[] = []
  for (const object of objects) {
    const isActive = active.get(object.id) ?? object.active
    if (!isActive) continue
    if (object.kind === 'wall') walls.push(object)
    else if (object.kind === 'gate') activeGates.push(object)
  }
  if (activeGates.length === 0) return []
  const blockersWithout = (skipIds: ReadonlySet<string>): Rect[] => [
    ...walls,
    ...activeGates.filter(gate => !skipIds.has(gate.id)),
  ]
  const reachWith = (skipIds: ReadonlySet<string>): ReachGrid =>
    computeReachability(buildGrid(blockersWithout(skipIds)), starts, radius)
  const allOpen = new Set(activeGates.map(gate => gate.id))
  if (!isRectReachable(reachWith(allOpen), target, radius + 1e-6)) return []
  if (isRectReachable(reachWith(new Set()), target, radius + 1e-6)) return []
  const blocking: string[] = []
  for (const gate of activeGates) {
    const reach = reachWith(new Set([gate.id]))
    if (isRectReachable(reach, target, radius + 1e-6)) blocking.push(gate.id)
  }
  return blocking.length > 0 ? blocking : activeGates.map(gate => gate.id)
}

export function nearestReachableDistance(reach: ReachGrid, point: { x: number; y: number }): number {
  const grid = reach.grid
  let best = Number.POSITIVE_INFINITY
  for (let row = 0; row < grid.rows; row += 1) {
    const y = (row + 0.5) * grid.step
    for (let col = 0; col < grid.cols; col += 1) {
      if (!reach.reachable[row * grid.cols + col]) continue
      const x = (col + 0.5) * grid.step
      const distance = pointDistance({ x, y }, point)
      if (distance < best) best = distance
    }
  }
  return best
}
