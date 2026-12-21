import type { AgentId, ObjectId, Observation, WorldObject } from '@traitverse/schema/index'
import { clamp, solid } from '../../physics/movement'
import type { Point } from '../../physics/movement'
import {
  byLexicalId,
  clonePoint,
  cloneWorldObject,
  isLineOccludedByObstacles,
} from '../../perception/authoritative'
import {
  createReportObservation,
  isPointInFieldOfView,
  sampleObjectPoints,
  toDecisionObservations,
} from '../../perception/sensor'
import type { ObservationReportInput, PerceptionFrame, SensorConfig } from '../../perception/types'
import {
  cellIndex,
  createExplorationGrid,
  discoverFrontiersFromGrid,
  markCircleFree,
  markRectCells,
  rayPassesThroughRect,
  traceRayIntoGrid,
  worldToCell,
} from './grid'
import { CELL_BLOCKED, CELL_FREE, CELL_UNKNOWN } from './types'
import type {
  AgentBeliefEntry,
  BeliefConfig,
  BeliefHypothesis,
  BeliefIntegrationResult,
  BeliefState,
  CellState,
  Frontier,
  FrontierOptions,
  GeometryChange,
  HypothesisKind,
  HypothesisSource,
  KnownGeometry,
  ObjectBeliefEntry,
  SerializedBeliefState,
} from './types'

const EPSILON = 1e-6

export function defaultBeliefConfig(overrides?: Partial<BeliefConfig>): BeliefConfig {
  return {
    maxGridCells: 4096,
    decayMode: 'exponential',
    objectHalfLifeTicks: 300,
    agentHalfLifeTicks: 90,
    cellHalfLifeTicks: 600,
    hypothesisHalfLifeTicks: 180,
    objectLinearDecayPerTick: 1 / 300,
    agentLinearDecayPerTick: 1 / 90,
    cellLinearDecayPerTick: 1 / 600,
    hypothesisLinearDecayPerTick: 1 / 180,
    forgetThreshold: 0.05,
    cellForgetThreshold: 0.1,
    obstacleConfidenceThreshold: 0.5,
    objectConfidenceThreshold: 0.2,
    absenceRetentionFactor: 0.4,
    contradictionDampening: 0.85,
    positionConflictTolerance: 1.0,
    sightPriorityTicks: 18,
    maxObjectBeliefs: 256,
    maxAgentBeliefs: 10,
    maxHypotheses: 64,
    maxRecentChanges: 64,
    ...overrides,
  }
}

export function createBeliefState(
  agentId: AgentId,
  width: number,
  height: number,
  configOverrides?: Partial<BeliefConfig>,
): BeliefState {
  const config = defaultBeliefConfig(configOverrides)
  const grid = createExplorationGrid(width, height, config.cellSize, config.maxGridCells)
  return {
    agentId,
    width,
    height,
    config,
    grid,
    objects: new Map(),
    agents: new Map(),
    hypotheses: new Map(),
    geometryRevision: 0,
    lastUpdateTick: 0,
    nextHypothesisSeq: 1,
    recentChanges: [],
  }
}

function cloneObservation(obs: Observation, confidenceOverride?: number): Observation {
  return {
    subject: obs.subject,
    position: clonePoint(obs.position),
    tick: obs.tick,
    confidence: clamp(confidenceOverride ?? obs.confidence, 0, 1),
    source: obs.source.type === 'sight' ? { type: 'sight' } : { type: 'report', from: obs.source.from },
  }
}

function objectsDiffer(a: WorldObject, b: WorldObject): boolean {
  return (
    a.kind !== b.kind ||
    a.active !== b.active ||
    Math.abs(a.position.x - b.position.x) > EPSILON ||
    Math.abs(a.position.y - b.position.y) > EPSILON ||
    Math.abs(a.width - b.width) > EPSILON ||
    Math.abs(a.height - b.height) > EPSILON
  )
}

function boundsOfObject(obj: WorldObject): GeometryChange['bounds'] {
  return {
    position: clonePoint(obj.position),
    width: obj.width,
    height: obj.height,
  }
}

function pushChange(state: BeliefState, changes: GeometryChange[], change: GeometryChange): void {
  changes.push(change)
  state.recentChanges.push(change)
  if (state.recentChanges.length > state.config.maxRecentChanges) {
    state.recentChanges.splice(0, state.recentChanges.length - state.config.maxRecentChanges)
  }
}

function recordHypothesis(
  state: BeliefState,
  newHypotheses: BeliefHypothesis[],
  kind: HypothesisKind,
  subject: ObjectId | AgentId | null,
  position: Point,
  tick: number,
  confidence: number,
  source: HypothesisSource,
  detail: string,
): BeliefHypothesis {
  // Reuse an active hypothesis matching the same kind & subject so repeated
  // observations accumulate evidence instead of flooding memory.
  for (const existing of state.hypotheses.values()) {
    if (
      !existing.resolved &&
      existing.kind === kind &&
      existing.subject === subject &&
      (subject !== null || Math.hypot(existing.position.x - position.x, existing.position.y - position.y) <= state.grid.cellSize)
    ) {
      existing.position = clonePoint(position)
      existing.lastUpdatedTick = tick
      existing.lastDecayTick = tick
      existing.confidence = clamp(Math.max(existing.confidence, confidence), 0, 1)
      existing.evidenceCount += 1
      existing.detail = detail
      return existing
    }
  }
  const id = `hyp:${kind}:${subject ?? 'world'}:${tick}:${state.nextHypothesisSeq++}`
  const hypothesis: BeliefHypothesis = {
    id,
    kind,
    subject,
    position: clonePoint(position),
    createdTick: tick,
    lastUpdatedTick: tick,
    lastDecayTick: tick,
    confidence: clamp(confidence, 0, 1),
    evidenceCount: 1,
    source,
    detail,
    resolved: false,
  }
  state.hypotheses.set(id, hypothesis)
  newHypotheses.push(hypothesis)
  return hypothesis
}

