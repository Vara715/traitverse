import { clamp } from '../physics/movement'
import type { Point } from '../physics/movement'
import type { PerceivedNeighbor, PlannedRoute, SteeringConfig, SteeringResult } from './types'

const EPSILON = 1e-9

export function defaultSteeringConfig(radius: number, overrides?: Partial<SteeringConfig>): SteeringConfig {
  const safeRadius = Number.isFinite(radius) && radius > 0 ? radius : 0.5
  return {
    maxSpeed: safeRadius * 12,
    maxAcceleration: safeRadius * 72,
    waypointArrivalRadius: Math.max(safeRadius * 0.75, 0.2),
    goalArrivalRadius: Math.max(safeRadius * 0.5, 0.1),
    slowingRadius: safeRadius * 4,
    separationRadius: safeRadius * 3,
    separationWeight: 1,
    ...overrides,
  }
}

function truncateVector(v: Point, maxLen: number): Point {
  const len = Math.hypot(v.x, v.y)
  if (len <= maxLen || len <= EPSILON) return { x: v.x, y: v.y }
  const scale = maxLen / len
  return { x: v.x * scale, y: v.y * scale }
}

/**
 * Deterministic path-following steering with arrival deceleration and optional
 * separation from perceived neighbors. Does not mutate the supplied route.
 */
export function steerAlongRoute(
  position: Point,
  velocity: Point,
  radius: number,
  route: PlannedRoute,
  configOverrides?: Partial<SteeringConfig>,
  perceivedNeighbors: readonly PerceivedNeighbor[] = [],
): SteeringResult {
  if (route.status !== 'active' || route.waypoints.length === 0) {
    return {
      targetPoint: null,
      desiredVelocity: { x: 0, y: 0 },
      steeringForce: { x: 0, y: 0 },
      route: { ...route },
      arrived: route.status === 'completed',
    }
  }

  const config = defaultSteeringConfig(radius, configOverrides)
  let index = clamp(route.waypointIndex, 0, route.waypoints.length - 1)

  while (index < route.waypoints.length) {
    const wp = route.waypoints[index]
    if (!wp) break
    const isFinal = index === route.waypoints.length - 1
    const arrivalRadius = isFinal ? config.goalArrivalRadius : config.waypointArrivalRadius
    const dist = Math.hypot(wp.x - position.x, wp.y - position.y)
    if (dist <= arrivalRadius + EPSILON) {
      if (isFinal) {
        return {
          targetPoint: null,
          desiredVelocity: { x: 0, y: 0 },
          steeringForce: truncateVector({ x: -velocity.x, y: -velocity.y }, config.maxAcceleration),
          route: {
            ...route,
            waypointIndex: route.waypoints.length - 1,
            status: 'completed',
            invalidatedReason: 'completed',
          },
          arrived: true,
        }
      }
      index += 1
    } else {
      break
    }
  }

  const currentWaypoint = route.waypoints[index]
  if (!currentWaypoint) {
    return {
      targetPoint: null,
      desiredVelocity: { x: 0, y: 0 },
      steeringForce: { x: 0, y: 0 },
      route: { ...route, status: 'completed', invalidatedReason: 'completed' },
      arrived: true,
    }
  }

  const isFinal = index === route.waypoints.length - 1
  const dx = currentWaypoint.x - position.x
  const dy = currentWaypoint.y - position.y
  const distance = Math.hypot(dx, dy)
  const targetSpeed =
    isFinal && config.slowingRadius > 0 && distance < config.slowingRadius
      ? config.maxSpeed * clamp(distance / config.slowingRadius, 0, 1)
      : config.maxSpeed

  let desiredX = distance > EPSILON ? (dx / distance) * targetSpeed : 0
  let desiredY = distance > EPSILON ? (dy / distance) * targetSpeed : 0

  if (config.separationWeight > 0 && config.separationRadius > 0 && perceivedNeighbors.length > 0) {
    let sepX = 0
    let sepY = 0
    for (const neighbor of perceivedNeighbors) {
      const ndx = position.x - neighbor.position.x
      const ndy = position.y - neighbor.position.y
      const dist = Math.hypot(ndx, ndy)
      const threshold = Math.max(config.separationRadius, radius + neighbor.radius)
      if (dist <= EPSILON || dist >= threshold) continue
      const strength = (threshold - dist) / threshold
      sepX += (ndx / dist) * strength
      sepY += (ndy / dist) * strength
    }
    const sepMag = Math.hypot(sepX, sepY)
    if (sepMag > EPSILON) {
      const scaled = config.maxSpeed * config.separationWeight
      desiredX += (sepX / sepMag) * Math.min(scaled, sepMag * scaled)
      desiredY += (sepY / sepMag) * Math.min(scaled, sepMag * scaled)
    }
  }

  const desiredVelocity = truncateVector({ x: desiredX, y: desiredY }, config.maxSpeed)
  const steeringForce = truncateVector(
    { x: desiredVelocity.x - velocity.x, y: desiredVelocity.y - velocity.y },
    config.maxAcceleration,
  )

  // Provide a concrete target point suitable for physics movement integration.
  let targetPoint: Point = { x: currentWaypoint.x, y: currentWaypoint.y }
  if (config.separationWeight > 0 && perceivedNeighbors.length > 0) {
    const desiredMag = Math.hypot(desiredVelocity.x, desiredVelocity.y)
    if (desiredMag > EPSILON) {
      const stepDist = Math.min(distance, Math.max(radius * 2, desiredMag * 0.25))
      targetPoint = {
        x: position.x + (desiredVelocity.x / desiredMag) * stepDist,
        y: position.y + (desiredVelocity.y / desiredMag) * stepDist,
      }
      if (config.worldBounds) {
        targetPoint = {
          x: clamp(targetPoint.x, radius, Math.max(radius, config.worldBounds.width - radius)),
          y: clamp(targetPoint.y, radius, Math.max(radius, config.worldBounds.height - radius)),
        }
      }
    }
  }

  return {
    targetPoint,
    desiredVelocity,
    steeringForce,
    route: { ...route, waypointIndex: index },
    arrived: false,
  }
}
