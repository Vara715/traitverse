import type { ObjectId } from '@traitverse/schema/index'
import type { GeometryChange } from '../memory/beliefs/types'
import { solid } from '../physics/movement'
import type { Point } from '../physics/movement'
import {
  isSegmentClearOfObstacles,
  isStartEscapeSegmentClear,
  segmentIntersectsRectBounds,
  sortSolidObstacles,
} from './clearance'
import type {
  PlannedRoute,
  RectBounds,
  RouteInvalidationContext,
  RouteInvalidationReason,
  RouteInvalidationResult,
  WorldEditDescriptor,
} from './types'

export function invalidateRoute(route: PlannedRoute, reason: RouteInvalidationReason): PlannedRoute {
  return {
    ...route,
    status: 'invalidated',
    invalidatedReason: reason,
  }
}

export function getRemainingSegments(route: PlannedRoute, currentPosition?: Point): [Point, Point][] {
  const segments: [Point, Point][] = []
  if (route.waypoints.length === 0) return segments
  const startIdx = Math.max(0, Math.min(route.waypointIndex, route.waypoints.length - 1))
  let prev = currentPosition ?? (startIdx > 0 ? route.waypoints[startIdx - 1] : route.waypoints[0])
  if (!prev) return segments
  for (let i = startIdx; i < route.waypoints.length; i++) {
    const next = route.waypoints[i]
    if (!next) continue
    segments.push([prev, next])
    prev = next
  }
  return segments
}

function boundsIntersectRemainingRoute(
  route: PlannedRoute,
  bounds: RectBounds,
  currentPosition?: Point,
): boolean {
  const segments = getRemainingSegments(route, currentPosition)
  for (const [a, b] of segments) {
    if (segmentIntersectsRectBounds(a, b, bounds, route.clearance)) return true
  }
  return false
}

export function shouldInvalidateRouteForEdit(
  route: PlannedRoute,
  edit: WorldEditDescriptor,
  currentPosition?: Point,
  knownObstacleIds?: ReadonlySet<ObjectId>,
): RouteInvalidationReason | null {
  switch (edit.type) {
    case 'addObject': {
      const id: ObjectId = `object:${edit.object.id}`
      if (route.targetObjectId === id) return 'editAffectsTarget'
      if (
        solid(edit.object) &&
        boundsIntersectRemainingRoute(
          route,
          { position: edit.object.position, width: edit.object.width, height: edit.object.height },
          currentPosition,
        )
      ) {
        return 'editIntersectsRoute'
      }
      return null
    }
    case 'removeObject': {
      if (route.targetObjectId === edit.objectId) return 'editAffectsTarget'
      if (edit.bounds && boundsIntersectRemainingRoute(route, edit.bounds, currentPosition)) {
        return 'editIntersectsRoute'
      }
      if (knownObstacleIds?.has(edit.objectId)) return 'editAffectsKnownObstacle'
      return null
    }
    case 'updateObject': {
      const id: ObjectId = `object:${edit.object.id}`
      if (route.targetObjectId === id) return 'editAffectsTarget'
      if (
        solid(edit.object) &&
        boundsIntersectRemainingRoute(
          route,
          { position: edit.object.position, width: edit.object.width, height: edit.object.height },
          currentPosition,
        )
      ) {
        return 'editIntersectsRoute'
      }
      if (edit.previousBounds && boundsIntersectRemainingRoute(route, edit.previousBounds, currentPosition)) {
        return 'editIntersectsRoute'
      }
      return null
    }
    case 'setObjectActive': {
      if (route.targetObjectId === edit.objectId) return 'editAffectsTarget'
      if (
        edit.object &&
        boundsIntersectRemainingRoute(
          route,
          { position: edit.object.position, width: edit.object.width, height: edit.object.height },
          currentPosition,
        )
      ) {
        return 'editIntersectsRoute'
      }
      return null
    }
  }
}

export function shouldInvalidateRouteForBeliefChanges(
  route: PlannedRoute,
  changes: readonly GeometryChange[],
  currentPosition?: Point,
): RouteInvalidationReason | null {
  for (const change of changes) {
    if (change.subject !== null && route.targetObjectId === change.subject) {
      return 'targetChanged'
    }
    if (change.solid && boundsIntersectRemainingRoute(route, change.bounds, currentPosition)) {
      return change.kind === 'objectRemoved' ? 'editAffectsKnownObstacle' : 'obstacleNowBlocksRoute'
    }
  }
  return null
}

/**
 * Validate whether an active route remains usable. Evaluates stuck signals,
 * relevant world edits (without modifying belief memory), belief geometry
 * changes, target drift, and clearance along remaining segments.
 */
export function checkRouteInvalidation(
  route: PlannedRoute,
  context: RouteInvalidationContext,
): RouteInvalidationResult {
  if (route.status === 'invalidated') {
    return { valid: false, reason: route.invalidatedReason, route: { ...route } }
  }
  if (route.status === 'completed') {
    return { valid: true, reason: null, route: { ...route } }
  }

  if (context.stuck) {
    return { valid: false, reason: 'stuck', route: invalidateRoute(route, 'stuck') }
  }

  if (context.edits) {
    for (const edit of context.edits) {
      const reason = shouldInvalidateRouteForEdit(
        route,
        edit,
        context.currentPosition,
        context.knownObstacleIds,
      )
      if (reason !== null) {
        return { valid: false, reason, route: invalidateRoute(route, reason) }
      }
    }
  }

  if (context.beliefChanges) {
    const reason = shouldInvalidateRouteForBeliefChanges(
      route,
      context.beliefChanges,
      context.currentPosition,
    )
    if (reason !== null) {
      return { valid: false, reason, route: invalidateRoute(route, reason) }
    }
  }

  if (context.targetPosition !== undefined && context.targetPosition !== null) {
    const tolerance = context.targetDriftTolerance ?? 1e-3
    const drift = Math.hypot(
      context.targetPosition.x - route.goal.x,
      context.targetPosition.y - route.goal.y,
    )
    if (drift > tolerance) {
      return { valid: false, reason: 'targetChanged', route: invalidateRoute(route, 'targetChanged') }
    }
  }

  if (context.map) {
    if (context.currentPosition) {
      const p = context.currentPosition
      if (p.x < 0 || p.x > context.map.width || p.y < 0 || p.y > context.map.height) {
        return { valid: false, reason: 'outOfBounds', route: invalidateRoute(route, 'outOfBounds') }
      }
    }
    const obstacles = sortSolidObstacles(context.map.obstacles)
    const segments = getRemainingSegments(route, context.currentPosition)
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i]
      if (!seg) continue
      const [a, b] = seg
      const clear =
        i === 0
          ? isStartEscapeSegmentClear(a, b, context.map.width, context.map.height, route.clearance, obstacles)
          : isSegmentClearOfObstacles(a, b, context.map.width, context.map.height, route.clearance, obstacles)
      if (!clear) {
        return {
          valid: false,
          reason: 'obstacleNowBlocksRoute',
          route: invalidateRoute(route, 'obstacleNowBlocksRoute'),
        }
      }
    }
    if (context.invalidateOnAnyRevisionChange && context.map.geometryRevision !== route.geometryRevision) {
      return {
        valid: false,
        reason: 'geometryRevisionChanged',
        route: invalidateRoute(route, 'geometryRevisionChanged'),
      }
    }
  }

  return { valid: true, reason: null, route: { ...route } }
}
