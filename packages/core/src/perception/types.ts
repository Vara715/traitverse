import type { AgentId, ObjectId, Observation, WorldObject } from '@traitverse/schema/index'
import type { Circle, Point } from '../physics/movement'

export const TWO_PI = Math.PI * 2
export const DEFAULT_MAX_OBSERVATIONS = 64

/**
 * Authoritative world view passed strictly to physics and sensor simulation.
 * Decision makers and pathfinders must never receive this interface directly.
 */
export interface AuthoritativeWorldState {
  readonly width: number
  readonly height: number
  readonly objects: readonly WorldObject[]
  readonly agents: readonly AuthoritativeAgent[]
}

export interface AuthoritativeAgent extends Circle {
  readonly id: AgentId
}

export interface ObserverPose {
  readonly id: AgentId
  readonly position: Point
  readonly radius: number
  /** Facing direction in radians (0 = +x, PI/2 = +y). */
  readonly heading: number
}

export interface SensorConfig {
  /** Maximum sensing distance in world units (>= 0). */
  readonly range: number
  /** Full field-of-view cone angle in radians, in (0, 2*PI]. */
  readonly fovRadians: number
  /** Whether active solid obstacles occlude line of sight. */
  readonly occlusionEnabled: boolean
  /** Optional omnidirectional close-range awareness radius (>= 0). */
  readonly closeSenseRadius: number
  /** Base confidence for direct sight at distance 0, in [0, 1]. */
  readonly maxSightConfidence: number
  /** Confidence floor for direct sight at max range, in [0, 1]. */
  readonly minSightConfidence: number
  /** Fractional confidence drop at the edge of a directional FOV cone, in [0, 1]. */
  readonly fovConfidenceFalloff: number
  /** Multiplier applied to confidence of incoming report observations, in [0, 1]. */
  readonly reportTrustFactor: number
  /** Maximum confidence allowed for a report observation, in [0, 1]. */
  readonly maxReportConfidence: number
  /** Number of visibility rays sampled across the FOV for free-space discovery. */
  readonly rayCount: number
}

export interface RaycastHit {
  readonly hit: boolean
  readonly distance: number
  readonly point: Point
  readonly objectId: string | null
  readonly hitBoundary: boolean
}

export interface AuthoritativeContact {
  readonly colliding: boolean
  readonly outOfBounds: boolean
  readonly objectIds: readonly string[]
  readonly agentIds: readonly AgentId[]
}

/**
 * Authoritative collision and line-of-sight query surface.
 * Restricted to simulation physics and sensor evaluation; never hand directly
 * to belief stores, pathfinders, or decision hooks.
 */
export interface AuthoritativeCollisionQueries {
  readonly isPositionClear: (position: Point, radius: number, ignoreAgentId?: AgentId) => boolean
  readonly isSegmentClear: (from: Point, to: Point, radius: number, ignoreAgentId?: AgentId) => boolean
  readonly isLineOfSightClear: (from: Point, to: Point, ignoreObjectId?: string) => boolean
  readonly raycastObstacles: (origin: Point, angle: number, maxDistance: number, ignoreObjectId?: string) => RaycastHit
  readonly checkContact: (position: Point, radius: number, ignoreAgentId?: AgentId) => AuthoritativeContact
}

export interface PerceivedObject {
  readonly observation: Observation
  readonly object: WorldObject
  readonly distance: number
  readonly samplePoint: Point
}

export interface PerceivedAgent {
  readonly observation: Observation
  readonly distance: number
}

export interface VisibilityRay {
  readonly origin: Point
  readonly end: Point
  readonly angle: number
  readonly distance: number
  readonly hit: boolean
  readonly hitBoundary: boolean
  readonly hitObjectId: string | null
}

/**
 * Detached output produced by a single sensor sweep for one observer.
 * Contains only subjects that passed range, field-of-view, and occlusion tests.
 */
export interface PerceptionFrame {
  readonly tick: number
  readonly observerId: AgentId
  readonly origin: Point
  readonly heading: number
  readonly config: SensorConfig
  readonly objects: readonly PerceivedObject[]
  readonly agents: readonly PerceivedAgent[]
  readonly rays: readonly VisibilityRay[]
  readonly observations: readonly Observation[]
}

export interface ObservationReportInput {
  readonly from: AgentId
  readonly subject: AgentId | ObjectId
  readonly position: Point
  readonly tick: number
  readonly confidence: number
  readonly object?: WorldObject
}
