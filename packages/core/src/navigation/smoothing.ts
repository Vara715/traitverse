import type { Point } from '../physics/movement'
import {
  evaluateSegmentGrid,
  isSegmentClearOfObstacles,
  isStartEscapeSegmentClear,
  sortSolidObstacles,
} from './clearance'
import type { NavigationMap, UnknownTraversalPolicy } from './types'

const EPSILON = 1e-9

function subPathContainsUnknown(
  path: readonly Point[],
  startIndex: number,
  endIndex: number,
  map: NavigationMap,
  policy: UnknownTraversalPolicy,
): boolean {
  if (!map.knownGrid || policy === 'allow') return true
  for (let k = startIndex; k < endIndex; k++) {
    const a = path[k]
    const b = path[k + 1]
    if (!a || !b) continue
    if (evaluateSegmentGrid(a, b, map, 'allow', true).hasUnknown) return true
  }
  return false
}

function deduplicatePoints(path: readonly Point[]): Point[] {
  const result: Point[] = []
  for (const p of path) {
    const last = result[result.length - 1]
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > EPSILON) {
      result.push({ x: p.x, y: p.y })
    }
  }
  return result
}

/**
 * Collision-checked string-pulling smoother. Operates strictly against the
 * supplied belief-derived NavigationMap and verifies every resulting segment.
 */
export function smoothPath(
  rawPath: readonly Point[],
  map: NavigationMap,
  clearance: number,
  policy: UnknownTraversalPolicy = 'penalize',
  maxIterations = 64,
): Point[] {
  const clean = deduplicatePoints(rawPath)
  if (clean.length <= 2) return clean
  const obstacles = sortSolidObstacles(map.obstacles)
  const safeClearance = Math.max(0, clearance)

  const canShortcut = (i: number, j: number): boolean => {
    const a = clean[i]
    const b = clean[j]
    if (!a || !b) return false
    const geomClear =
      i === 0
        ? isStartEscapeSegmentClear(a, b, map.width, map.height, safeClearance, obstacles)
        : isSegmentClearOfObstacles(a, b, map.width, map.height, safeClearance, obstacles)
    if (!geomClear) return false
    const allowUnknown = policy === 'allow' || (policy === 'penalize' && subPathContainsUnknown(clean, i, j, map, policy))
    const gridCheck = evaluateSegmentGrid(a, b, map, policy, allowUnknown)
    return !gridCheck.blocked
  }

  const smoothed: Point[] = []
  const first = clean[0]
  if (first) smoothed.push({ x: first.x, y: first.y })

  let cursor = 0
  let steps = 0
  while (cursor < clean.length - 1 && steps < maxIterations) {
    steps += 1
    let farthest = cursor + 1
    for (let j = clean.length - 1; j > cursor + 1; j--) {
      if (canShortcut(cursor, j)) {
        farthest = j
        break
      }
    }
    const nextPoint = clean[farthest]
    if (!nextPoint) break
    smoothed.push({ x: nextPoint.x, y: nextPoint.y })
    cursor = farthest
  }

  if (cursor < clean.length - 1) {
    for (let k = cursor + 1; k < clean.length; k++) {
      const p = clean[k]
      if (p) smoothed.push({ x: p.x, y: p.y })
    }
  }

  // Final post-condition verification: every consecutive segment must remain clear.
  for (let i = 1; i < smoothed.length; i++) {
    const a = smoothed[i - 1]
    const b = smoothed[i]
    if (!a || !b) continue
    const valid =
      i === 1
        ? isStartEscapeSegmentClear(a, b, map.width, map.height, safeClearance, obstacles)
        : isSegmentClearOfObstacles(a, b, map.width, map.height, safeClearance, obstacles)
    if (!valid) return clean
  }
  return smoothed
}