function resolveHypothesesFor(
  state: BeliefState,
  subject: ObjectId | AgentId | null,
  kinds: readonly HypothesisKind[],
  nearPosition?: Point,
): void {
  for (const hyp of state.hypotheses.values()) {
    if (hyp.resolved) continue
    if (hyp.subject !== subject) continue
    if (!kinds.includes(hyp.kind)) continue
    if (
      nearPosition !== undefined &&
      Math.hypot(hyp.position.x - nearPosition.x, hyp.position.y - nearPosition.y) > state.grid.cellSize * 1.5
    ) {
      continue
    }
    hyp.resolved = true
  }
}

function applyDecayValue(
  current: number,
  deltaTicks: number,
  halfLifeTicks: number,
  linearPerTick: number,
  mode: BeliefConfig['decayMode'],
): number {
  if (deltaTicks <= 0 || current <= 0) return clamp(current, 0, 1)
  if (mode === 'linear') {
    return clamp(current - linearPerTick * deltaTicks, 0, 1)
  }
  if (!Number.isFinite(halfLifeTicks) || halfLifeTicks <= 0) return 0
  return clamp(current * Math.pow(0.5, deltaTicks / halfLifeTicks), 0, 1)
}

function pruneMapBounds<T extends { confidence: number; lastUpdateTick: number }>(
  map: Map<string, T>,
  maxEntries: number,
): string[] {
  if (map.size <= maxEntries) return []
  const entries = [...map.entries()].sort((a, b) =>
    a[1].confidence - b[1].confidence ||
    a[1].lastUpdateTick - b[1].lastUpdateTick ||
    byLexicalId(a[0], b[0]))
  const removeCount = map.size - maxEntries
  const removed: string[] = []
  for (let i = 0; i < removeCount; i++) {
    const item = entries[i]
    if (!item) continue
    map.delete(item[0])
    removed.push(item[0])
  }
  return removed
}

function pruneHypotheses(state: BeliefState): void {
  const maxEntries = Math.max(0, state.config.maxHypotheses)
  for (const [id, hyp] of state.hypotheses.entries()) {
    if (hyp.resolved && hyp.confidence <= state.config.forgetThreshold) {
      state.hypotheses.delete(id)
    }
  }
  if (state.hypotheses.size <= maxEntries) return
  const sorted = [...state.hypotheses.entries()].sort((a, b) =>
    (a[1].resolved === b[1].resolved ? 0 : a[1].resolved ? -1 : 1) ||
    a[1].confidence - b[1].confidence ||
    a[1].lastUpdatedTick - b[1].lastUpdatedTick ||
    byLexicalId(a[0], b[0]))
  const removeCount = state.hypotheses.size - maxEntries
  for (let i = 0; i < removeCount; i++) {
    const item = sorted[i]
    if (item) state.hypotheses.delete(item[0])
  }
}

function reassertSolidObstaclesOnGrid(state: BeliefState, tick: number): void {
  const threshold = state.config.obstacleConfidenceThreshold
  const entries = [...state.objects.values()].sort((a, b) => byLexicalId(a.subject, b.subject))
  for (const entry of entries) {
    if (entry.status === 'removed') continue
    if (entry.confidence < threshold) continue
    if (!solid(entry.object)) continue
    markRectCells(
      state.grid,
      entry.object.position,
      entry.object.width,
      entry.object.height,
      CELL_BLOCKED,
      entry.confidence,
      tick,
    )
  }
}

function clearUnoccupiedRectOnGrid(state: BeliefState, rect: WorldObject, tick: number): void {
  const grid = state.grid
  const minGx = clamp(Math.floor(rect.position.x / grid.cellSize), 0, grid.cols - 1)
  const maxGx = clamp(Math.floor(Math.max(rect.position.x, rect.position.x + rect.width - EPSILON) / grid.cellSize), 0, grid.cols - 1)
  const minGy = clamp(Math.floor(rect.position.y / grid.cellSize), 0, grid.rows - 1)
  const maxGy = clamp(Math.floor(Math.max(rect.position.y, rect.position.y + rect.height - EPSILON) / grid.cellSize), 0, grid.rows - 1)
  for (let gy = minGy; gy <= maxGy; gy++) {
    for (let gx = minGx; gx <= maxGx; gx++) {
      const idx = cellIndex(grid, gx, gy)
      if ((grid.states[idx] ?? CELL_UNKNOWN) === CELL_BLOCKED) {
        grid.states[idx] = CELL_UNKNOWN
        grid.confidences[idx] = 0
        grid.lastSeenTicks[idx] = tick
      }
    }
  }
}

function objectIsClearlyVisibleButMissing(
  entry: ObjectBeliefEntry,
  frame: PerceptionFrame,
  perceivedSolidObstacles: readonly WorldObject[],
): boolean {
  const samplePoints = sampleObjectPoints(frame.origin, frame.heading, entry.object, frame.config)
  for (const point of samplePoints) {
    if (!isPointInFieldOfView(frame.origin, frame.heading, point, frame.config)) continue
    if (frame.config.occlusionEnabled && isLineOccludedByObstacles(frame.origin, point, perceivedSolidObstacles)) {
      continue
    }
    return true
  }
  return false
}

