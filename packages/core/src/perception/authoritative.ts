import type { AgentId, WorldObject } from '@traitverse/schema/index'
import { blocked, clamp, distanceToRect, solid } from '../physics/movement'
import type { Point } from '../physics/movement'
import type {
  AuthoritativeCollisionQueries,
  AuthoritativeContact,
  AuthoritativeWorldState,
  RaycastHit,
} from './types'

const EPSILON = 1e-9

export function byLexicalId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

export function clonePoint(p: Point): Point {
  return { x: p.x, y: p.y }
}

export function cloneWorldObject(obj: WorldObject): WorldObject {
  return {
    id: obj.id,
    kind: obj.kind,
    position: { x: obj.position.x, y: obj.position.y },
    width: obj.width,
    height: obj.height,
    active: obj.active,
    actionIds: [...obj.actionIds],
  }
}

export function distancePointToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const lenSq = dx * dx + dy * dy
  if (lenSq <= 0) return Math.hypot(p.x - a.x, p.y - a.y)
  const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq, 0, 1)
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t))
}

/**
 * Exact slab intersection distance along unit ray (origin + t * dir) against
 * an axis-aligned rectangle. Returns null if the ray misses or lies beyond maxDist.
 */
export function rayRectDistance(
  origin: Point,
  dirX: number,
  dirY: number,
  maxDistance: number,
  rect: WorldObject,
): number | null {
  let enter = 0
  let exit = maxDistance
  const axes = ['x', 'y'] as const
  for (const axis of axes) {
    const start = axis === 'x' ? origin.x : origin.y
    const dir = axis === 'x' ? dirX : dirY
    const low = axis === 'x' ? rect.position.x : rect.position.y
    const high = low + (axis === 'x' ? rect.width : rect.height)
    if (Math.abs(dir) <= 1e-15) {
      if (start < low || start > high) return null
    } else {
      const inv = 1 / dir
      let t1 = (low - start) * inv
      let t2 = (high - start) * inv
      if (t1 > t2) {
        const tmp = t1
        t1 = t2
        t2 = tmp
      }
      if (t1 > enter) enter = t1
      if (t2 < exit) exit = t2
      if (enter > exit) return null
    }
  }
  return enter >= 0 && enter <= maxDistance ? enter : null
}

/**
 * Distance from origin along unit ray to the interior side of the world box
 * [0, width] x [0, height].
 */
export function rayBoundaryDistance(
  origin: Point,
  dirX: number,
  dirY: number,
  width: number,
  height: number,
  maxDistance: number,
): number {
  let hit = maxDistance
  if (dirX > 1e-15) {
    hit = Math.min(hit, Math.max(0, (width - origin.x) / dirX))
  } else if (dirX < -1e-15) {
    hit = Math.min(hit, Math.max(0, (0 - origin.x) / dirX))
  }
  if (dirY > 1e-15) {
    hit = Math.min(hit, Math.max(0, (height - origin.y) / dirY))
  } else if (dirY < -1e-15) {
    hit = Math.min(hit, Math.max(0, (0 - origin.y) / dirY))
  }
  return hit
}

export function isPointInsideWorld(p: Point, width: number, height: number, margin = 0): boolean {
  return p.x >= margin && p.x <= width - margin && p.y >= margin && p.y <= height - margin
}

export function isLineOccludedByObstacles(
  from: Point,
  to: Point,
  obstacles: readonly WorldObject[],
  ignoreObjectId?: string,
): boolean {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const distance = Math.hypot(dx, dy)
  if (distance <= EPSILON) return false
  const dirX = dx / distance
  const dirY = dy / distance
  for (const obstacle of obstacles) {
    if (!solid(obstacle) || obstacle.id === ignoreObjectId) continue
    const hitDist = rayRectDistance(from, dirX, dirY, distance, obstacle)
    if (hitDist !== null && hitDist < distance - EPSILON) return true
  }
  return false
}

/**
 * Create an authoritative collision and line-of-sight query surface bound to
 * a snapshot of world objects and agents. Never pass this interface to agent
 * beliefs, pathfinders, or decision hooks.
 */
