import type { AgentId, ObjectId, Observation, WorldObject } from '@traitverse/schema/index'
import type { Point } from '../../physics/movement'

export const CELL_UNKNOWN = 0
export const CELL_FREE = 1
export const CELL_BLOCKED = 2

export type CellState = typeof CELL_UNKNOWN | typeof CELL_FREE | typeof CELL_BLOCKED

export type DecayMode = 'exponential' | 'linear'

export interface BeliefConfig {
  /** Requested exploration grid cell size (may be enlarged to respect maxGridCells). */
  readonly cellSize?: number
  /** Upper bound on total exploration grid cells. */
  readonly maxGridCells: number
  /** Decay curve applied to confidence values over elapsed ticks. */
  readonly decayMode: DecayMode
  /** Half-life in ticks for object beliefs (exponential mode). */
  readonly objectHalfLifeTicks: number
  /** Half-life in ticks for agent beliefs (exponential mode). */
  readonly agentHalfLifeTicks: number
  /** Half-life in ticks for exploration grid cells (exponential mode). */
  readonly cellHalfLifeTicks: number
  /** Half-life in ticks for hypotheses (exponential mode). */
  readonly hypothesisHalfLifeTicks: number
  /** Confidence lost per tick for object beliefs (linear mode). */
  readonly objectLinearDecayPerTick: number
  /** Confidence lost per tick for agent beliefs (linear mode). */
  readonly agentLinearDecayPerTick: number
  /** Confidence lost per tick for exploration grid cells (linear mode). */
  readonly cellLinearDecayPerTick: number
  /** Confidence lost per tick for hypotheses (linear mode). */
  readonly hypothesisLinearDecayPerTick: number
  /** Beliefs below this confidence are forgotten from memory. */
  readonly forgetThreshold: number
  /** Grid cells below this confidence revert to unknown. */
  readonly cellForgetThreshold: number
  /** Minimum confidence required to include a solid obstacle in known geometry. */
  readonly obstacleConfidenceThreshold: number
  /** Minimum confidence required to include a non-solid object in decision queries. */
  readonly objectConfidenceThreshold: number
  /** Multiplicative retention when an expected object is clearly absent in sight. */
  readonly absenceRetentionFactor: number
  /** Multiplicative dampening applied to a prior belief when contradicted by a weaker report. */
  readonly contradictionDampening: number
  /** Position discrepancy beyond which two observations of the same subject conflict. */
  readonly positionConflictTolerance: number
  /** Maximum ticks a direct sight belief outranks an incoming report from an earlier tick. */
  readonly sightPriorityTicks: number
  /** Maximum number of tracked object beliefs. */
  readonly maxObjectBeliefs: number
  /** Maximum number of tracked agent beliefs. */
  readonly maxAgentBeliefs: number
  /** Maximum number of retained hypotheses. */
  readonly maxHypotheses: number
  /** Maximum number of recent geometry changes retained on the belief state. */
  readonly maxRecentChanges: number
}

export interface ExplorationGrid {
  readonly width: number
  readonly height: number
  readonly cellSize: number
  readonly cols: number
  readonly rows: number
  readonly states: Uint8Array
  readonly confidences: Float64Array
  readonly lastSeenTicks: Int32Array
}

export type BeliefStatus = 'active' | 'decayed' | 'contradicted' | 'removed'

export interface ObjectBeliefEntry {
  readonly subject: ObjectId
  observation: Observation
  object: WorldObject
  readonly firstSeenTick: number
  lastSeenTick: number
  lastUpdateTick: number
  lastDecayTick: number
  confidence: number
  observationCount: number
  contradictionCount: number
  status: BeliefStatus
}

export interface AgentBeliefEntry {
  readonly subject: AgentId
  observation: Observation
  readonly firstSeenTick: number
  lastSeenTick: number
  lastUpdateTick: number
  lastDecayTick: number
  confidence: number
  observationCount: number
  contradictionCount: number
  status: BeliefStatus
}