function isPointClearlyVisible(
  point: Point,
  frame: PerceptionFrame,
  perceivedSolidObstacles: readonly WorldObject[],
): boolean {
  if (!isPointInFieldOfView(frame.origin, frame.heading, point, frame.config)) return false
  if (frame.config.occlusionEnabled && isLineOccludedByObstacles(frame.origin, point, perceivedSolidObstacles)) {
    return false
  }
  return true
}

/**
 * Decay all belief confidences deterministically to `tick`. Exponential decay
 * is idempotent across intermediate calls (decay(t1) then decay(t2) == decay(t2)).
 */
export function decayBeliefs(state: BeliefState, tick: number): GeometryChange[] {
  if (!Number.isInteger(tick) || tick < 0) throw new RangeError('Decay tick must be a non-negative integer')
  const { config, grid } = state
  const changes: GeometryChange[] = []
  let geometryChanged = false

  for (const [subject, entry] of state.objects.entries()) {
    const dt = tick - entry.lastDecayTick
    if (dt <= 0) continue
    const wasSolidActive = entry.confidence >= config.obstacleConfidenceThreshold && solid(entry.object)
    entry.confidence = applyDecayValue(
      entry.confidence,
      dt,
      config.objectHalfLifeTicks,
      config.objectLinearDecayPerTick,
      config.decayMode,
    )
    entry.lastDecayTick = tick
    const isSolidActive = entry.confidence >= config.obstacleConfidenceThreshold && solid(entry.object)
    if (wasSolidActive && !isSolidActive) {
      clearUnoccupiedRectOnGrid(state, entry.object, tick)
      geometryChanged = true
      pushChange(state, changes, {
        kind: 'objectRemoved',
        subject,
        bounds: boundsOfObject(entry.object),
        tick,
        solid: true,
      })
    }
    if (entry.confidence < config.forgetThreshold) {
      state.objects.delete(subject)
      clearUnoccupiedRectOnGrid(state, entry.object, tick)
      if (!wasSolidActive && solid(entry.object)) {
        geometryChanged = true
      }
    } else if (entry.confidence < config.objectConfidenceThreshold) {
      entry.status = 'decayed'
    }
  }

  for (const [subject, entry] of state.agents.entries()) {
    const dt = tick - entry.lastDecayTick
    if (dt <= 0) continue
    entry.confidence = applyDecayValue(
      entry.confidence,
      dt,
      config.agentHalfLifeTicks,
      config.agentLinearDecayPerTick,
      config.decayMode,
    )
    entry.lastDecayTick = tick
    if (entry.confidence < config.forgetThreshold) {
      state.agents.delete(subject)
    } else if (entry.confidence < config.objectConfidenceThreshold) {
      entry.status = 'decayed'
    }
  }

  const totalCells = grid.cols * grid.rows
  for (let idx = 0; idx < totalCells; idx++) {
    const cellState = grid.states[idx] ?? CELL_UNKNOWN
    if (cellState === CELL_UNKNOWN) continue
    const lastTick = grid.lastSeenTicks[idx] ?? -1
    if (lastTick < 0 || tick <= lastTick) continue
    const dt = tick - lastTick
    const decayed = applyDecayValue(
      grid.confidences[idx] ?? 0,
      dt,
      config.cellHalfLifeTicks,
      config.cellLinearDecayPerTick,
      config.decayMode,
    )
    grid.confidences[idx] = decayed
    grid.lastSeenTicks[idx] = tick
    if (decayed < config.cellForgetThreshold) {
      grid.states[idx] = CELL_UNKNOWN
      grid.confidences[idx] = 0
      grid.lastSeenTicks[idx] = -1
    }
  }

  for (const [id, hyp] of state.hypotheses.entries()) {
    const dt = tick - hyp.lastDecayTick
    if (dt <= 0) continue
    hyp.confidence = applyDecayValue(
      hyp.confidence,
      dt,
      config.hypothesisHalfLifeTicks,
      config.hypothesisLinearDecayPerTick,
      config.decayMode,
    )
    hyp.lastDecayTick = tick
    if (hyp.confidence < config.forgetThreshold) {
      state.hypotheses.delete(id)
    }
  }

  if (geometryChanged) {
    state.geometryRevision += 1
    reassertSolidObstaclesOnGrid(state, tick)
  }
  if (tick > state.lastUpdateTick) state.lastUpdateTick = tick
  pruneHypotheses(state)
  return changes
}

/**
 * Integrate one direct sensor sweep into an agent's belief state. Updates
 * known geometry, clears visible free space, detects contradictions (state
 * changes, unseen passages, absent objects/agents), and emits hypotheses.
 */
