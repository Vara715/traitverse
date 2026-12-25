import { DeterministicMinHeap } from '../navigation/heap'

export interface SearchAction<State> {
  readonly id: string
  readonly cost: number
  /** Return a detached successor or null when the action cannot start. */
  apply(state: State, firstStep: boolean): State | null
}

export interface SearchLimits {
  readonly maxDepth: number
  /** Counts the root and every admitted successor, including superseded paths. */
  readonly maxNodes: number
}

export const defaultSearchLimits: SearchLimits = { maxDepth: 8, maxNodes: 256 }

export type SearchResult = { nodes: number } & (
  | { status: 'found'; steps: string[]; cost: number }
  | { status: 'unreachable' | 'depthLimit' | 'nodeLimit' }
)

interface Node<State> {
  state: State
  cost: number
  depth: number
  parent: number
  actionId: string
  superseded: boolean
}

export function uniformCostSearch<State>(initial: State, reached: (state: State) => boolean,
  keyOf: (state: State) => string, actions: readonly SearchAction<State>[],
  limits: SearchLimits = defaultSearchLimits): SearchResult {
  if (!Number.isSafeInteger(limits.maxNodes) || limits.maxNodes < 1 ||
      !Number.isSafeInteger(limits.maxDepth) || limits.maxDepth < 0) {
    throw new RangeError('Expected a positive node budget and a nonnegative depth budget')
  }
  const ordered = [...actions].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  for (const [i, action] of ordered.entries()) {
    if (!Number.isFinite(action.cost) || action.cost < 0 || ordered[i - 1]?.id === action.id) {
      throw new RangeError('Expected unique action IDs and finite nonnegative costs')
    }
  }

  const nodes: Node<State>[] = [{ state: initial, cost: 0, depth: 0, parent: -1, actionId: '', superseded: false }]
  const labels = new Map([[keyOf(initial), [nodes[0]!]]])
  const frontier = new DeterministicMinHeap(0)
  frontier.push({ id: 0, f: 0, h: 0 })
  let depthLimited = false
  while (frontier.size) {
    const { id } = frontier.pop()!
    const node = nodes[id]!
    if (node.superseded) continue
    if (reached(node.state)) {
      const steps: string[] = []
      for (let cursor = node; cursor.parent >= 0; cursor = nodes[cursor.parent]!) steps.push(cursor.actionId)
      return { status: 'found', steps: steps.reverse(), cost: node.cost, nodes: nodes.length }
    }
    if (node.depth === limits.maxDepth) {
      depthLimited = true
      continue
    }
    for (const action of ordered) {
      const state = action.apply(node.state, id === 0)
      if (state === null) continue
      const cost = node.cost + action.cost
      if (!Number.isFinite(cost)) continue
      const depth = node.depth + 1
      const key = keyOf(state)
      // A cheaper but deeper arrival may have too few steps left to finish.
      const previous = labels.get(key) ?? []
      if (previous.some(label => label.cost <= cost && label.depth <= depth)) continue
      if (nodes.length === limits.maxNodes) return { status: 'nodeLimit', nodes: nodes.length }
      const next = { state, cost, depth, parent: id, actionId: action.id, superseded: false }
      for (const label of previous) {
        if (cost <= label.cost && depth <= label.depth) label.superseded = true
      }
      labels.set(key, [...previous.filter(label => !label.superseded), next])
      frontier.push({ id: nodes.length, f: cost, h: depth })
      nodes.push(next)
    }
  }
  return { status: depthLimited ? 'depthLimit' : 'unreachable', nodes: nodes.length }
}
