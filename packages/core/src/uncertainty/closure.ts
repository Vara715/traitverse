import type { WorldObject } from '@traitverse/schema/index'
import { overlapsObject } from '../interactions/geometry'
import type { Point } from '../physics/movement'
import type { Run } from '../simulation/run'
import type { Separation } from './schedule'

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)

function clearanceMargin(run: Run) {
  return Number.EPSILON * Math.max(run.config.scenario.width, run.config.scenario.height) * 8
}

function exitEdge(point: Point, barrier: WorldObject): Point {
  return {
    x: Math.max(barrier.position.x, Math.min(point.x, barrier.position.x + barrier.width)),
    y: Math.max(barrier.position.y, Math.min(point.y, barrier.position.y + barrier.height)),
  }
}

export function obstructsReservedExit(point: Point, radius: number, barrier: WorldObject, object: WorldObject) {
  return obstructsExit(point, exitEdge(point, barrier), radius, object)
}

function clear(run: Run, point: Point, radius: number, barrier: WorldObject) {
  const { width, height } = run.config.scenario
  if (point.x < radius || point.y < radius || point.x > width - radius || point.y > height - radius ||
      overlapsObject(point, radius, barrier)) return false
  // Require a clear approach from the barrier edge. Even non-solid sites
  // are excluded so closure cannot deposit someone on a goal or pickup.
  for (const other of run.objects.values()) {
    if (other.id !== barrier.id && obstructsReservedExit(point, radius, barrier, other)) return false
  }
  return true
}

function obstructsExit(point: Point, edge: Point, radius: number, object: WorldObject) {
  return object.position.x <= Math.max(point.x, edge.x) + radius &&
    object.position.x + object.width >= Math.min(point.x, edge.x) - radius &&
    object.position.y <= Math.max(point.y, edge.y) + radius &&
    object.position.y + object.height >= Math.min(point.y, edge.y) - radius
}

/** Reserve N clear points at least four radii apart. Each of the other N-1
 * bodies can obstruct at most one point, even if they all stop moving. */
export function reserveExits(run: Run, barrier: WorldObject): Point[] | null {
  const count = run.actors.length
  const radius = run.actors[0]!.radius
  const eps = clearanceMargin(run)
  const offset = 2 * radius + eps
  const spacing = 4 * radius + eps
  const left = barrier.position.x - offset
  const right = barrier.position.x + barrier.width + offset
  const top = barrier.position.y - offset
  const bottom = barrier.position.y + barrier.height + offset
  const exits: Point[] = []
  // Sample a bounded number of points even on a world-spanning wall.
  for (let i = 0; i <= count; i++) {
    const x = left + (right - left) * i / count
    const y = top + (bottom - top) * i / count
    for (const point of [{ x: left, y }, { x: right, y }, { x, y: top }, { x, y: bottom }]) {
      if (exits.some(p => distance(p, point) < spacing) || !clear(run, point, radius, barrier)) continue
      exits.push(point)
    }
  }
  return exits.length >= count ? exits : null
}

/** Compute all corrections on a draft in roster order. Prefer a minimal
 * normal displacement at the closest face, using reserved exits for crowds. */
export function separate(run: Run, barrier: WorldObject, exits: readonly Point[]): Separation[] {
  const positions = run.actors.map(a => a.position)
  const changes: Separation[] = []
  for (const [i, actor] of run.actors.entries()) {
    const { position: from, radius } = actor
    if (!overlapsObject(from, radius, barrier)) continue
    const gap = radius + clearanceMargin(run)
    const choices = [
      { x: barrier.position.x - gap, y: from.y },
      { x: barrier.position.x + barrier.width + gap, y: from.y },
      { x: from.x, y: barrier.position.y - gap },
      { x: from.x, y: barrier.position.y + barrier.height + gap },
      ...exits,
    ]
    const to = choices.sort((a, b) => distance(from, a) - distance(from, b)).find(point =>
      clear(run, point, radius, barrier) &&
      positions.every((p, j) => i === j || distance(p, point) >= radius + run.actors[j]!.radius))
    if (!to) throw new Error('Missing reserved barrier clearance')
    positions[i] = to
    changes.push({ agentId: actor.id, from: { ...from }, to: { ...to } })
  }
  for (const [i, actor] of run.actors.entries()) {
    if (positions[i] === actor.position) continue
    actor.position = { ...positions[i]! }
    actor.velocity = { x: 0, y: 0 }
    actor.route = null
  }
  return changes
}