export function integratePerception(
  state: BeliefState,
  frame: PerceptionFrame,
  agentRadius = 0,
): BeliefIntegrationResult {
  const { tick } = frame
  const changes: GeometryChange[] = []
  const newHypotheses: BeliefHypothesis[] = []
  const updatedSubjects: (ObjectId | AgentId)[] = []
  const removedSubjects: (ObjectId | AgentId)[] = []
  let contradictionCount = 0
  let geometryChanged = false

  // First decay prior beliefs up to the observation tick.
  for (const decayChange of decayBeliefs(state, tick)) {
    changes.push(decayChange)
    geometryChanged = true
  }

  const seenObjectIds = new Set(frame.objects.map(o => o.observation.subject as ObjectId))
  const seenAgentIds = new Set(frame.agents.map(a => a.observation.subject as AgentId))
  const perceivedSolidObstacles = frame.objects.map(o => o.object).filter(solid)

  // Step 1: Detect rays that pass strictly through previously believed solid
  // obstacles that are absent from this frame (definitive passage contradiction).
  for (const [subject, entry] of state.objects.entries()) {
    if (seenObjectIds.has(subject)) continue
    if (!solid(entry.object)) continue
    const passedThrough = frame.rays.some(ray => rayPassesThroughRect(ray.origin, ray.end, entry.object))
    if (!passedThrough) continue
    contradictionCount += 1
    entry.contradictionCount += 1
    entry.status = 'contradicted'
    recordHypothesis(
      state,
      newHypotheses,
      'unseenPassage',
      subject,
      {
        x: entry.object.position.x + entry.object.width * 0.5,
        y: entry.object.position.y + entry.object.height * 0.5,
      },
      tick,
      1,
      'sight',
      `Visibility ray passed through believed solid obstacle ${subject}`,
    )
    clearUnoccupiedRectOnGrid(state, entry.object, tick)
    state.objects.delete(subject)
    removedSubjects.push(subject)
    geometryChanged = true
    pushChange(state, changes, {
      kind: 'objectRemoved',
      subject,
      bounds: boundsOfObject(entry.object),
      tick,
      solid: true,
    })
  }

  // Step 2: Check previously believed objects that are clearly in view yet absent.
  for (const [subject, entry] of state.objects.entries()) {
    if (seenObjectIds.has(subject)) continue
    if (!objectIsClearlyVisibleButMissing(entry, frame, perceivedSolidObstacles)) continue
    const wasSolidActive = entry.confidence >= state.config.obstacleConfidenceThreshold && solid(entry.object)
    contradictionCount += 1
    entry.contradictionCount += 1
    entry.confidence = clamp(entry.confidence * state.config.absenceRetentionFactor, 0, 1)
    entry.lastUpdateTick = tick
    entry.lastDecayTick = tick
    entry.status = 'contradicted'
    recordHypothesis(
      state,
      newHypotheses,
      'missingObject',
      subject,
      entry.observation.position,
      tick,
      clamp(1 - entry.confidence, 0.25, 1),
      'absence',
      `Previously observed ${subject} is absent in clear line of sight`,
    )
    const isSolidActive = entry.confidence >= state.config.obstacleConfidenceThreshold && solid(entry.object)
    if (wasSolidActive && !isSolidActive) {
      clearUnoccupiedRectOnGrid(state, entry.object, tick)
      geometryChanged = true
      pushChange(state, changes, {
        kind: 'objectRemoved',
        subject,
        bounds: boundsOfObject(entry.object),
        tick,
        solid: true,
      })
    }
    if (entry.confidence < state.config.forgetThreshold) {
      state.objects.delete(subject)
      removedSubjects.push(subject)
      if (!wasSolidActive) {
        geometryChanged = true
        pushChange(state, changes, {
          kind: 'objectRemoved',
          subject,
          bounds: boundsOfObject(entry.object),
          tick,
          solid: solid(entry.object),
        })
      }
    }
  }

  // Step 3: Trace visibility rays into exploration grid before re-asserting known
  // solid obstacles so newly freed corridors are immediately discovered.
  for (const ray of frame.rays) {
    const rayConf =
      frame.config.range > 0
        ? clamp(
            frame.config.maxSightConfidence -
              (frame.config.maxSightConfidence - frame.config.minSightConfidence) * (ray.distance / frame.config.range),
            0,
            1,
          )
        : frame.config.maxSightConfidence
    const trace = traceRayIntoGrid(state.grid, ray.origin, ray.end, ray.hit, rayConf, tick)
    for (const cleared of trace.traversedBlockedCells) {
      resolveHypothesesFor(state, null, ['unexpectedObstacle'], cleared.point)
    }
    if (ray.hit && trace.hitCellWasFree && ray.hitObjectId !== null) {
      const hitSubject: ObjectId = `object:${ray.hitObjectId}`
      if (!state.objects.has(hitSubject)) {
        contradictionCount += 1
        recordHypothesis(
          state,
          newHypotheses,
          'unexpectedObstacle',
          hitSubject,
          ray.end,
          tick,
          rayConf,
          'sight',
          `Ray hit unexpected obstacle ${hitSubject} inside previously free cell`,
        )
      }
    }
  }

  // Mark the observer's own occupied footprint as definitively free.
  markCircleFree(state.grid, frame.origin, agentRadius, frame.config.maxSightConfidence, tick)

  // Step 4: Integrate directly seen objects. Direct sight supersedes older beliefs.
  for (const perceived of frame.objects) {
    const subject = perceived.observation.subject as ObjectId
    const freshObj = cloneWorldObject(perceived.object)
    const existing = state.objects.get(subject)
    if (!existing) {
      state.objects.set(subject, {
        subject,
        observation: cloneObservation(perceived.observation),
        object: freshObj,
        firstSeenTick: tick,
        lastSeenTick: tick,
        lastUpdateTick: tick,
        lastDecayTick: tick,
        confidence: perceived.observation.confidence,
        observationCount: 1,
        contradictionCount: 0,
        status: 'active',
      })
      updatedSubjects.push(subject)
      geometryChanged = true
      pushChange(state, changes, {
        kind: 'objectAdded',
        subject,
        bounds: boundsOfObject(freshObj),
        tick,
        solid: solid(freshObj),
      })
      resolveHypothesesFor(state, subject, ['missingObject', 'unseenPassage'])
      if (solid(freshObj)) {
        resolveHypothesesFor(state, null, ['unexpectedObstacle'], perceived.samplePoint)
      }
      continue
    }

    const changed = objectsDiffer(existing.object, freshObj)
    const wasSolid = solid(existing.object)
    const isSolid = solid(freshObj)
    const wasAboveThreshold = existing.confidence >= state.config.obstacleConfidenceThreshold
    if (changed) {
      contradictionCount += 1
      existing.contradictionCount += 1
      const detail =
        existing.object.active !== freshObj.active
          ? `Object ${subject} active flag changed from ${String(existing.object.active)} to ${String(freshObj.active)}`
          : `Object ${subject} geometry or kind changed on direct observation`
      recordHypothesis(
        state,
        newHypotheses,
        'changedState',
        subject,
        perceived.samplePoint,
        tick,
        perceived.observation.confidence,
        'sight',
        detail,
      )
      if (wasSolid && !isSolid) {
        clearUnoccupiedRectOnGrid(state, existing.object, tick)
      } else if (
        Math.abs(existing.object.position.x - freshObj.position.x) > EPSILON ||
        Math.abs(existing.object.position.y - freshObj.position.y) > EPSILON ||
        Math.abs(existing.object.width - freshObj.width) > EPSILON ||
        Math.abs(existing.object.height - freshObj.height) > EPSILON
      ) {
        clearUnoccupiedRectOnGrid(state, existing.object, tick)
      }
      geometryChanged = true
      pushChange(state, changes, {
        kind: 'objectChanged',
        subject,
        bounds: boundsOfObject(freshObj),
        tick,
        solid: wasSolid || isSolid,
      })
    } else if (!wasAboveThreshold && isSolid && perceived.observation.confidence >= state.config.obstacleConfidenceThreshold) {
      geometryChanged = true
    }

    existing.observation = cloneObservation(perceived.observation)
    existing.object = freshObj
    existing.lastSeenTick = tick
    existing.lastUpdateTick = tick
    existing.lastDecayTick = tick
    existing.confidence = perceived.observation.confidence
    existing.observationCount += 1
    existing.status = 'active'
    updatedSubjects.push(subject)
    resolveHypothesesFor(state, subject, ['missingObject', 'unseenPassage', 'conflictingReport'])
    if (isSolid) {
      resolveHypothesesFor(state, null, ['unexpectedObstacle'], perceived.samplePoint)
    }
  }

  // Step 5: Re-assert all active solid obstacles on the exploration grid so
  // rays grazing adjacent cells never overwrite thin walls as free.
  reassertSolidObstaclesOnGrid(state, tick)

  // Step 6: Check previously believed agents absent from clear line of sight.
  for (const [subject, entry] of state.agents.entries()) {
    if (seenAgentIds.has(subject)) continue
    if (!isPointClearlyVisible(entry.observation.position, frame, perceivedSolidObstacles)) continue
    contradictionCount += 1
    entry.contradictionCount += 1
    entry.confidence = clamp(entry.confidence * state.config.absenceRetentionFactor, 0, 1)
    entry.lastUpdateTick = tick
    entry.lastDecayTick = tick
    entry.status = 'contradicted'
    recordHypothesis(
      state,
      newHypotheses,
      'movedAgent',
      subject,
      entry.observation.position,
      tick,
      clamp(1 - entry.confidence, 0.25, 1),
      'absence',
      `Agent ${subject} is no longer at previously observed position`,
    )
    if (entry.confidence < state.config.forgetThreshold) {
      state.agents.delete(subject)
      removedSubjects.push(subject)
    }
  }

  // Step 7: Integrate directly seen agents.
  for (const perceived of frame.agents) {
    const subject = perceived.observation.subject as AgentId
    if (subject === state.agentId) continue
    const existing = state.agents.get(subject)
    if (!existing) {
      state.agents.set(subject, {
        subject,
        observation: cloneObservation(perceived.observation),
        firstSeenTick: tick,
        lastSeenTick: tick,
        lastUpdateTick: tick,
        lastDecayTick: tick,
        confidence: perceived.observation.confidence,
        observationCount: 1,
        contradictionCount: 0,
        status: 'active',
      })
      updatedSubjects.push(subject)
      continue
    }
    const shift = Math.hypot(
      perceived.observation.position.x - existing.observation.position.x,
      perceived.observation.position.y - existing.observation.position.y,
    )
    if (
      existing.observation.source.type === 'report' &&
      shift > state.config.positionConflictTolerance
    ) {
      contradictionCount += 1
      existing.contradictionCount += 1
      recordHypothesis(
        state,
        newHypotheses,
        'conflictingReport',
        subject,
        perceived.observation.position,
        tick,
        perceived.observation.confidence,
        'sight',
        `Direct sight of ${subject} contradicted prior reported position`,
      )
    }
    existing.observation = cloneObservation(perceived.observation)
    existing.lastSeenTick = tick
    existing.lastUpdateTick = tick
    existing.lastDecayTick = tick
    existing.confidence = perceived.observation.confidence
    existing.observationCount += 1
    existing.status = 'active'
    updatedSubjects.push(subject)
    resolveHypothesesFor(state, subject, ['movedAgent', 'conflictingReport'])
  }

  // Step 8: Enforce memory bounds deterministically.
  const prunedObjects = pruneMapBounds(state.objects as Map<string, ObjectBeliefEntry>, state.config.maxObjectBeliefs)
  for (const id of prunedObjects) removedSubjects.push(id as ObjectId)
  const prunedAgents = pruneMapBounds(state.agents as Map<string, AgentBeliefEntry>, state.config.maxAgentBeliefs)
  for (const id of prunedAgents) removedSubjects.push(id as AgentId)
  pruneHypotheses(state)

  if (geometryChanged) state.geometryRevision += 1
  if (tick > state.lastUpdateTick) state.lastUpdateTick = tick

  return {
    geometryRevisionChanged: geometryChanged,
    changes,
    newHypotheses,
    contradictionCount,
    updatedSubjects,
    removedSubjects,
  }
}