export type HypothesisKind =
  | 'missingObject'
  | 'changedState'
  | 'unexpectedObstacle'
  | 'unseenPassage'
  | 'conflictingReport'
  | 'movedAgent'

export type HypothesisSource = 'sight' | 'report' | 'contact' | 'absence'

export interface BeliefHypothesis {
  readonly id: string
  readonly kind: HypothesisKind
  readonly subject: ObjectId | AgentId | null
  position: Point
  readonly createdTick: number
  lastUpdatedTick: number
  lastDecayTick: number
  confidence: number
  evidenceCount: number
  readonly source: HypothesisSource
  detail: string
  resolved: boolean
}

export interface GeometryChange {
  readonly kind: 'objectAdded' | 'objectChanged' | 'objectRemoved' | 'contactBlocked' | 'cellCleared'
  readonly subject: ObjectId | null
  readonly bounds: {
    readonly position: Point
    readonly width: number
    readonly height: number
  }
  readonly tick: number
  readonly solid: boolean
}

export interface Frontier {
  readonly id: string
  readonly centroid: Point
  readonly cellCount: number
  readonly distance: number
  readonly score: number
  readonly reachable: boolean
  readonly bounds: {
    readonly minX: number
    readonly minY: number
    readonly maxX: number
    readonly maxY: number
  }
}

export interface FrontierOptions {
  /** Required agent radius clearance when snapping cluster target point. */
  readonly clearance?: number
  /** Minimum cluster size in cells. */
  readonly minCells?: number
  /** Maximum number of frontier clusters to return. */
  readonly maxResults?: number
  /** Weight balancing cluster size gain against travel distance. */
  readonly sizeWeight?: number
  /** Exclude clusters that have no cell center with sufficient clearance. */
  readonly requireReachable?: boolean
}

/**
 * Detached read-only snapshot of an agent's believed geometry.
 * Contains strictly observed/reported geometry and never references
 * authoritative world state or hidden objectives.
 */
export interface KnownGeometry {
  readonly width: number
  readonly height: number
  readonly cellSize: number
  readonly cols: number
  readonly rows: number
  readonly geometryRevision: number
  readonly solidObstacles: readonly WorldObject[]
  readonly objects: readonly WorldObject[]
  readonly cells: readonly CellState[]
  readonly obstacleConfidenceThreshold: number
}

export interface BeliefIntegrationResult {
  readonly geometryRevisionChanged: boolean
  readonly changes: readonly GeometryChange[]
  readonly newHypotheses: readonly BeliefHypothesis[]
  readonly contradictionCount: number
  readonly updatedSubjects: readonly (ObjectId | AgentId)[]
  readonly removedSubjects: readonly (ObjectId | AgentId)[]
}

export interface BeliefState {
  readonly agentId: AgentId
  readonly width: number
  readonly height: number
  readonly config: BeliefConfig
  readonly grid: ExplorationGrid
  readonly objects: Map<ObjectId, ObjectBeliefEntry>
  readonly agents: Map<AgentId, AgentBeliefEntry>
  readonly hypotheses: Map<string, BeliefHypothesis>
  geometryRevision: number
  lastUpdateTick: number
  nextHypothesisSeq: number
  recentChanges: GeometryChange[]
}

export interface SerializedBeliefState {
  readonly agentId: AgentId
  readonly width: number
  readonly height: number
  readonly config: BeliefConfig
  readonly grid: {
    readonly cellSize: number
    readonly cols: number
    readonly rows: number
    readonly states: number[]
    readonly confidences: number[]
    readonly lastSeenTicks: number[]
  }
  readonly objects: ObjectBeliefEntry[]
  readonly agents: AgentBeliefEntry[]
  readonly hypotheses: BeliefHypothesis[]
  readonly geometryRevision: number
  readonly lastUpdateTick: number
  readonly nextHypothesisSeq: number
  readonly recentChanges: GeometryChange[]
}
