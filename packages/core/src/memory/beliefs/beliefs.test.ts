import type { AgentId, WorldObject } from '@traitverse/schema/index'
import { defaultSensorConfig, perceiveWorld } from '../../perception/index'
import type { AuthoritativeWorldState, SensorConfig } from '../../perception/index'
import {
  CELL_BLOCKED,
  CELL_FREE,
  CELL_UNKNOWN,
  createBeliefState,
  decayBeliefs,
  discoverFrontiers,
  getActiveHypotheses,
  getCellState,
  getDecisionObservations,
  getKnownGeometry,
  getKnownObjects,
  getKnownObstacles,
  integratePerception,
  integrateReport,
  recordContactHypothesis,
  restoreBeliefState,
  serializeBeliefState,
} from './index'

// Keep Vitest's Node ambient types out of the ES2022-only core project.
const testRunner = 'vitest'
const { describe, expect, it } = await import(testRunner)

const adaId: AgentId = 'agent:ada'
const solId: AgentId = 'agent:sol'

function makeObj(
  id: string,
  kind: WorldObject['kind'],
  x: number,
  y: number,
  width: number,
  height: number,
  active = true,
): WorldObject {
  return { id, kind, position: { x, y }, width, height, active, actionIds: [] }
}

describe('per-agent belief memory, frontiers, decay, hypotheses and contradictions', () => {
  it('discovers frontiers strictly between known free space and unknown cells', () => {
    const state = createBeliefState(adaId, 32, 16, { cellSize: 1 })
    const world: AuthoritativeWorldState = {
      width: 32,
      height: 16,
      objects: [],
      agents: [{ id: adaId, position: { x: 4, y: 8 }, radius: 0.5 }],
    }
    const sensor: SensorConfig = {
      ...defaultSensorConfig(0.5),
      range: 8,
      fovRadians: Math.PI / 2,
      rayCount: 24,
    }
    const frame = perceiveWorld({ id: adaId, position: { x: 4, y: 8 }, radius: 0.5, heading: 0 }, world, 1, sensor)
    integratePerception(state, frame, 0.5)

    expect(getCellState(state.grid, 4, 8)).toBe(CELL_FREE)
    expect(getCellState(state.grid, 25, 8)).toBe(CELL_UNKNOWN)
    const frontiers = discoverFrontiers(state, { x: 4, y: 8 }, { clearance: 0.5 })
    expect(frontiers.length).toBeGreaterThan(0)
    expect(frontiers.every(f => f.reachable && f.centroid.x >= 0.5 && f.centroid.x <= 31.5)).toBe(true)
    // Deterministic ordering across repeated calls.
    expect(discoverFrontiers(state, { x: 4, y: 8 }, { clearance: 0.5 })).toEqual(frontiers)
  })

  it('decays confidences idempotently and forgets stale beliefs and grid cells', () => {
    const stateA = createBeliefState(adaId, 24, 16, {
      cellSize: 1,
      decayMode: 'exponential',
      objectHalfLifeTicks: 100,
      agentHalfLifeTicks: 50,
      cellHalfLifeTicks: 100,
      forgetThreshold: 0.1,
      cellForgetThreshold: 0.2,
    })
    const stateB = createBeliefState(adaId, 24, 16, {
      cellSize: 1,
      decayMode: 'exponential',
      objectHalfLifeTicks: 100,
      agentHalfLifeTicks: 50,
      cellHalfLifeTicks: 100,
      forgetThreshold: 0.1,
      cellForgetThreshold: 0.2,
    })
    const wall = makeObj('wall', 'wall', 10, 4, 1, 8, true)
    const world: AuthoritativeWorldState = {
      width: 24,
      height: 16,
      objects: [wall],
      agents: [
        { id: adaId, position: { x: 2, y: 8 }, radius: 0.5 },
        { id: solId, position: { x: 6, y: 8 }, radius: 0.5 },
      ],
    }
    const sensor: SensorConfig = {
      ...defaultSensorConfig(0.5),
      range: 20,
      fovRadians: Math.PI * 2,
      minSightConfidence: 1,
      maxSightConfidence: 1,
      rayCount: 24,
    }
    const frame = perceiveWorld({ id: adaId, position: { x: 2, y: 8 }, radius: 0.5, heading: 0 }, world, 1, sensor)
    integratePerception(stateA, frame, 0.5)
    integratePerception(stateB, frame, 0.5)

    // Incremental decay matches single-jump exponential decay.
    decayBeliefs(stateA, 51)
    decayBeliefs(stateA, 101)
    decayBeliefs(stateB, 101)
    expect(stateA.objects.get('object:wall')?.confidence).toBeCloseTo(0.5, 9)
    expect(stateB.objects.get('object:wall')?.confidence).toBeCloseTo(0.5, 9)
    expect(stateA.agents.get(solId)?.confidence).toBeCloseTo(0.25, 9)

    // Decay past forget threshold drops object, agent, and grid knowledge.
    const changes = decayBeliefs(stateA, 401)
    expect(changes.some(c => c.kind === 'objectRemoved' && c.subject === 'object:wall')).toBe(true)
    expect(getKnownObstacles(stateA)).toHaveLength(0)
    expect(stateA.agents.size).toBe(0)
    expect(getCellState(stateA.grid, 2, 8)).toBe(CELL_UNKNOWN)
  })

  it('handles contradictions from removed walls, toggled gates, unexpected obstacles, and conflicting reports', () => {
    const state = createBeliefState(adaId, 30, 16, {
      cellSize: 1,
      obstacleConfidenceThreshold: 0.5,
      absenceRetentionFactor: 0.4,
      positionConflictTolerance: 1,
    })
    const sensor: SensorConfig = {
      ...defaultSensorConfig(0.5),
      range: 25,
      fovRadians: Math.PI * 2,
      rayCount: 32,
      minSightConfidence: 1,
      maxSightConfidence: 1,
      reportTrustFactor: 0.7,
      maxReportConfidence: 0.85,
    }
    const wall = makeObj('wall', 'wall', 10, 4, 1, 8, true)
    const gate = makeObj('gate', 'gate', 16, 0, 1, 3, true)

    // Initial observation sees wall and closed gate.
    const frame1 = perceiveWorld(
      { id: adaId, position: { x: 2, y: 8 }, radius: 0.5, heading: 0 },
      { width: 30, height: 16, objects: [wall, gate], agents: [{ id: adaId, position: { x: 2, y: 8 }, radius: 0.5 }] },
      1,
      sensor,
    )
    integratePerception(state, frame1, 0.5)
    expect(getKnownObstacles(state).map(o => o.id)).toEqual(['gate', 'wall'])
    const revAfterSeen = state.geometryRevision

    // Wall is removed; ray passes straight through its old rectangle -> unseenPassage contradiction.
    const frame2 = perceiveWorld(
      { id: adaId, position: { x: 2, y: 8 }, radius: 0.5, heading: 0 },
      { width: 30, height: 16, objects: [{ ...gate, active: false }], agents: [{ id: adaId, position: { x: 2, y: 8 }, radius: 0.5 }] },
      10,
      sensor,
    )
    const res2 = integratePerception(state, frame2, 0.5)
    expect(res2.geometryRevisionChanged).toBe(true)
    expect(state.geometryRevision).toBeGreaterThan(revAfterSeen)
    expect(getKnownObstacles(state)).toHaveLength(0)
    const hyps = getActiveHypotheses(state, true)
    expect(hyps.some(h => h.kind === 'unseenPassage' && h.subject === 'object:wall')).toBe(true)
    expect(hyps.some(h => h.kind === 'changedState' && h.subject === 'object:gate')).toBe(true)

    // Gate disappears completely -> missingObject hypothesis & confidence drop below threshold.
    const frame3 = perceiveWorld(
      { id: adaId, position: { x: 2, y: 8 }, radius: 0.5, heading: 0 },
      { width: 30, height: 16, objects: [], agents: [{ id: adaId, position: { x: 2, y: 8 }, radius: 0.5 }] },
      15,
      sensor,
    )
    integratePerception(state, frame3, 0.5)
    expect(getActiveHypotheses(state, true).some(h => h.kind === 'missingObject' && h.subject === 'object:gate')).toBe(true)

    // Unexpected new wall appears inside previously-free space.
    const surpriseWall = makeObj('surprise', 'wall', 7, 5, 1, 6, true)
    const frame4 = perceiveWorld(
      { id: adaId, position: { x: 2, y: 8 }, radius: 0.5, heading: 0 },
      { width: 30, height: 16, objects: [surpriseWall], agents: [{ id: adaId, position: { x: 2, y: 8 }, radius: 0.5 }] },
      20,
      sensor,
    )
    const res4 = integratePerception(state, frame4, 0.5)
    expect(res4.newHypotheses.some(h => h.kind === 'unexpectedObstacle' && h.subject === 'object:surprise')).toBe(true)
    expect(getKnownObstacles(state).map(o => o.id)).toEqual(['surprise'])

    // Stale/conflicting report does not overwrite fresh direct sight of surpriseWall.
    const conflictRes = integrateReport(
      state,
      {
        from: solId,
        subject: 'object:surprise',
        position: { x: 20, y: 12 },
        tick: 19,
        confidence: 1,
        object: { ...surpriseWall, position: { x: 20, y: 12 } },
      },
      21,
      sensor,
    )
    expect(conflictRes.contradictionCount).toBe(1)
    expect(conflictRes.newHypotheses.some(h => h.kind === 'conflictingReport' && h.subject === 'object:surprise')).toBe(true)
    expect(getKnownObstacles(state)[0]?.position.x).toBe(7)
    expect(getDecisionObservations(state, 21).every(o => o.tick <= 21)).toBe(true)
  })

  it('records local contact hypotheses without storing hidden objects and round-trips JSON serialization', () => {
    const state = createBeliefState(adaId, 20, 12, { cellSize: 1 })
    const { hypothesis } = recordContactHypothesis(state, { x: 9.2, y: 6.1 }, 5, 0.8)
    expect(hypothesis.kind).toBe('unexpectedObstacle')
    expect(hypothesis.subject).toBeNull()
    expect(hypothesis.source).toBe('contact')
    expect(getKnownObjects(state)).toHaveLength(0)
    expect(getCellState(state.grid, 9, 6)).toBe(CELL_BLOCKED)

    const json = JSON.parse(JSON.stringify(serializeBeliefState(state)))
    const restored = restoreBeliefState(json)
    expect(serializeBeliefState(restored)).toEqual(serializeBeliefState(state))
    expect(getKnownGeometry(restored)).toEqual(getKnownGeometry(state))
  })
})