/**
 * Integrate a report observation from another agent. Reports carry lower
 * confidence than direct sight and trigger contradiction handling when they
 * disagree with existing beliefs.
 */
export function integrateReport(
  state: BeliefState,
  input: ObservationReportInput,
  currentTick: number,
  sensorConfig: SensorConfig,
): BeliefIntegrationResult {
  const changes: GeometryChange[] = []
  const newHypotheses: BeliefHypothesis[] = []
  const updatedSubjects: (ObjectId | AgentId)[] = []
  const removedSubjects: (ObjectId | AgentId)[] = []
  let contradictionCount = 0
  let geometryChanged = false

  for (const decayChange of decayBeliefs(state, currentTick)) {
    changes.push(decayChange)
    geometryChanged = true
  }

  const observation = createReportObservation(input, state.agentId, currentTick, sensorConfig)
  if (!observation) {
    if (geometryChanged) state.geometryRevision += 1
    return { geometryRevisionChanged: geometryChanged, changes, newHypotheses, contradictionCount, updatedSubjects, removedSubjects }
  }

  if (observation.subject.startsWith('object:')) {
    const subject = observation.subject as ObjectId
    const existing = state.objects.get(subject)
    const reportedObj = input.object ? cloneWorldObject(input.object) : undefined
    if (!existing) {
      if (reportedObj) {
        state.objects.set(subject, {
          subject,
          observation,
          object: reportedObj,
          firstSeenTick: observation.tick,
          lastSeenTick: observation.tick,
          lastUpdateTick: currentTick,
          lastDecayTick: currentTick,
          confidence: observation.confidence,
          observationCount: 1,
          contradictionCount: 0,
          status: 'active',
        })
        updatedSubjects.push(subject)
        if (solid(reportedObj) && observation.confidence >= state.config.obstacleConfidenceThreshold) {
          geometryChanged = true
          reassertSolidObstaclesOnGrid(state, currentTick)
          pushChange(state, changes, {
            kind: 'objectAdded',
            subject,
            bounds: boundsOfObject(reportedObj),
            tick: currentTick,
            solid: true,
          })
        }
      }
    } else {
      const posShift = Math.hypot(
        observation.position.x - existing.observation.position.x,
        observation.position.y - existing.observation.position.y,
      )
      const geomMismatch = reportedObj !== undefined && objectsDiffer(existing.object, reportedObj)
      const conflicts = posShift > state.config.positionConflictTolerance || geomMismatch
      const recentSight =
        existing.observation.source.type === 'sight' &&
        existing.lastSeenTick >= observation.tick &&
        currentTick - existing.lastSeenTick <= state.config.sightPriorityTicks

      if (conflicts) {
        contradictionCount += 1
        existing.contradictionCount += 1
        recordHypothesis(
          state,
          newHypotheses,
          'conflictingReport',
          subject,
          observation.position,
          currentTick,
          observation.confidence,
          'report',
          `Report from ${input.from} conflicts with current belief about ${subject}`,
        )
      }

      if (recentSight || (observation.tick < existing.lastSeenTick && observation.confidence <= existing.confidence)) {
        if (conflicts) {
          existing.confidence = clamp(existing.confidence * state.config.contradictionDampening, 0, 1)
          existing.lastDecayTick = currentTick
        }
      } else if (observation.confidence > existing.confidence || observation.tick > existing.lastSeenTick) {
        const prevSolid = solid(existing.object)
        existing.observation = observation
        if (reportedObj) {
          if (geomMismatch && prevSolid) clearUnoccupiedRectOnGrid(state, existing.object, currentTick)
          existing.object = reportedObj
          if (geomMismatch) {
            geometryChanged = true
            pushChange(state, changes, {
              kind: 'objectChanged',
              subject,
              bounds: boundsOfObject(reportedObj),
              tick: currentTick,
              solid: prevSolid || solid(reportedObj),
            })
          }
        }
        existing.lastSeenTick = observation.tick
        existing.lastUpdateTick = currentTick
        existing.lastDecayTick = currentTick
        existing.confidence = observation.confidence
        existing.observationCount += 1
        existing.status = conflicts ? 'contradicted' : 'active'
        updatedSubjects.push(subject)
        if (geometryChanged) reassertSolidObstaclesOnGrid(state, currentTick)
      }
    }
  } else {
    const subject = observation.subject as AgentId
    if (subject !== state.agentId) {
      const existing = state.agents.get(subject)
      if (!existing) {
        state.agents.set(subject, {
          subject,
          observation,
          firstSeenTick: observation.tick,
          lastSeenTick: observation.tick,
          lastUpdateTick: currentTick,
          lastDecayTick: currentTick,
          confidence: observation.confidence,
          observationCount: 1,
          contradictionCount: 0,
          status: 'active',
        })
        updatedSubjects.push(subject)
      } else {
        const shift = Math.hypot(
          observation.position.x - existing.observation.position.x,
          observation.position.y - existing.observation.position.y,
        )
        const conflicts = shift > state.config.positionConflictTolerance
        const recentSight =
          existing.observation.source.type === 'sight' &&
          existing.lastSeenTick >= observation.tick &&
          currentTick - existing.lastSeenTick <= state.config.sightPriorityTicks
        if (conflicts) {
          contradictionCount += 1
          existing.contradictionCount += 1
          recordHypothesis(
            state,
            newHypotheses,
            'conflictingReport',
            subject,
            observation.position,
            currentTick,
            observation.confidence,
            'report',
            `Report from ${input.from} conflicts with current belief about ${subject}`,
          )
        }
        if (recentSight || (observation.tick < existing.lastSeenTick && observation.confidence <= existing.confidence)) {
          if (conflicts) {
            existing.confidence = clamp(existing.confidence * state.config.contradictionDampening, 0, 1)
            existing.lastDecayTick = currentTick
          }
        } else if (observation.confidence > existing.confidence || observation.tick > existing.lastSeenTick) {
          existing.observation = observation
          existing.lastSeenTick = observation.tick
          existing.lastUpdateTick = currentTick
          existing.lastDecayTick = currentTick
          existing.confidence = observation.confidence
          existing.observationCount += 1
          existing.status = conflicts ? 'contradicted' : 'active'
          updatedSubjects.push(subject)
        }
      }
    }
  }

  pruneMapBounds(state.objects as Map<string, ObjectBeliefEntry>, state.config.maxObjectBeliefs)
  pruneMapBounds(state.agents as Map<string, AgentBeliefEntry>, state.config.maxAgentBeliefs)
  pruneHypotheses(state)
  if (geometryChanged) state.geometryRevision += 1
  if (currentTick > state.lastUpdateTick) state.lastUpdateTick = currentTick

  return { geometryRevisionChanged: geometryChanged, changes, newHypotheses, contradictionCount, updatedSubjects, removedSubjects }
}

