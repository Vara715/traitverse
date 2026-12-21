import type { ObjectId, WorldObject } from '@traitverse/schema/index'
import type { CellState, GeometryChange } from '../memory/beliefs/types'
import type { Circle, Point } from '../physics/movement'

export type UnknownTraversalPolicy = 'allow' | 'penalize' | 'avoid'

/**
 * Belief-derived read-only navigation map. Contains only geometry believed
 * by the deciding agent — never authoritative world objects or hidden objectives.
 */
export interface NavigationMap {
  readonly width: number
  readonly height: number
  readonly obstacles: readonly WorldObject[]
  readonly geometryRevision: number
  readonly knownGrid?: {
    readonly cellSize: number
    readonly cols: number
    readonly rows: number
    readonly cells: ArrayLike<CellState | number>
  }
}

export interface PathfindingConfig {
  /** Minimum required clearance radius from solid obstacles and world boundaries. */
  readonly clearance: number
  /** Optional desired clearance buffer; edges inside [clearance, preferredClearance] incur a soft cost penalty. */
  readonly preferredClearance?: number
  /** Soft penalty weight for traveling inside [clearance, preferredClearance]. */
  readonly clearancePenaltyWeight: number
  /** Optional grid cell size (auto-scaled if needed to fit maxGridCells). */
  readonly cellSize?: number
  /** Upper bound on A* grid cells. */
  readonly maxGridCells: number
  /** Upper bound on A* node expansions. */
  readonly maxIterations: number
  /** Allow 8-directional grid expansion (with corner-cutting prevented). */
  readonly allowDiagonal: boolean
  /** Floating-point tolerance for deterministic heap tie-breaking. */
  readonly tieBreakEpsilon: number
  /** Apply collision-checked string-pulling smoothing after A*. */
  readonly smoothPath: boolean
  /** Upper bound on smoothing pass iterations. */
  readonly maxSmoothingIterations: number
  /** How A* treats cells marked unknown in knownGrid. */
  readonly unknownTraversalPolicy: UnknownTraversalPolicy
  /** Step cost multiplier for unknown cells when policy is 'penalize'. */
  readonly unknownCostMultiplier: number
}

export type RouteStatus = 'active' | 'completed' | 'invalidated'

export type RouteInvalidationReason =
  | 'geometryRevisionChanged'
  | 'editIntersectsRoute'
  | 'editAffectsTarget'
  | 'editAffectsKnownObstacle'
  | 'obstacleNowBlocksRoute'
  | 'targetChanged'
  | 'stuck'
  | 'outOfBounds'
  | 'completed'

export interface PlannedRoute {
  readonly id: string
  readonly waypoints: readonly Point[]
  readonly rawPath: readonly Point[]
  readonly goal: Point
  readonly targetObjectId: ObjectId | null
  readonly clearance: number
  readonly geometryRevision: number
  readonly createdTick: number
  readonly totalLength: number
  readonly waypointIndex: number
  readonly status: RouteStatus
  readonly invalidatedReason: RouteInvalidationReason | null
}

export interface PlanRouteOptions {
  readonly createdTick?: number
  readonly targetObjectId?: ObjectId | null
  readonly routeId?: string
}

export interface SteeringConfig {
  readonly maxSpeed: number
  readonly maxAcceleration: number
  readonly waypointArrivalRadius: number
  readonly goalArrivalRadius: number
  readonly slowingRadius: number
  readonly separationRadius: number
  readonly separationWeight: number
  readonly worldBounds?: { readonly width: number; readonly height: number }
}

export interface SteeringResult {
  readonly targetPoint: Point | null
  readonly desiredVelocity: Point
  readonly steeringForce: Point
  readonly route: PlannedRoute
  readonly arrived: boolean
}

export interface StuckConfig {
  /** Number of ticks spanned by a movement evaluation window. */
  readonly windowTicks: number
  /** Minimum cumulative expected travel over a window before stuck checks trigger. */
  readonly minExpectedDistance: number
  /** Minimum net displacement over a window to count as progress. */
  readonly minDisplacement: number
  /** Minimum ratio of actual displacement to expected displacement. */
  readonly minProgressRatio: number
  /** Number of consecutive stalled windows required before invalidating a route. */
  readonly requiredStuckWindows: number
  /** Minimum ticks between consecutive invalidation triggers. */
  readonly cooldownTicks: number
  /** Minimum expected distance on a tick to count as intentional movement. */
  readonly minStepExpectedDistance: number
  /** Optional agent radius used to offset a local contact point along heading. */
  readonly agentRadius: number
}

export interface StuckSample {
  readonly tick: number
  readonly position: Point
  readonly expectedDistance: number
}

export interface StuckState {
  readonly samples: readonly StuckSample[]
  readonly consecutiveStuckCount: number
  readonly lastProgressTick: number
  readonly lastInvalidationTick: number | null
  readonly isStuck: boolean
}

export interface StuckCheckInput {
  readonly tick: number
  readonly position: Point
  readonly expectedDistance: number
  readonly active: boolean
  readonly intendedTarget?: Point | null
  readonly intendedVelocity?: Point
}

export interface StuckCheckResult {
  readonly state: StuckState
  readonly stuck: boolean
  readonly shouldInvalidate: boolean
  readonly displacement: number
  readonly expectedDistance: number
  readonly progressRatio: number
  /** Approximate local contact point inferred solely from pose and intent (never hidden world state). */
  readonly contactPoint: Point | null
}

export interface RectBounds {
  readonly position: Point
  readonly width: number
  readonly height: number
}

/**
 * Edit descriptor used strictly to test whether a route is stale. Checking
 * this descriptor never inserts hidden objects into agent belief memory.
 */
export type WorldEditDescriptor =
  | { readonly type: 'addObject'; readonly object: WorldObject }
  | { readonly type: 'removeObject'; readonly objectId: ObjectId; readonly bounds?: RectBounds }
  | { readonly type: 'updateObject'; readonly object: WorldObject; readonly previousBounds?: RectBounds }
  | { readonly type: 'setObjectActive'; readonly objectId: ObjectId; readonly active: boolean; readonly object?: WorldObject }

export interface RouteInvalidationContext {
  readonly currentPosition?: Point
  readonly map?: NavigationMap
  readonly edits?: readonly WorldEditDescriptor[]
  readonly beliefChanges?: readonly GeometryChange[]
  readonly knownObstacleIds?: ReadonlySet<ObjectId>
  readonly stuck?: boolean
  readonly targetPosition?: Point | null
  readonly targetDriftTolerance?: number
  readonly invalidateOnAnyRevisionChange?: boolean
}

export interface RouteInvalidationResult {
  readonly valid: boolean
  readonly reason: RouteInvalidationReason | null
  readonly route: PlannedRoute
}

export type PerceivedNeighbor = Circle
