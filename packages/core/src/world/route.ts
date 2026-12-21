import type { WorldObject } from '@traitverse/schema/index'
import { blocked, distanceToRect } from '../physics/movement'
import type { Point } from '../physics/movement'

// Shortest visible path through clearance-expanded corners. Limit candidate
// corners to nearby obstacles, but check every edge against all known walls.
export function waypoint(start: Point, goal: Point, radius: number, width: number, height: number,
  walls: WorldObject[]): Point | null {
  const clear = (a: Point, b: Point) => walls.every(o => !blocked(a, b, o, radius))
  if (clear(start, goal)) return goal
  const points = [start, goal]
  const margin = radius * 1.3
  const near = [...walls].sort((a, b) => distanceToRect(start, a) - distanceToRect(start, b)).slice(0, 12)
  for (const wall of near) {
    for (const x of [wall.position.x - margin, wall.position.x + wall.width + margin]) {
      for (const y of [wall.position.y - margin, wall.position.y + wall.height + margin]) {
        if (x >= radius && x <= width - radius && y >= radius && y <= height - radius) points.push({ x, y })
      }
    }
  }
  const costs: number[] = points.map(() => Infinity)
  const first: Point[] = []
  const visited = new Set<number>()
  costs[0] = 0
  for (;;) {
    let best = -1, lowest = Infinity
    for (let i = 0; i < points.length; i++) {
      if (!visited.has(i) && costs[i]! < lowest) { best = i; lowest = costs[i]! }
    }
    if (best < 0) return null
    if (best === 1) return first[best]!
    visited.add(best)
    const from = points[best]!
    for (let i = 1; i < points.length; i++) {
      if (visited.has(i)) continue
      const to = points[i]!
      const cost = lowest + Math.hypot(from.x - to.x, from.y - to.y)
      if (cost < costs[i]! && clear(from, to)) {
        costs[i] = cost
        first[i] = best === 0 ? to : first[best]!
      }
    }
  }
}
