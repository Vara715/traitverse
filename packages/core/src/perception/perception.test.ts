import type { AgentId, WorldObject } from '@traitverse/schema/index'
import {
  angleDifference,
  createAuthoritativeCollisionQueries,
  createReportObservation,
  defaultSensorConfig,
  headingFromVelocity,
  isPointInFieldOfView,
  normalizeAngle,
  perceiveWorld,
  toDecisionObservations,
  validateSensorConfig,
} from './index'
import type { AuthoritativeWorldState, SensorConfig } from './index'

// Keep Vitest's Node ambient types out of the ES2022-only core project.
const testRunner = 'vitest'
const { describe, expect, it } = await import(testRunner)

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

const adaId: AgentId = 'agent:ada'
const solId: AgentId = 'agent:sol'

describe('perception sensor and authoritative queries', () => {
  it('enforces configurable range, directional FOV, wraparound angles, and closeSenseRadius', () => {
    const config: SensorConfig = {
      ...defaultSensorConfig(0.5),
      range: 10,
      fovRadians: Math.PI / 2,
      closeSenseRadius: 1.5,
      minSightConfidence: 0.4,
      maxSightConfidence: 1,
      fovConfidenceFalloff: 0.2,
    }
    expect(isPointInFieldOfView({ x: 5, y: 5 }, 0, { x: 14, y: 5 }, config)).toBe(true)
    expect(isPointInFieldOfView({ x: 5, y: 5 }, 0, { x: 16, y: 5 }, config)).toBe(false)
    expect(isPointInFieldOfView({ x: 5, y: 5 }, 0, { x: 5, y: 10 }, config)).toBe(false)
    // Close omnidirectional sense detects nearby points even behind heading.
    expect(isPointInFieldOfView({ x: 5, y: 5 }, 0, { x: 4, y: 5 }, config)).toBe(true)
    // Angle wraparound near +-PI.
    expect(isPointInFieldOfView({ x: 5, y: 5 }, Math.PI - 0.1, { x: 1, y: 4.5 }, config)).toBe(true)
    expect(Math.abs(angleDifference(-Math.PI + 0.1, Math.PI - 0.1))).toBeCloseTo(0.2)
    expect(normalizeAngle(Math.PI * 3)).toBeCloseTo(Math.PI)
    expect(headingFromVelocity({ x: 0, y: 0 }, 1.2)).toBeCloseTo(1.2)
    expect(headingFromVelocity({ x: 0, y: 2 }, 0)).toBeCloseTo(Math.PI / 2)
    expect(() => validateSensorConfig({ ...config, fovRadians: 0 })).toThrow(RangeError)
    expect(() => validateSensorConfig({ ...config, range: -1 })).toThrow(RangeError)
    expect(() => validateSensorConfig({ ...config, minSightConfidence: 0.9, maxSightConfidence: 0.5 })).toThrow(RangeError)
  })

  it('occludes objects and agents behind thin walls while keeping sight observations detached and deterministic', () => {
    const thinWall = makeObj('panel', 'wall', 10, 2, 0.001, 12, true)
    const hiddenGoal = makeObj('exit', 'goal', 15, 7, 2, 2, true)
    const openGoal = makeObj('side', 'goal', 8, 1, 2, 2, true)
    const world: AuthoritativeWorldState = {
      width: 30,
      height: 16,
      objects: [thinWall, hiddenGoal, openGoal],
      agents: [
        { id: adaId, position: { x: 3, y: 8 }, radius: 0.5 },
        { id: solId, position: { x: 14, y: 8 }, radius: 0.5 },
      ],
    }
    const config: SensorConfig = {
      ...defaultSensorConfig(0.5),
      range: 25,
      fovRadians: Math.PI * 2,
      occlusionEnabled: true,
      rayCount: 24,
      minSightConfidence: 0.5,
      maxSightConfidence: 1,
    }
    const pose = { id: adaId, position: { x: 3, y: 8 }, radius: 0.5, heading: 0 }
    const frameA = perceiveWorld(pose, world, 12, config)
    const frameB = perceiveWorld(pose, world, 12, config)
    expect(frameA).toEqual(frameB)

    const seenIds = frameA.objects.map(o => o.observation.subject)
    expect(seenIds).toContain('object:panel')
    expect(seenIds).toContain('object:side')
    expect(seenIds).not.toContain('object:exit')
    expect(frameA.agents).toHaveLength(0)

    for (const obs of frameA.observations) {
      expect(obs.tick).toBe(12)
      expect(obs.source).toEqual({ type: 'sight' })
      expect(obs.confidence).toBeGreaterThanOrEqual(0.5)
      expect(obs.confidence).toBeLessThanOrEqual(1)
    }

    // Mutating returned object snapshot must not affect authoritative world.
    const seenPanel = frameA.objects.find(o => o.object.id === 'panel')
    if (seenPanel) {
      const mutablePosition: { x: number; y: number } = seenPanel.object.position
      mutablePosition.x = 999
    }
    expect(thinWall.position.x).toBe(10)

    // With occlusion disabled, the hidden goal and agent become visible.
    const unoccluded = perceiveWorld(pose, world, 12, { ...config, occlusionEnabled: false })
    expect(unoccluded.objects.map(o => o.observation.subject)).toContain('object:exit')
    expect(unoccluded.agents.map(a => a.observation.subject)).toContain(solId)
  })

  it('detects partially visible large objects inside narrow FOV cones', () => {
    const longWall = makeObj('north', 'wall', 10, 0, 1, 20, true)
    const world: AuthoritativeWorldState = {
      width: 30,
      height: 30,
      objects: [longWall],
      agents: [{ id: adaId, position: { x: 2, y: 10 }, radius: 0.5 }],
    }
    const config: SensorConfig = {
      ...defaultSensorConfig(0.5),
      range: 15,
      fovRadians: Math.PI / 3,
      rayCount: 16,
    }
    const frame = perceiveWorld({ id: adaId, position: { x: 2, y: 10 }, radius: 0.5, heading: 0.1 }, world, 5, config)
    expect(frame.objects.map(o => o.observation.subject)).toEqual(['object:north'])
    // Facing away from wall hides it.
    const away = perceiveWorld({ id: adaId, position: { x: 2, y: 10 }, radius: 0.5, heading: Math.PI }, world, 5, config)
    expect(away.objects).toHaveLength(0)
  })

  it('creates trust-scaled report observations and rejects invalid or self reports', () => {
    const config = { ...defaultSensorConfig(0.5), reportTrustFactor: 0.7, maxReportConfidence: 0.8 }
    expect(createReportObservation({
      from: adaId,
      subject: 'object:exit',
      position: { x: 10, y: 10 },
      tick: 5,
      confidence: 1,
    }, adaId, 10, config)).toBeNull()
    expect(createReportObservation({
      from: solId,
      subject: 'object:exit',
      position: { x: 10, y: 10 },
      tick: 12,
      confidence: 1,
    }, adaId, 10, config)).toBeNull()
    const report = createReportObservation({
      from: solId,
      subject: 'object:exit',
      position: { x: 10, y: 10 },
      tick: 8,
      confidence: 1,
    }, adaId, 10, config)
    expect(report).toEqual({
      subject: 'object:exit',
      position: { x: 10, y: 10 },
      tick: 8,
      confidence: 0.7,
      source: { type: 'report', from: solId },
    })
    const bounded = toDecisionObservations(report ? [report] : [], 10, 1)
    expect(bounded).toHaveLength(1)
  })

  it('exposes authoritative collision queries separately from observation output', () => {
    const wall = makeObj('wall', 'wall', 10, 4, 0.001, 8, true)
    const queries = createAuthoritativeCollisionQueries({
      width: 24,
      height: 16,
      objects: [wall],
      agents: [
        { id: adaId, position: { x: 2, y: 8 }, radius: 0.5 },
        { id: solId, position: { x: 15, y: 8 }, radius: 0.5 },
      ],
    })
    expect(queries.isPositionClear({ x: 10.1, y: 8 }, 0.5)).toBe(false)
    expect(queries.isSegmentClear({ x: 2, y: 8 }, { x: 14, y: 8 }, 0.5, adaId)).toBe(false)
    expect(queries.isSegmentClear({ x: 2, y: 1 }, { x: 14, y: 1 }, 0.5, adaId)).toBe(true)
    expect(queries.isLineOfSightClear({ x: 2, y: 8 }, { x: 15, y: 8 })).toBe(false)
    const hit = queries.raycastObstacles({ x: 2, y: 8 }, 0, 20)
    expect(hit.hit).toBe(true)
    expect(hit.objectId).toBe('wall')
    expect(hit.distance).toBeCloseTo(8, 6)
    const contact = queries.checkContact({ x: 9.5, y: 8 }, 0.5, adaId)
    expect(contact.colliding).toBe(true)
    expect(contact.objectIds).toEqual(['wall'])
  })
})
