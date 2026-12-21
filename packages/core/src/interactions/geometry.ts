import type { Point, WorldObjectState } from './types'

/**
 * Deterministic circle-vs-AABB overlap check (inclusive on boundary).
 * Avoids Math.sqrt and safely returns false for non-finite coordinates or negative radii.
 */
export function overlapsObject(position: Point, radius: number, object: Pick<WorldObjectState, 'position' | 'width' | 'height'>): boolean {
  if (
    !Number.isFinite(position.x) ||
    !Number.isFinite(position.y) ||
    !Number.isFinite(radius) ||
    radius < 0 ||
    !Number.isFinite(object.position.x) ||
    !Number.isFinite(object.position.y) ||
    !Number.isFinite(object.width) ||
    !Number.isFinite(object.height) ||
    object.width <= 0 ||
    object.height <= 0
  ) {
    return false
  }
  const minX = object.position.x
  const maxX = object.position.x + object.width
  const minY = object.position.y
  const maxY = object.position.y + object.height
  const nearestX = position.x < minX ? minX : position.x > maxX ? maxX : position.x
  const nearestY = position.y < minY ? minY : position.y > maxY ? maxY : position.y
  const dx = position.x - nearestX
  const dy = position.y - nearestY
  return dx * dx + dy * dy <= radius * radius
}

export function objectCenter(object: Pick<WorldObjectState, 'position' | 'width' | 'height'>): Point {
  return {
    x: object.position.x + object.width / 2,
    y: object.position.y + object.height / 2,
  }
}

/**
 * Active walls and closed gates block movement.
 * By convention, gate.active === true means the barrier is engaged (closed);
 * gate.active === false means the gate is open (passable).
 */
export function isBlockingObject(object: Pick<WorldObjectState, 'kind' | 'active'>): boolean {
  return object.active && (object.kind === 'wall' || object.kind === 'gate')
}

export function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0
  if (value <= 0) return 0
  if (value >= 1) return 1
  return value
}
