import { TICKS_PER_SECOND } from '@traitverse/schema/index'
import type { WorldObject } from '@traitverse/schema/index'

export interface Point { x: number; y: number }
export interface Circle { position: Point; radius: number }
export interface Body extends Circle { velocity: Point }

export const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(n, high))
export const solid = (o: WorldObject) => o.active && (o.kind === 'wall' || o.kind === 'gate')

export function distanceToRect(p: Point, o: WorldObject) {
  return Math.hypot(p.x - clamp(p.x, o.position.x, o.position.x + o.width),
    p.y - clamp(p.y, o.position.y, o.position.y + o.height))
}

// Return the part of an axis-aligned displacement before first contact with
// an interval. Other agents stay still during this body's sweep.
function clip(start: number, delta: number, low: number, high: number) {
  if (delta > 0 && start <= low) return Math.min(delta, low - start)
  if (delta < 0 && start >= high) return Math.max(delta, high - start)
  return delta
}

function sweepAxis(body: Body, axis: 'x' | 'y', delta: number, extent: number, walls: readonly WorldObject[],
  agents: readonly Circle[]) {
  const cross = axis === 'x' ? 'y' : 'x'
  const start = body.position[axis]
  const side = body.position[cross]
  const r = body.radius
  let travel = clamp(delta, r - start, extent - r - start)
  // A tiny clearance keeps rounding at a contact from classifying the next
  // sweep as starting inside the obstacle.
  const pad = Number.EPSILON * Math.max(1, extent) * 4
  for (const wall of walls) {
    const w = axis === 'x' ? wall.width : wall.height
    const h = axis === 'x' ? wall.height : wall.width
    const gap = Math.abs(side - clamp(side, wall.position[cross], wall.position[cross] + h))
    if (gap >= r) continue
    const reach = Math.sqrt((r - gap) * (r + gap))
    travel = clip(start, travel, wall.position[axis] - reach, wall.position[axis] + w + reach)
  }
  for (const other of agents) {
    if (other === body) continue
    const radii = r + other.radius
    const gap = Math.abs(side - other.position[cross])
    if (gap >= radii) continue
    const reach = Math.sqrt((radii - gap) * (radii + gap))
    travel = clip(start, travel, other.position[axis] - reach, other.position[axis] + reach)
  }
  if (Math.abs(travel) < Math.abs(delta)) {
    travel = Math.sign(travel) * Math.max(0, Math.abs(travel) - pad)
    body.velocity[axis] = 0
  }
  body.position[axis] = start + travel
}

export function move(body: Body, target: Point | null, width: number, height: number,
  walls: readonly WorldObject[], agents: readonly Circle[], speedScale = 1): Point[] {
  const dt = 1 / TICKS_PER_SECOND
  const dx = (target?.x ?? body.position.x) - body.position.x
  const dy = (target?.y ?? body.position.y) - body.position.y
  const distance = Math.hypot(dx, dy)
  const speed = Math.min(body.radius * 12 * speedScale, distance / dt)
  const vx = (distance ? dx / distance * speed : 0) - body.velocity.x
  const vy = (distance ? dy / distance * speed : 0) - body.velocity.y
  const change = Math.hypot(vx, vy)
  const fraction = change ? Math.min(1, body.radius * 72 * dt / change) : 0
  body.velocity.x += vx * fraction
  body.velocity.y += vy * fraction
  const path = [{ ...body.position }]
  sweepAxis(body, 'x', body.velocity.x * dt, width, walls, agents)
  path.push({ ...body.position })
  sweepAxis(body, 'y', body.velocity.y * dt, height, walls, agents)
  path.push({ ...body.position })
  return path
}

// Both segments of the integration path are axial. Find the closest points
// between their bounding boxes and the rectangle for a swept goal test.
export function crossed(path: readonly Point[], radius: number, o: WorldObject) {
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!, b = path[i]!
    const dx = Math.max(0, o.position.x - Math.max(a.x, b.x), Math.min(a.x, b.x) - o.position.x - o.width)
    const dy = Math.max(0, o.position.y - Math.max(a.y, b.y), Math.min(a.y, b.y) - o.position.y - o.height)
    if (Math.hypot(dx, dy) <= radius) return true
  }
  return false
}

// Slab intersection with an optionally expanded rectangle.
export function blocked(a: Point, b: Point, o: WorldObject, clearance = 0) {
  let enter = 0, exit = 1
  for (const axis of ['x', 'y'] as const) {
    const low = o.position[axis] - clearance
    const high = o.position[axis] + (axis === 'x' ? o.width : o.height) + clearance
    const v = b[axis] - a[axis]
    if (!v) {
      if (a[axis] < low || a[axis] > high) return false
    } else {
      const t1 = (low - a[axis]) / v, t2 = (high - a[axis]) / v
      enter = Math.max(enter, Math.min(t1, t2))
      exit = Math.min(exit, Math.max(t1, t2))
      if (enter > exit) return false
    }
  }
  return true
}
