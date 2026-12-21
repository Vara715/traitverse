import type { AgentId, WorldObject } from '@traitverse/schema/index'
import {
  createBeliefState,
  decayBeliefs,
  discoverFrontiers,
  getKnownObjects,
  getKnownObstacles,
  integratePerception,
  recordContactHypothesis,
  serializeBeliefState,
} from '../memory/beliefs/index'
import { defaultSensorConfig, headingFromVelocity, perceiveWorld } from '../perception/index'
import type { AuthoritativeWorldState, SensorConfig } from '../perception/index'
import { distanceToRect, move, solid } from '../physics/movement'
import type { Body } from '../physics/movement'
import {
  checkRouteInvalidation,
  createNavigationMapFromBeliefs,
  createStuckState,
  findPathAStar,
  isSegmentClearOfObstacles,
  planRoute,
  resetStuckState,
  steerAlongRoute,
  updateStuckDetector,
} from './index'
import type { NavigationMap } from './index'

// Keep Vitest's Node ambient types out of the ES2022-only core project.
const testRunner = 'vitest'
const { describe, expect, it } = await import(testRunner)

const adaId: AgentId = 'agent:ada'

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

describe('clearance-aware A*, smoothing, steering, stuck detection and invalidation', () => {
  it('plans deterministic clearance-aware paths around thin walls with collision-checked smoothing', () => {
    const thinWall = makeObj('panel', 'wall', 12, 3, 0.001, 10, true)
    const map: NavigationMap = {
      width: 28,
      height: 16,
      obstacles: [thinWall],
      geometryRevision: 1,
    }
    const routeA = planRoute({ x: 3, y: 8 }, { x: 24, y: 8 }, map, { clearance: 0.6, cellSize: 1 })
    const routeB = planRoute({ x: 3, y: 8 }, { x: 24, y: 8 }, map, { clearance: 0.6, cellSize: 1 })
    expect(routeA).not.toBeNull()
    expect(routeA).toEqual(routeB)
    if (!routeA) return

    // Every smoothed segment must strictly clear the thin wall by clearance radius.
    expect(routeA.waypoints.length).toBeLessThanOrEqual(routeA.rawPath.length)
    let prev = { x: 3, y: 8 }
    for (const wp of routeA.waypoints) {
      expect(isSegmentClearOfObstacles(prev, wp, map.width, map.height, 0.6, [thinWall])).toBe(true)
      prev = wp
    }
    expect(routeA.waypoints[routeA.waypoints.length - 1]).toEqual({ x: 24, y: 8 })
  })

  it('prevents diagonal corner cutting and respects unknown traversal policies', () => {
    const wallA = makeObj('a', 'wall', 4, 4, 2, 2, true)
    const wallB = makeObj('b', 'wall', 6, 6, 2, 2, true)
    const map: NavigationMap = {
      width: 16,
      height: 16,
      obstacles: [wallA, wallB],
      geometryRevision: 0,
    }
    const path = findPathAStar({ x: 7, y: 3 }, { x: 3, y: 7 }, map, {
      clearance: 0.4,
      clearancePenaltyWeight: 0,
      cellSize: 1,
      maxGridCells: 1024,
      maxIterations: 4096,
      allowDiagonal: true,
      tieBreakEpsilon: 1e-9,
      smoothPath: false,
      maxSmoothingIterations: 32,
      unknownTraversalPolicy: 'allow',
      unknownCostMultiplier: 1,
    })
    expect(path).not.toBeNull()
    if (!path) return
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1]
      const b = path[i]
      if (!a || !b) continue
      expect(isSegmentClearOfObstacles(a, b, 16, 16, 0.4, [wallA, wallB])).toBe(true)
    }

    // Avoid mode refuses to route into unknown grid cells.
    const unknownGrid = {
      cellSize: 1,
      cols: 16,
      rows: 16,
      cells: new Uint8Array(16 * 16),
    }
    const restricted = planRoute(
      { x: 2, y: 2 },
      { x: 10, y: 2 },
      { ...map, obstacles: [], knownGrid: unknownGrid },
      { clearance: 0.4, unknownTraversalPolicy: 'avoid' },
    )
    expect(restricted).toBeNull()
  })

  it('never leaks hidden obstacles or hidden objectives into agent beliefs through the pathfinder', () => {
    const occluder = makeObj('pillar', 'wall', 8, 5, 2, 6, true)
    const hiddenWall = makeObj('secret_wall', 'wall', 16, 2, 1, 12, true)
    const hiddenGoal = makeObj('secret_goal', 'goal', 22, 8, 2, 2, true)
    const world: AuthoritativeWorldState = {
      width: 30,
      height: 16,
      objects: [occluder, hiddenWall, hiddenGoal],
      agents: [{ id: adaId, position: { x: 3, y: 8 }, radius: 0.5 }],
    }
    const sensor: SensorConfig = {
      ...defaultSensorConfig(0.5),
      range: 14,
      fovRadians: Math.PI / 2,
      occlusionEnabled: true,
      rayCount: 24,
    }
    const beliefs = createBeliefState(adaId, 30, 16, { cellSize: 1 })
    const frame = perceiveWorld({ id: adaId, position: { x: 3, y: 8 }, radius: 0.5, heading: 0 }, world, 1, sensor)
    integratePerception(beliefs, frame, 0.5)

    // Only the occluder is observed; both secret_wall and secret_goal remain hidden.
    expect(getKnownObjects(beliefs).map(o => o.id)).toEqual(['pillar'])
    const before = JSON.parse(JSON.stringify(serializeBeliefState(beliefs)))

    const navMap = createNavigationMapFromBeliefs(beliefs)
    const route = planRoute({ x: 3, y: 8 }, { x: 22, y: 8 }, navMap, {
      clearance: 0.5,
      unknownTraversalPolicy: 'allow',
    })
    expect(route).not.toBeNull()
    // Pathfinder plans strictly from belief geometry, so it passes through the unknown wall location.
    expect(route?.waypoints.some(wp => wp.x > 16)).toBe(true)
    // Beliefs are completely unchanged after pathfinding.
    expect(JSON.parse(JSON.stringify(serializeBeliefState(beliefs)))).toEqual(before)
    expect(getKnownObjects(beliefs).map(o => o.id)).toEqual(['pillar'])

    // Even recording a contact hypothesis never introduces hidden object IDs or objectives.
    recordContactHypothesis(beliefs, { x: 15.5, y: 8 }, 5)
    expect(getKnownObjects(beliefs).map(o => o.id)).toEqual(['pillar'])
    expect(getKnownObstacles(beliefs).map(o => o.id)).toEqual(['pillar'])
  })

  it('invalidates stale routes on relevant edits and repeated lack of movement while ignoring irrelevant edits', () => {
    const map: NavigationMap = { width: 32, height: 16, obstacles: [], geometryRevision: 0 }
    const route = planRoute(
      { x: 2, y: 8 },
      { x: 24, y: 8 },
      map,
      { clearance: 0.5 },
      { targetObjectId: 'object:exit', createdTick: 1 },
    )
    expect(route).not.toBeNull()
    if (!route) return

    // Irrelevant wall far away does not invalidate.
    const farWall = makeObj('far', 'wall', 20, 0, 2, 2, true)
    expect(checkRouteInvalidation(route, {
      currentPosition: { x: 4, y: 8 },
      edits: [{ type: 'addObject', object: farWall }],
    }).valid).toBe(true)

    // Wall added intersecting the remaining route invalidates it.
    const blockingWall = makeObj('blocker', 'wall', 12, 6, 1, 4, true)
    const blockedCheck = checkRouteInvalidation(route, {
      currentPosition: { x: 4, y: 8 },
      edits: [{ type: 'addObject', object: blockingWall }],
    })
    expect(blockedCheck.valid).toBe(false)
    expect(blockedCheck.reason).toBe('editIntersectsRoute')

    // Wall added behind the agent does not invalidate remaining route.
    const passedRoute = { ...route, waypointIndex: 0 }
    const behindWall = makeObj('behind', 'wall', 0, 6, 1, 4, true)
    expect(checkRouteInvalidation(passedRoute, {
      currentPosition: { x: 10, y: 8 },
      edits: [{ type: 'addObject', object: behindWall }],
    }).valid).toBe(true)

    // Removing the target object invalidates it.
    const targetCheck = checkRouteInvalidation(route, {
      edits: [{ type: 'removeObject', objectId: 'object:exit' }],
    })
    expect(targetCheck.valid).toBe(false)
    expect(targetCheck.reason).toBe('editAffectsTarget')

    // Repeated lack of movement triggers invalidation only after requiredStuckWindows.
    let stuckState = createStuckState(0)
    const cfg = { windowTicks: 10, minExpectedDistance: 1, minDisplacement: 0.4, requiredStuckWindows: 2, cooldownTicks: 2, agentRadius: 0.5 }
    let invalidatedAt = -1
    for (let tick = 1; tick <= 25; tick++) {
      const check = updateStuckDetector(
        stuckState,
        { tick, position: { x: 5, y: 8 }, expectedDistance: 0.2, active: true, intendedTarget: { x: 12, y: 8 } },
        cfg,
      )
      stuckState = check.state
      if (tick === 10) expect(check.shouldInvalidate).toBe(false)
      if (check.shouldInvalidate) {
        invalidatedAt = tick
        expect(check.contactPoint?.x).toBeGreaterThan(5)
        break
      }
    }
    expect(invalidatedAt).toBeGreaterThan(10)

    // Intentionally idle agent never triggers stuck detection.
    const idleCheck = updateStuckDetector(
      createStuckState(0),
      { tick: 30, position: { x: 5, y: 8 }, expectedDistance: 0, active: false },
      cfg,
    )
    expect(idleCheck.stuck).toBe(false)
    expect(idleCheck.shouldInvalidate).toBe(false)
  })

  it('explores an unknown course, discovers obstacles and goal, and navigates observed geometry to completion', () => {
    const divider = makeObj('divider', 'wall', 14, 3, 1, 13, true)
    const goal = makeObj('exit', 'goal', 25, 10, 2, 2, true)
    const authoritativeObjects = [divider, goal]
    const authoritativeWalls = authoritativeObjects.filter(solid)
    const width = 30
    const height = 16
    const body: Body = { position: { x: 3, y: 10 }, velocity: { x: 0, y: 0 }, radius: 0.5 }
    let heading = 0
    const sensor: SensorConfig = {
      ...defaultSensorConfig(body.radius),
      range: 9,
      fovRadians: Math.PI * 0.85,
      occlusionEnabled: true,
      rayCount: 28,
      minSightConfidence: 0.6,
      maxSightConfidence: 1,
    }
    const beliefs = createBeliefState(adaId, width, height, {
      cellSize: 1,
      cellHalfLifeTicks: 10_000,
      objectHalfLifeTicks: 10_000,
    })
    let route = null as ReturnType<typeof planRoute>
    let stuckState = createStuckState(0)
    let reachedGoal = false
    let sawDivider = false
    let sawGoal = false

    for (let tick = 1; tick <= 900; tick++) {
      const world: AuthoritativeWorldState = {
        width,
        height,
        objects: authoritativeObjects,
        agents: [{ id: adaId, position: { ...body.position }, radius: body.radius }],
      }
      const frame = perceiveWorld({ id: adaId, position: body.position, radius: body.radius, heading }, world, tick, sensor)
      const integrated = integratePerception(beliefs, frame, body.radius)
      decayBeliefs(beliefs, tick)

      const knownObstacles = getKnownObstacles(beliefs)
      const knownGoal = getKnownObjects(beliefs).find(o => o.id === 'exit')
      if (knownObstacles.some(o => o.id === 'divider')) sawDivider = true
      if (knownGoal) sawGoal = true

      const navMap = createNavigationMapFromBeliefs(beliefs)
      if (route) {
        const inv = checkRouteInvalidation(route, {
          currentPosition: body.position,
          map: navMap,
          beliefChanges: integrated.changes,
        })
        if (!inv.valid) {
          route = null
          stuckState = resetStuckState(tick)
        } else {
          route = inv.route
        }
      }

      // Switch immediately to the goal once discovered.
      if (knownGoal && route?.targetObjectId !== 'object:exit') {
        const goalCenter = { x: knownGoal.position.x + knownGoal.width * 0.5, y: knownGoal.position.y + knownGoal.height * 0.5 }
        route = planRoute(body.position, goalCenter, navMap, { clearance: body.radius, unknownTraversalPolicy: 'penalize' }, {
          targetObjectId: 'object:exit',
          createdTick: tick,
        })
        stuckState = resetStuckState(tick)
      }

      if (!route || route.status !== 'active') {
        const frontiers = discoverFrontiers(beliefs, body.position, { clearance: body.radius })
        for (const frontier of frontiers) {
          const candidate = planRoute(body.position, frontier.centroid, navMap, {
            clearance: body.radius,
            unknownTraversalPolicy: 'penalize',
          }, { createdTick: tick })
          if (candidate) {
            route = candidate
            stuckState = resetStuckState(tick)
            break
          }
        }
      }

      const prevPos = { ...body.position }
      let targetPoint = null
      if (route && route.status === 'active') {
        const steering = steerAlongRoute(body.position, body.velocity, body.radius, route, {
          worldBounds: { width, height },
          goalArrivalRadius: knownGoal ? 0.8 : 0.75,
        })
        route = steering.route
        targetPoint = steering.targetPoint
      }

      move(body, targetPoint, width, height, authoritativeWalls, [body])
      expect(distanceToRect(body.position, divider)).toBeGreaterThanOrEqual(body.radius - 1e-9)

      const moved = Math.hypot(body.position.x - prevPos.x, body.position.y - prevPos.y)
      if (moved > 1e-4) {
        heading = headingFromVelocity({ x: body.position.x - prevPos.x, y: body.position.y - prevPos.y }, heading)
      } else if (!knownGoal) {
        // Scan heading if waiting for new frontier info.
        heading += 0.2
      }

      const stuckCheck = updateStuckDetector(
        stuckState,
        {
          tick,
          position: body.position,
          expectedDistance: targetPoint ? body.radius * 12 / 30 : 0,
          active: targetPoint !== null,
          intendedTarget: targetPoint,
        },
        { windowTicks: 18, requiredStuckWindows: 2, agentRadius: body.radius },
      )
      stuckState = stuckCheck.state
      if (stuckCheck.shouldInvalidate) {
        if (stuckCheck.contactPoint) recordContactHypothesis(beliefs, stuckCheck.contactPoint, tick)
        route = null
        stuckState = resetStuckState(tick)
      }

      if (distanceToRect(body.position, goal) <= body.radius + 0.1) {
        reachedGoal = true
        break
      }
    }

    expect(sawDivider).toBe(true)
    expect(sawGoal).toBe(true)
    expect(reachedGoal).toBe(true)
  })
})