/**
 * Record a strictly local contact hypothesis when movement stalls against an
 * unseen obstacle. Never reads or stores hidden object IDs or geometry.
 */
export function recordContactHypothesis(
  state: BeliefState,
  contactPoint: Point,
  tick: number,
  confidence = 0.75,
): { hypothesis: BeliefHypothesis; change: GeometryChange } {
  const newHypotheses: BeliefHypothesis[] = []
  const changes: GeometryChange[] = []
  const clamped: Point = {
    x: clamp(contactPoint.x, 0, state.width),
    y: clamp(contactPoint.y, 0, state.height),
  }
  const cell = worldToCell(state.grid, clamped)
  const idx = cellIndex(state.grid, cell.gx, cell.gy)
  state.grid.states[idx] = CELL_BLOCKED
  state.grid.confidences[idx] = clamp(confidence, 0, 1)
  state.grid.lastSeenTicks[idx] = tick
  const hypothesis = recordHypothesis(
    state,
    newHypotheses,
    'unexpectedObstacle',
    null,
    clamped,
    tick,
    confidence,
    'contact',
    'Movement blocked at local contact point without known obstacle',
  )
  const change: GeometryChange = {
    kind: 'contactBlocked',
    subject: null,
    bounds: {
      position: { x: cell.gx * state.grid.cellSize, y: cell.gy * state.grid.cellSize },
      width: state.grid.cellSize,
      height: state.grid.cellSize,
    },
    tick,
    solid: true,
  }
  pushChange(state, changes, change)
  state.geometryRevision += 1
  if (tick > state.lastUpdateTick) state.lastUpdateTick = tick
  pruneHypotheses(state)
  return { hypothesis, change }
}