export function createAuthoritativeCollisionQueries(
  world: AuthoritativeWorldState,
): AuthoritativeCollisionQueries {
  const solidObstacles = world.objects
    .filter(solid)
    .sort((a, b) => byLexicalId(a.id, b.id))
    .map(cloneWorldObject)
  const agents = world.agents
    .map(a => ({ id: a.id, position: clonePoint(a.position), radius: a.radius }))
    .sort((a, b) => byLexicalId(a.id, b.id))
  const { width, height } = world

  function isPositionClear(position: Point, radius: number, ignoreAgentId?: AgentId): boolean {
    if (!isPointInsideWorld(position, width, height, radius)) return false
    for (const obstacle of solidObstacles) {
      if (distanceToRect(position, obstacle) < radius) return false
    }
    for (const other of agents) {
      if (other.id === ignoreAgentId) continue
      if (Math.hypot(position.x - other.position.x, position.y - other.position.y) < radius + other.radius) {
        return false
      }
    }
    return true
  }

  function isSegmentClear(from: Point, to: Point, radius: number, ignoreAgentId?: AgentId): boolean {
    if (!isPointInsideWorld(from, width, height, radius) || !isPointInsideWorld(to, width, height, radius)) {
      return false
    }
    for (const obstacle of solidObstacles) {
      if (blocked(from, to, obstacle, radius)) return false
    }
    for (const other of agents) {
      if (other.id === ignoreAgentId) continue
      if (distancePointToSegment(other.position, from, to) < radius + other.radius) return false
    }
    return true
  }

  function isLineOfSightClear(from: Point, to: Point, ignoreObjectId?: string): boolean {
    return !isLineOccludedByObstacles(from, to, solidObstacles, ignoreObjectId)
  }

  function raycastObstacles(
    origin: Point,
    angle: number,
    maxDistance: number,
    ignoreObjectId?: string,
  ): RaycastHit {
    const safeMax = Math.max(0, maxDistance)
    const dirX = Math.cos(angle)
    const dirY = Math.sin(angle)
    let bestDist = rayBoundaryDistance(origin, dirX, dirY, width, height, safeMax)
    let hitBoundary = bestDist < safeMax - EPSILON
    let hitObjectId: string | null = null

    for (const obstacle of solidObstacles) {
      if (obstacle.id === ignoreObjectId) continue
      const dist = rayRectDistance(origin, dirX, dirY, bestDist, obstacle)
      if (dist !== null && dist < bestDist - EPSILON) {
        bestDist = dist
        hitObjectId = obstacle.id
        hitBoundary = false
      } else if (dist !== null && Math.abs(dist - bestDist) <= EPSILON && hitObjectId === null) {
        hitObjectId = obstacle.id
        hitBoundary = false
      }
    }

    const point: Point = {
      x: clamp(origin.x + dirX * bestDist, 0, width),
      y: clamp(origin.y + dirY * bestDist, 0, height),
    }
    return {
      hit: hitObjectId !== null,
      distance: bestDist,
      point,
      objectId: hitObjectId,
      hitBoundary,
    }
  }

  function checkContact(position: Point, radius: number, ignoreAgentId?: AgentId): AuthoritativeContact {
    const outOfBounds = !isPointInsideWorld(position, width, height, radius)
    const objectIds: string[] = []
    for (const obstacle of solidObstacles) {
      if (distanceToRect(position, obstacle) <= radius + EPSILON) {
        objectIds.push(obstacle.id)
      }
    }
    const agentIds: AgentId[] = []
    for (const other of agents) {
      if (other.id === ignoreAgentId) continue
      if (Math.hypot(position.x - other.position.x, position.y - other.position.y) <= radius + other.radius + EPSILON) {
        agentIds.push(other.id)
      }
    }
    return {
      colliding: outOfBounds || objectIds.length > 0 || agentIds.length > 0,
      outOfBounds,
      objectIds,
      agentIds,
    }
  }

  return {
    isPositionClear,
    isSegmentClear,
    isLineOfSightClear,
    raycastObstacles,
    checkContact,
  }
}
