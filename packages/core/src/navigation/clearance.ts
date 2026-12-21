import type { WorldObject } from '@traitverse/schema/index'
import { CELL_BLOCKED, CELL_FREE, CELL_UNKNOWN } from '../memory/beliefs/types'
import { blocked, clamp, distanceToRect, solid } from '../physics/movement'
import type { Point } from '../physics/movement'
import type { NavigationMap, RectBounds, UnknownTraversalPolicy } from './types'

const EPSILON = 1e-9

export function sortSolidObstacles(obstacles: readonly WorldObject[]): WorldObject[] {
  return obstacles
    .filter(solid)
    .slice()
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

export function isPointWithinBounds(p: Point, width: number, height: number, clearance: number): boolean {
  return p.x >= clearance - EPSILON && p.x <= width - clearance + EPSILON &&
    p.y >= clearance - EPSILON && p.y <= height - clearance + EPSILON
}

export function isPointClearOfObstacles(
  p: Point,
  width: number,
  height: number,
  clearance: number,
  solidObstacles: readonly WorldObject[],
): boolean {
  if (p.x < clearance || p.x > width - clearance || p.y < clearance || p.y > height - clearance) return false
  for (const obs of solidObstacles) {
    if (distanceToRect(p, obs) < clearance) return false
  }
  return true
}

export function minObstacleClearance(
  p: Point,
  width: number,
  height: number,
  solidObstacles: readonly WorldObject[],
): number {
  let min = Math.min(p.x, width - p.x, p.y, height - p.y)
  for (const obs of solidObstacles) {
    const d = distanceToRect(p, obs)
    if (d < min) min = d
  }
  return min
}

export function isSegmentClearOfObstacles(
  a: Point,
  b: Point,
  width: number,
  height: number,
  clearance: number,
  solidObstacles: readonly WorldObject[],
): boolean {
  if (a.x < clearance || a.x > width - clearance || a.y < clearance || a.y > height - clearance) return false
  if (b.x < clearance || b.x > width - clearance || b.y < clearance || b.y > height - clearance) return false
  for (const obs of solidObstacles) {
    if (blocked(a, b, obs, clearance)) return false
  }
  return true
}

/**
 * Allows leaving an exact start position that rests flush against a wall
 * (for example after physics contact padding) provided the segment moves to a
 * strictly clear endpoint without entering any obstacle interior.
 */
export function isStartEscapeSegmentClear(
  start: Point,
  target: Point,
  width: number,
  height: number,
  clearance: number,
  solidObstacles: readonly WorldObject[],
): boolean {
  if (isSegmentClearOfObstacles(start, target, width, height, clearance, solidObstacles)) return true
  if (!isPointClearOfObstacles(target, width, height, clearance, solidObstacles)) return false
  if (start.x < 0 || start.x > width || start.y < 0 || start.y > height) return false
  const escapeTolerance = Math.max(clearance * 0.05, 1e-3)
  for (const obs of solidObstacles) {
    if (blocked(start, target, obs, 0)) return false
    const startDist = distanceToRect(start, obs)
    if (startDist >= clearance) {
      if (blocked(start, target, obs, clearance)) return false
    } else if (startDist < clearance - escapeTolerance) {
      return false
    } else {
      const mid: Point = { x: (start.x + target.x) * 0.5, y: (start.y + target.y) * 0.5 }
      if (distanceToRect(mid, obs) < startDist - EPSILON) return false
    }
  }
  return true
}

export function segmentIntersectsRectBounds(
  a: Point,
  b: Point,
  bounds: RectBounds,
  clearance: number,
): boolean {
  const rect: WorldObject = {
    id: 'bounds',
    kind: 'wall',
    position: bounds.position,
    width: bounds.width,
    height: bounds.height,
    active: true,
    actionIds: [],
  }
  return blocked(a, b, rect, clearance)
}

export function sampleKnownGridState(map: NavigationMap, p: Point): number {
  const grid = map.knownGrid
  if (!grid) return CELL_FREE
  const gx = clamp(Math.floor(p.x / grid.cellSize), 0, grid.cols - 1)
  const gy = clamp(Math.floor(p.y / grid.cellSize), 0, grid.rows - 1)
  return grid.cells[gy * grid.cols + gx] ?? CELL_UNKNOWN
}

/**
 * Sample grid cells along segment a -> b to determine whether a path edge or
 * smoothing shortcut traverses blocked cells or disallowed unknown cells.
 */
export function evaluateSegmentGrid(
  a: Point,
  b: Point,
  map: NavigationMap,
  policy: UnknownTraversalPolicy,
  allowUnknown: boolean,
): { blocked: boolean; hasUnknown: boolean } {
  const grid = map.knownGrid
  if (!grid) return { blocked: false, hasUnknown: false }
  const dist = Math.hypot(b.x - a.x, b.y - a.y)
  const stepLength = Math.max(grid.cellSize * 0.35, 1e-3)
  const steps = Math.max(1, Math.ceil(dist / stepLength))
  let hasUnknown = false
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const state = sampleKnownGridState(map, {
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
    })
    if (state === CELL_BLOCKED) {
      // Allow leaving the starting sample cell itself if escaping a contact cell.
      if (i > 0) return { blocked: true, hasUnknown }
    } else if (state === CELL_UNKNOWN) {
      hasUnknown = true
      if (policy === 'avoid' || !allowUnknown) {
        return { blocked: true, hasUnknown: true }
      }
    }
  }
  return { blocked: false, hasUnknown }
}

