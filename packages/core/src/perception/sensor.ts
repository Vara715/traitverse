import type { AgentId, ObjectId, Observation, WorldObject } from '@traitverse/schema/index'
import { clamp } from '../physics/movement'
import type { Point } from '../physics/movement'
import {
  byLexicalId,
  clonePoint,
  cloneWorldObject,
  createAuthoritativeCollisionQueries,
  rayRectDistance,
} from './authoritative'
import { DEFAULT_MAX_OBSERVATIONS, TWO_PI } from './types'
import type {
  AuthoritativeWorldState,
  ObservationReportInput,
  ObserverPose,
  PerceivedAgent,
  PerceivedObject,
  PerceptionFrame,
  SensorConfig,
  VisibilityRay,
} from './types'

const EPSILON = 1e-9

export function normalizeAngle(angle: number): number {
  let wrapped = (angle + Math.PI) % TWO_PI
  if (wrapped < 0) wrapped += TWO_PI
  wrapped -= Math.PI
  return wrapped <= -Math.PI ? Math.PI : wrapped
}

export function angleDifference(targetAngle: number, referenceAngle: number): number {
  return normalizeAngle(targetAngle - referenceAngle)
}

export function headingFromVelocity(velocity: Point, fallback = 0): number {
  if (Math.abs(velocity.x) <= EPSILON && Math.abs(velocity.y) <= EPSILON) {
    return normalizeAngle(fallback)
  }
  return Math.atan2(velocity.y, velocity.x)
}

export function defaultSensorConfig(agentRadius = 0.5): SensorConfig {
  const safeRadius = Number.isFinite(agentRadius) && agentRadius > 0 ? agentRadius : 0.5
  return {
    range: safeRadius * 80,
    fovRadians: TWO_PI,
    occlusionEnabled: true,
    closeSenseRadius: 0,
    maxSightConfidence: 1,
    minSightConfidence: 0.5,
    fovConfidenceFalloff: 0,
    reportTrustFactor: 0.75,
    maxReportConfidence: 0.9,
    rayCount: 24,
  }
}

function assertUnit(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new RangeError(`${label} must be finite and within [0, 1]`)
  }
}

export function validateSensorConfig(config: SensorConfig): SensorConfig {
  if (!Number.isFinite(config.range) || config.range < 0) {
    throw new RangeError('Sensor range must be finite and >= 0')
  }
  if (!Number.isFinite(config.fovRadians) || config.fovRadians <= 0 || config.fovRadians > TWO_PI + EPSILON) {
    throw new RangeError('Sensor fovRadians must be within (0, 2*PI]')
  }
  if (!Number.isFinite(config.closeSenseRadius) || config.closeSenseRadius < 0) {
    throw new RangeError('Sensor closeSenseRadius must be finite and >= 0')
  }
  assertUnit(config.maxSightConfidence, 'maxSightConfidence')
  assertUnit(config.minSightConfidence, 'minSightConfidence')
  if (config.minSightConfidence > config.maxSightConfidence) {
    throw new RangeError('minSightConfidence must not exceed maxSightConfidence')
  }
  assertUnit(config.fovConfidenceFalloff, 'fovConfidenceFalloff')
  assertUnit(config.reportTrustFactor, 'reportTrustFactor')
  assertUnit(config.maxReportConfidence, 'maxReportConfidence')
  if (!Number.isInteger(config.rayCount) || config.rayCount < 0 || config.rayCount > 256) {
    throw new RangeError('Sensor rayCount must be an integer within [0, 256]')
  }
  return { ...config, fovRadians: Math.min(TWO_PI, config.fovRadians) }
}

function isFullCircleFov(fovRadians: number): boolean {
  return fovRadians >= TWO_PI - EPSILON
}

export function isPointInFieldOfView(
  origin: Point,
  heading: number,
  target: Point,
  config: SensorConfig,
): boolean {
  const dx = target.x - origin.x
  const dy = target.y - origin.y
  const distance = Math.hypot(dx, dy)
  if (distance > config.range + EPSILON) return false
  if (distance <= config.closeSenseRadius + EPSILON) return true
  if (isFullCircleFov(config.fovRadians)) return true
  if (distance <= EPSILON) return true
  const angleOffset = Math.abs(angleDifference(Math.atan2(dy, dx), heading))
  return angleOffset <= config.fovRadians * 0.5 + EPSILON
}

export function computeObservationConfidence(
  distance: number,
  absAngleOffset: number,
  config: SensorConfig,
): number {
  const rangeRatio = config.range > 0 ? clamp(distance / config.range, 0, 1) : 0
  const base = config.maxSightConfidence - (config.maxSightConfidence - config.minSightConfidence) * rangeRatio
  let fovFactor = 1
  if (!isFullCircleFov(config.fovRadians) && config.fovConfidenceFalloff > 0) {
    const halfFov = config.fovRadians * 0.5
    const angleRatio = halfFov > 0 ? clamp(absAngleOffset / halfFov, 0, 1) : 0
    fovFactor = 1 - config.fovConfidenceFalloff * angleRatio
  }
  return clamp(base * fovFactor, 0, 1)
}