/**
 * Remove a known object belief (e.g. when a caller explicitly invalidates a
 * deleted object ID). Never inserts unseen objects into belief memory.
 */
export function forgetObjectBelief(state: BeliefState, objectId: ObjectId, tick: number): boolean {
  const existing = state.objects.get(objectId)
  if (!existing) return false
  const wasSolid = solid(existing.object)
  state.objects.delete(objectId)
  if (wasSolid) {
    clearUnoccupiedRectOnGrid(state, existing.object, tick)
    reassertSolidObstaclesOnGrid(state, tick)
    state.geometryRevision += 1
    pushChange(state, [], {
      kind: 'objectRemoved',
      subject: objectId,
      bounds: boundsOfObject(existing.object),
      tick,
      solid: true,
    })
  }
  return true
}

export function getKnownObstacles(state: BeliefState, minConfidence?: number): WorldObject[] {
  const threshold = minConfidence ?? state.config.obstacleConfidenceThreshold
  return [...state.objects.values()]
    .filter(e => e.status !== 'removed' && e.confidence >= threshold && solid(e.object))
    .map(e => cloneWorldObject(e.object))
    .sort((a, b) => byLexicalId(a.id, b.id))
}

export function getKnownObjects(state: BeliefState, minConfidence?: number): WorldObject[] {
  const threshold = minConfidence ?? state.config.objectConfidenceThreshold
  return [...state.objects.values()]
    .filter(e => e.status !== 'removed' && e.confidence >= threshold)
    .map(e => cloneWorldObject(e.object))
    .sort((a, b) => byLexicalId(a.id, b.id))
}