export function computePolylineLength(points: readonly Point[]): number {
  let length = 0
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1]
    const curr = points[i]
    if (!prev || !curr) continue
    length += Math.hypot(curr.x - prev.x, curr.y - prev.y)
  }
  return length
}

/**
 * Find the closest point on a belief-derived NavigationMap meeting required
 * clearance around `target`, searching deterministically in expanding rings.
 */
export function findNearestClearPoint(
  target: Point,
  map: NavigationMap,
  clearance: number,
  maxSearchRadius = 4,
): Point | null {
  const obstacles = sortSolidObstacles(map.obstacles)
  const clamped: Point = {
    x: clamp(target.x, clearance, Math.max(clearance, map.width - clearance)),
    y: clamp(target.y, clearance, Math.max(clearance, map.height - clearance)),
  }
  if (isPointClearOfObstacles(clamped, map.width, map.height, clearance, obstacles)) {
    return clamped
  }
  const step = Math.max(clearance * 0.5, 0.25)
  const maxRings = Math.max(1, Math.ceil(maxSearchRadius / step))
  for (let ring = 1; ring <= maxRings; ring++) {
    const radius = ring * step
    const samples = Math.max(8, ring * 8)
    let best: { point: Point; dist: number } | null = null
    for (let i = 0; i < samples; i++) {
      const angle = (Math.PI * 2 * i) / samples
      const candidate: Point = {
        x: clamp(target.x + Math.cos(angle) * radius, clearance, Math.max(clearance, map.width - clearance)),
        y: clamp(target.y + Math.sin(angle) * radius, clearance, Math.max(clearance, map.height - clearance)),
      }
      if (!isPointClearOfObstacles(candidate, map.width, map.height, clearance, obstacles)) continue
      const dist = Math.hypot(candidate.x - target.x, candidate.y - target.y)
      if (
        best === null ||
        dist < best.dist - EPSILON ||
        (Math.abs(dist - best.dist) <= EPSILON &&
          (candidate.y < best.point.y - EPSILON ||
            (Math.abs(candidate.y - best.point.y) <= EPSILON && candidate.x < best.point.x)))
      ) {
        best = { point: candidate, dist }
      }
    }
    if (best !== null) return best.point
  }
  return null
}
