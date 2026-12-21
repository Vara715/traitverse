import { getKnownGeometry } from '../memory/beliefs/store'
import type { BeliefState } from '../memory/beliefs/types'
import type { Point } from '../physics/movement'
import { defaultPathfindingConfig, findPathAStar } from './astar'
import { computePolylineLength } from './clearance'
import { smoothPath } from './smoothing'
import type { NavigationMap, PathfindingConfig, PlannedRoute, PlanRouteOptions } from './types'

/**
 * Convert an agent's BeliefState into a detached, read-only NavigationMap.
 * Guarantees that hidden authoritative obstacles and objectives cannot enter
 * the pathfinder.
 */
export function createNavigationMapFromBeliefs(
  beliefs: BeliefState,
  minObstacleConfidence?: number,
): NavigationMap {
  const known = getKnownGeometry(beliefs, minObstacleConfidence)
  return {
    width: known.width,
    height: known.height,
    obstacles: known.solidObstacles,
    geometryRevision: known.geometryRevision,
    knownGrid: {
      cellSize: known.cellSize,
      cols: known.cols,
      rows: known.rows,
      cells: known.cells,
    },
  }
}

/**
 * Plan a deterministic, clearance-aware, optionally smoothed route strictly
 * over belief-derived NavigationMap geometry.
 */
export function planRoute(
  start: Point,
  goal: Point,
  map: NavigationMap,
  config?: Partial<PathfindingConfig> & { readonly clearance: number },
  options?: PlanRouteOptions,
): PlannedRoute | null {
  const resolved = defaultPathfindingConfig(config?.clearance ?? 0.5, config)
  const rawPath = findPathAStar(start, goal, map, resolved)
  if (!rawPath || rawPath.length < 2) return null

  const fullPath = resolved.smoothPath
    ? smoothPath(rawPath, map, resolved.clearance, resolved.unknownTraversalPolicy, resolved.maxSmoothingIterations)
    : rawPath

  const waypoints = fullPath.slice(1).map(p => ({ x: p.x, y: p.y }))
  const rawWaypoints = rawPath.slice(1).map(p => ({ x: p.x, y: p.y }))
  const createdTick = options?.createdTick ?? 0
  const id =
    options?.routeId ??
    `route:${map.geometryRevision}:${createdTick}:${goal.x.toFixed(2)},${goal.y.toFixed(2)}`

  return {
    id,
    waypoints,
    rawPath: rawWaypoints,
    goal: { x: goal.x, y: goal.y },
    targetObjectId: options?.targetObjectId ?? null,
    clearance: resolved.clearance,
    geometryRevision: map.geometryRevision,
    createdTick,
    totalLength: computePolylineLength(fullPath),
    waypointIndex: 0,
    status: 'active',
    invalidatedReason: null,
  }
}