export function getKnownGeometry(state: BeliefState, minConfidence?: number): KnownGeometry {
  const obstacleThreshold = minConfidence ?? state.config.obstacleConfidenceThreshold
  const solidObstacles = getKnownObstacles(state, obstacleThreshold)
  const objects = getKnownObjects(state, Math.min(obstacleThreshold, state.config.objectConfidenceThreshold))
  const cells: CellState[] = []
  for (let i = 0; i < state.grid.states.length; i++) {
    const raw = state.grid.states[i] ?? CELL_UNKNOWN
    cells.push(raw === CELL_FREE ? CELL_FREE : raw === CELL_BLOCKED ? CELL_BLOCKED : CELL_UNKNOWN)
  }
  return {
    width: state.width,
    height: state.height,
    cellSize: state.grid.cellSize,
    cols: state.grid.cols,
    rows: state.grid.rows,
    geometryRevision: state.geometryRevision,
    solidObstacles,
    objects,
    cells,
    obstacleConfidenceThreshold: obstacleThreshold,
  }
}

export function getDecisionObservations(
  state: BeliefState,
  currentTick: number,
  maxCount?: number,
): Observation[] {
  const observations: Observation[] = []
  for (const entry of state.objects.values()) {
    if (entry.status === 'removed' || entry.confidence < state.config.forgetThreshold) continue
    observations.push(cloneObservation(entry.observation, entry.confidence))
  }
  for (const entry of state.agents.values()) {
    if (entry.status === 'removed' || entry.confidence < state.config.forgetThreshold) continue
    observations.push(cloneObservation(entry.observation, entry.confidence))
  }
  return toDecisionObservations(observations, currentTick, maxCount)
}

export function getActiveHypotheses(state: BeliefState, includeResolved = false): BeliefHypothesis[] {
  return [...state.hypotheses.values()]
    .filter(h => includeResolved || !h.resolved)
    .map(h => ({ ...h, position: clonePoint(h.position) }))
    .sort((a, b) =>
      b.lastUpdatedTick - a.lastUpdatedTick ||
      b.confidence - a.confidence ||
      byLexicalId(a.id, b.id))
}

export function discoverFrontiers(
  state: BeliefState,
  fromPosition: Point,
  options?: FrontierOptions,
): Frontier[] {
  const solidObstacles = getKnownObstacles(state)
  return discoverFrontiersFromGrid(
    state.grid,
    solidObstacles,
    fromPosition,
    state.config.cellForgetThreshold,
    options,
  )
}

export function serializeBeliefState(state: BeliefState): SerializedBeliefState {
  const objects = [...state.objects.values()]
    .sort((a, b) => byLexicalId(a.subject, b.subject))
    .map(e => ({
      ...e,
      observation: cloneObservation(e.observation),
      object: cloneWorldObject(e.object),
    }))
  const agents = [...state.agents.values()]
    .sort((a, b) => byLexicalId(a.subject, b.subject))
    .map(e => ({
      ...e,
      observation: cloneObservation(e.observation),
    }))
  const hypotheses = [...state.hypotheses.values()]
    .sort((a, b) => byLexicalId(a.id, b.id))
    .map(h => ({ ...h, position: clonePoint(h.position) }))
  return {
    agentId: state.agentId,
    width: state.width,
    height: state.height,
    config: { ...state.config },
    grid: {
      cellSize: state.grid.cellSize,
      cols: state.grid.cols,
      rows: state.grid.rows,
      states: Array.from(state.grid.states),
      confidences: Array.from(state.grid.confidences),
      lastSeenTicks: Array.from(state.grid.lastSeenTicks),
    },
    objects,
    agents,
    hypotheses,
    geometryRevision: state.geometryRevision,
    lastUpdateTick: state.lastUpdateTick,
    nextHypothesisSeq: state.nextHypothesisSeq,
    recentChanges: state.recentChanges.map(c => ({
      ...c,
      bounds: { position: clonePoint(c.bounds.position), width: c.bounds.width, height: c.bounds.height },
    })),
  }
}

export function restoreBeliefState(data: SerializedBeliefState): BeliefState {
  const count = data.grid.cols * data.grid.rows
  if (
    data.grid.states.length !== count ||
    data.grid.confidences.length !== count ||
    data.grid.lastSeenTicks.length !== count
  ) {
    throw new Error('Serialized belief grid dimensions do not match array lengths')
  }
  const states = Uint8Array.from(data.grid.states)
  const confidences = Float64Array.from(data.grid.confidences)
  const lastSeenTicks = Int32Array.from(data.grid.lastSeenTicks)
  const objects = new Map<ObjectId, ObjectBeliefEntry>()
  for (const entry of data.objects) {
    objects.set(entry.subject, {
      ...entry,
      observation: cloneObservation(entry.observation),
      object: cloneWorldObject(entry.object),
    })
  }
  const agents = new Map<AgentId, AgentBeliefEntry>()
  for (const entry of data.agents) {
    agents.set(entry.subject, {
      ...entry,
      observation: cloneObservation(entry.observation),
    })
  }
  const hypotheses = new Map<string, BeliefHypothesis>()
  for (const hyp of data.hypotheses) {
    hypotheses.set(hyp.id, { ...hyp, position: clonePoint(hyp.position) })
  }
  return {
    agentId: data.agentId,
    width: data.width,
    height: data.height,
    config: { ...data.config },
    grid: {
      width: data.width,
      height: data.height,
      cellSize: data.grid.cellSize,
      cols: data.grid.cols,
      rows: data.grid.rows,
      states,
      confidences,
      lastSeenTicks,
    },
    objects,
    agents,
    hypotheses,
    geometryRevision: data.geometryRevision,
    lastUpdateTick: data.lastUpdateTick,
    nextHypothesisSeq: data.nextHypothesisSeq,
    recentChanges: data.recentChanges.map(c => ({
      ...c,
      bounds: { position: clonePoint(c.bounds.position), width: c.bounds.width, height: c.bounds.height },
    })),
  }
}