export function createSightObservation(
  subject: AgentId | ObjectId,
  position: Point,
  tick: number,
  confidence: number,
): Observation {
  if (!Number.isInteger(tick) || tick < 0) throw new RangeError('Observation tick must be a non-negative integer')
  return {
    subject,
    position: clonePoint(position),
    tick,
    confidence: clamp(confidence, 0, 1),
    source: { type: 'sight' },
  }
}

export function createReportObservation(
  input: ObservationReportInput,
  observerId: AgentId,
  currentTick: number,
  config: SensorConfig,
): Observation | null {
  if (input.from === observerId) return null
  if (!Number.isInteger(input.tick) || input.tick < 0 || input.tick > currentTick) return null
  if (!Number.isFinite(input.position.x) || !Number.isFinite(input.position.y)) return null
  if (!Number.isFinite(input.confidence) || input.confidence <= 0) return null
  const scaled = clamp(Math.min(config.maxReportConfidence, input.confidence * config.reportTrustFactor), 0, 1)
  if (scaled <= 0) return null
  return {
    subject: input.subject,
    position: clonePoint(input.position),
    tick: input.tick,
    confidence: scaled,
    source: { type: 'report', from: input.from },
  }
}

function nearestPointOnObject(origin: Point, obj: WorldObject): Point {
  return {
    x: clamp(origin.x, obj.position.x, obj.position.x + obj.width),
    y: clamp(origin.y, obj.position.y, obj.position.y + obj.height),
  }
}

/**
 * Generate deterministic sample points on an object's perimeter so large
 * rectangles that partially intersect the FOV cone or have a single occluded
 * corner are still detected accurately without shrinking thin walls.
 */
export function sampleObjectPoints(
  origin: Point,
  heading: number,
  obj: WorldObject,
  config: SensorConfig,
): Point[] {
  const x0 = obj.position.x
  const y0 = obj.position.y
  const x1 = x0 + obj.width
  const y1 = y0 + obj.height
  const mx = x0 + obj.width * 0.5
  const my = y0 + obj.height * 0.5

  const candidates: Point[] = [
    nearestPointOnObject(origin, obj),
    { x: mx, y: my },
    { x: mx, y: y0 },
    { x: mx, y: y1 },
    { x: x0, y: my },
    { x: x1, y: my },
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x0, y: y1 },
    { x: x1, y: y1 },
  ]

  if (!isFullCircleFov(config.fovRadians)) {
    const rayAngles = [heading, heading - config.fovRadians * 0.5, heading + config.fovRadians * 0.5]
    for (const angle of rayAngles) {
      const dirX = Math.cos(angle)
      const dirY = Math.sin(angle)
      const dist = rayRectDistance(origin, dirX, dirY, config.range, obj)
      if (dist !== null) {
        candidates.push({
          x: clamp(origin.x + dirX * dist, x0, x1),
          y: clamp(origin.y + dirY * dist, y0, y1),
        })
      }
    }
  }

  return candidates
}

function findBestVisibleSample(
  origin: Point,
  heading: number,
  obj: WorldObject,
  config: SensorConfig,
  isLineOfSightClear: (from: Point, to: Point, ignoreObjectId?: string) => boolean,
): { point: Point; distance: number; absAngle: number } | null {
  let best: { point: Point; distance: number; absAngle: number } | null = null
  const samples = sampleObjectPoints(origin, heading, obj, config)
  for (const point of samples) {
    if (!isPointInFieldOfView(origin, heading, point, config)) continue
    if (config.occlusionEnabled && !isLineOfSightClear(origin, point, obj.id)) continue
    const dx = point.x - origin.x
    const dy = point.y - origin.y
    const distance = Math.hypot(dx, dy)
    const absAngle = distance <= EPSILON ? 0 : Math.abs(angleDifference(Math.atan2(dy, dx), heading))
    if (
      best === null ||
      distance < best.distance - EPSILON ||
      (Math.abs(distance - best.distance) <= EPSILON &&
        (point.x < best.point.x - EPSILON ||
          (Math.abs(point.x - best.point.x) <= EPSILON && point.y < best.point.y)))
    ) {
      best = { point, distance, absAngle }
    }
  }
  return best
}

