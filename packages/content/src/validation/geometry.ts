export interface Point {
  readonly x: number
  readonly y: number
}

export interface Rect {
  readonly position: Point
  readonly width: number
  readonly height: number
}

export interface MutablePoint {
  x: number
  y: number
}

export const EPSILON = 1e-9

export function isFinitePoint(point: unknown): point is Point {
  if (!point || typeof point !== 'object') return false
  const candidate = point as { x?: unknown; y?: unknown }
  return typeof candidate.x === 'number' && typeof candidate.y === 'number' &&
    Number.isFinite(candidate.x) && Number.isFinite(candidate.y)
}

export function isPositiveFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

export function clampNumber(value: number, low: number, high: number): number {
  if (!Number.isFinite(value)) return low
  return Math.max(low, Math.min(high, value))
}

export function distanceToRect(point: Point, rect: Rect): number {
  const minX = rect.position.x
  const maxX = rect.position.x + rect.width
  const minY = rect.position.y
  const maxY = rect.position.y + rect.height
  const nearestX = point.x < minX ? minX : point.x > maxX ? maxX : point.x
  const nearestY = point.y < minY ? minY : point.y > maxY ? maxY : point.y
  return Math.hypot(point.x - nearestX, point.y - nearestY)
}

export function pointInsideRect(point: Point, rect: Rect, epsilon = EPSILON): boolean {
  return point.x >= rect.position.x - epsilon &&
    point.x <= rect.position.x + rect.width + epsilon &&
    point.y >= rect.position.y - epsilon &&
    point.y <= rect.position.y + rect.height + epsilon
}

export function rectInsideBounds(rect: Rect, width: number, height: number): boolean {
  return Number.isFinite(width) && Number.isFinite(height) &&
    width > 0 && height > 0 &&
    rect.position.x >= 0 && rect.position.y >= 0 &&
    rect.width > 0 && rect.height > 0 &&
    rect.position.x + rect.width <= width + EPSILON &&
    rect.position.y + rect.height <= height + EPSILON
}

export function rectsOverlapStrict(a: Rect, b: Rect): boolean {
  const overlapX = Math.min(a.position.x + a.width, b.position.x + b.width) - Math.max(a.position.x, b.position.x)
  const overlapY = Math.min(a.position.y + a.height, b.position.y + b.height) - Math.max(a.position.y, b.position.y)
  return overlapX > EPSILON && overlapY > EPSILON
}

export function pointHasClearance(
  point: Point,
  width: number,
  height: number,
  clearance: number,
  rects: readonly Rect[],
): boolean {
  if (point.x < clearance - EPSILON || point.x > width - clearance + EPSILON) return false
  if (point.y < clearance - EPSILON || point.y > height - clearance + EPSILON) return false
  for (const rect of rects) {
    if (distanceToRect(point, rect) < clearance - EPSILON) return false
  }
  return true
}

export function computeParticipantRadius(width: number, height: number): number {
  if (!isPositiveFinite(width) || !isPositiveFinite(height)) return 0
  const radius = Math.min(2, width / 40, height / 40)
  return Number.isFinite(radius) && radius > 0 ? radius : 0
}

export function segmentIntersectsRect(a: Point, b: Point, rect: Rect, clearance = 0): boolean {
  const minX = rect.position.x - clearance
  const maxX = rect.position.x + rect.width + clearance
  const minY = rect.position.y - clearance
  const maxY = rect.position.y + rect.height + clearance
  let t0 = 0
  let t1 = 1
  const dx = b.x - a.x
  const dy = b.y - a.y
  const checks: readonly (readonly [number, number])[] = [
    [-dx, a.x - minX],
    [dx, maxX - a.x],
    [-dy, a.y - minY],
    [dy, maxY - a.y],
  ]
  for (const [p, q] of checks) {
    if (p === 0) {
      if (q < 0) return false
    } else {
      const ratio = q / p
      if (p < 0) {
        if (ratio > t1) return false
        if (ratio > t0) t0 = ratio
      } else {
        if (ratio < t0) return false
        if (ratio < t1) t1 = ratio
      }
    }
  }
  return t0 <= t1
}

export function pointDistance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}