function castVisibilityRays(
  origin: Point,
  heading: number,
  config: SensorConfig,
  raycastObstacles: (origin: Point, angle: number, maxDistance: number, ignoreObjectId?: string) => {
    hit: boolean
    distance: number
    point: Point
    objectId: string | null
    hitBoundary: boolean
  },
  width: number,
  height: number,
): VisibilityRay[] {
  if (config.rayCount === 0 || config.range <= 0) return []
  const rays: VisibilityRay[] = []
  const fullCircle = isFullCircleFov(config.fovRadians)
  for (let i = 0; i < config.rayCount; i++) {
    let angle: number
    if (fullCircle) {
      angle = normalizeAngle(heading + (TWO_PI * i) / config.rayCount)
    } else if (config.rayCount === 1) {
      angle = normalizeAngle(heading)
    } else {
      const t = i / (config.rayCount - 1)
      angle = normalizeAngle(heading - config.fovRadians * 0.5 + config.fovRadians * t)
    }
    if (config.occlusionEnabled) {
      const hit = raycastObstacles(origin, angle, config.range)
      rays.push({
        origin: clonePoint(origin),
        end: clonePoint(hit.point),
        angle,
        distance: hit.distance,
        hit: hit.hit,
        hitBoundary: hit.hitBoundary,
        hitObjectId: hit.objectId,
      })
    } else {
      const dirX = Math.cos(angle)
      const dirY = Math.sin(angle)
      let dist = config.range
      if (dirX > 1e-15) dist = Math.min(dist, Math.max(0, (width - origin.x) / dirX))
      else if (dirX < -1e-15) dist = Math.min(dist, Math.max(0, -origin.x / dirX))
      if (dirY > 1e-15) dist = Math.min(dist, Math.max(0, (height - origin.y) / dirY))
      else if (dirY < -1e-15) dist = Math.min(dist, Math.max(0, -origin.y / dirY))
      rays.push({
        origin: clonePoint(origin),
        end: {
          x: clamp(origin.x + dirX * dist, 0, width),
          y: clamp(origin.y + dirY * dist, 0, height),
        },
        angle,
        distance: dist,
        hit: false,
        hitBoundary: dist < config.range - EPSILON,
        hitObjectId: null,
      })
    }
  }
  return rays
}

/**
 * Execute one deterministic sensor sweep from the observer's pose against the
 * authoritative world state. Returns detached observations and rays strictly
 * limited by range, FOV, and occlusion.
 */
export function perceiveWorld(
  pose: ObserverPose,
  world: AuthoritativeWorldState,
  tick: number,
  config?: SensorConfig,
): PerceptionFrame {
  if (!Number.isInteger(tick) || tick < 0) throw new RangeError('Perception tick must be a non-negative integer')
  const sensor = validateSensorConfig(config ?? defaultSensorConfig(pose.radius))
  const origin = clonePoint(pose.position)
  const heading = normalizeAngle(pose.heading)
  const queries = createAuthoritativeCollisionQueries(world)

  const objects: PerceivedObject[] = []
  const sortedObjects = [...world.objects].sort((a, b) => byLexicalId(a.id, b.id))
  for (const obj of sortedObjects) {
    const visible = findBestVisibleSample(origin, heading, obj, sensor, queries.isLineOfSightClear)
    if (visible === null) continue
    const subject: ObjectId = `object:${obj.id}`
    const confidence = computeObservationConfidence(visible.distance, visible.absAngle, sensor)
    const observation = createSightObservation(subject, visible.point, tick, confidence)
    objects.push({
      observation,
      object: cloneWorldObject(obj),
      distance: visible.distance,
      samplePoint: clonePoint(visible.point),
    })
  }

  const agents: PerceivedAgent[] = []
  const sortedAgents = [...world.agents].sort((a, b) => byLexicalId(a.id, b.id))
  for (const other of sortedAgents) {
    if (other.id === pose.id) continue
    if (!isPointInFieldOfView(origin, heading, other.position, sensor)) continue
    if (sensor.occlusionEnabled && !queries.isLineOfSightClear(origin, other.position)) continue
    const dx = other.position.x - origin.x
    const dy = other.position.y - origin.y
    const distance = Math.hypot(dx, dy)
    const absAngle = distance <= EPSILON ? 0 : Math.abs(angleDifference(Math.atan2(dy, dx), heading))
    const confidence = computeObservationConfidence(distance, absAngle, sensor)
    const observation = createSightObservation(other.id, other.position, tick, confidence)
    agents.push({ observation, distance })
  }

  objects.sort((a, b) => byLexicalId(a.observation.subject, b.observation.subject))
  agents.sort((a, b) => byLexicalId(a.observation.subject, b.observation.subject))

  const observations: Observation[] = [
    ...objects.map(o => o.observation),
    ...agents.map(a => a.observation),
  ].sort((a, b) => byLexicalId(a.subject, b.subject))

  const rays = castVisibilityRays(origin, heading, sensor, queries.raycastObstacles, world.width, world.height)

  return {
    tick,
    observerId: pose.id,
    origin,
    heading,
    config: sensor,
    objects,
    agents,
    rays,
    observations,
  }
}

/**
 * Bound and deterministically sort observations for decision records.
 */
export function toDecisionObservations(
  observations: readonly Observation[],
  currentTick: number,
  maxCount = DEFAULT_MAX_OBSERVATIONS,
): Observation[] {
  const limit = Math.max(0, Math.floor(maxCount))
  return observations
    .filter(o => o.tick <= currentTick)
    .map(o => ({
      subject: o.subject,
      position: clonePoint(o.position),
      tick: o.tick,
      confidence: clamp(o.confidence, 0, 1),
      source: o.source.type === 'sight' ? { type: 'sight' as const } : { type: 'report' as const, from: o.source.from },
    }))
    .sort((a, b) =>
      b.tick - a.tick ||
      b.confidence - a.confidence ||
      byLexicalId(a.subject, b.subject))
    .slice(0, limit)
}
