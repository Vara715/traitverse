import { parsePlainJsonBoundary } from '../catalog/inspect'
import { validateObstacleMapData } from '../catalog/validators'
import type { ObstacleMapDefinition, RouteDefinition, SpawnSlot } from '../catalog/types'
import { WorldObjectSchema } from '@traitverse/schema/content'
import type { WorldObject } from '@traitverse/schema/content'
import {
  computeParticipantRadius,
  distanceToRect,
  EPSILON,
  pointDistance,
  pointInsideRect,
  rectsOverlapStrict,
  type Point,
  type Rect,
} from './geometry'
import { buildFreeGrid, computeReachability, isRectReachable } from './grid'
import { error, finishValidation, fromCatalogError, warning, type ValidationIssue, type ValidationOptions, type ValidationResult } from './types'

function parseMapObjects(map: Record<string, unknown>): WorldObject[] {
  const raw = map['objects']
  if (!Array.isArray(raw)) return []
  const objects: WorldObject[] = []
  for (const value of raw) {
    const parsed = WorldObjectSchema.safeParse(value)
    if (parsed.success) objects.push(parsed.data)
  }
  return objects
}

function slotsFrom(raw: unknown): SpawnSlot[] {
  if (!Array.isArray(raw)) return []
  return raw.filter((value): value is SpawnSlot =>
    value !== null && typeof value === 'object' &&
    typeof (value as { slot?: unknown }).slot === 'number' &&
    (value as { position?: unknown }).position !== null &&
    typeof (value as { position?: { x?: unknown } }).position?.x === 'number',
  )
}

function routeWaypoints(route: RouteDefinition): Point[] {
  return Array.isArray(route.waypoints) ? route.waypoints : []
}

export function validateMapDefinitionData(
  input: unknown,
  options: ValidationOptions = {},
): ValidationResult {
  let parsed = input
  if (typeof parsed === 'string') {
    const boundary = parsePlainJsonBoundary(parsed)
    if (!boundary.ok) return finishValidation(boundary.errors.map(fromCatalogError), options.maxErrors)
    parsed = boundary.value
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return finishValidation([error('invalidSchema', [], 'Map definition must be a plain object.')], options.maxErrors)
  }
  const validated = validateObstacleMapData(parsed)
  const issues: ValidationIssue[] = []
  if (!validated.ok) {
    for (const catalogError of validated.errors) issues.push(fromCatalogError(catalogError))
    return finishValidation(issues, options.maxErrors)
  }
  const map = validated.map as ObstacleMapDefinition
  const raw = parsed as Record<string, unknown>
  const width = map.width
  const height = map.height
  const radius = typeof options.clearance === 'number' && Number.isFinite(options.clearance) && options.clearance >= 0
    ? options.clearance
    : computeParticipantRadius(width, height)
  const objects = parseMapObjects(raw)
  const objectsById = new Map(objects.map(object => [object.id, object]))
  const walls = objects.filter(object => object.kind === 'wall' && object.active)
  const gates = objects.filter(object => object.kind === 'gate' && object.active)
  const slots = [...slotsFrom(raw['defaultSpawnSlots']), ...slotsFrom(raw['extraSpawnSlots'])]
  const solid = [...walls, ...gates]

  for (const slot of slots) {
    const position = slot.position
    if (position.x < radius - EPSILON || position.y < radius - EPSILON ||
      position.x > width - radius + EPSILON || position.y > height - radius + EPSILON) {
      issues.push(error(
        'startClearance',
        ['spawnSlots', slot.slot],
        `Spawn slot ${slot.slot} at (${position.x}, ${position.y}) lacks ${radius} clearance from the map boundary.`,
        `Move the slot at least ${radius} units inside the bounds.`,
      ))
    }
    for (const blocker of solid) {
      if (distanceToRect(position, blocker) < radius - EPSILON || pointInsideRect(position, blocker)) {
        issues.push(error(
          'startClearance',
          ['spawnSlots', slot.slot],
          `Spawn slot ${slot.slot} lacks clearance from ${blocker.kind} '${blocker.id}'.`,
          `Move the slot at least ${radius} units away from walls and closed gates.`,
        ))
      }
    }
    for (const other of slots) {
      if (other.slot <= slot.slot) continue
      const spacing = pointDistance(position, other.position)
      if (spacing < radius * 2 - EPSILON) {
        issues.push(error(
          'startOverlap',
          ['spawnSlots', other.slot],
          `Spawn slot ${other.slot} is too close to slot ${slot.slot} (${spacing.toFixed(2)} < ${(radius * 2).toFixed(2)}).`,
          'Increase spacing between spawn slots.',
        ))
      }
    }
  }

  for (let i = 0; i < objects.length; i += 1) {
    const a = objects[i]!
    const aSolid = (a.kind === 'wall' || a.kind === 'gate') && a.active
    for (let j = i + 1; j < objects.length; j += 1) {
      const b = objects[j]!
      if (!rectsOverlapStrict(a, b)) continue
      const bSolid = (b.kind === 'wall' || b.kind === 'gate') && b.active
      if (aSolid && bSolid) {
        issues.push(error(
          'objectOverlap',
          ['objects', j],
          `Solid object '${b.id}' overlaps solid object '${a.id}'.`,
          'Separate walls and gates so they only touch at edges.',
        ))
      } else if (aSolid) {
        issues.push(error(
          'invalidGeometry',
          ['objects', j],
          `Object '${b.id}' overlaps solid barrier '${a.id}'.`,
          `Move '${b.id}' clear of wall or closed gate geometry.`,
        ))
      } else if (bSolid) {
        issues.push(error(
          'invalidGeometry',
          ['objects', i],
          `Object '${a.id}' overlaps solid barrier '${b.id}'.`,
          `Move '${a.id}' clear of wall or closed gate geometry.`,
        ))
      } else if (options.requireObjectClearance === true) {
        issues.push(error(
          'invalidGeometry',
          ['objects', j],
          `Object '${b.id}' overlaps object '${a.id}' without required clearance.`,
          'Separate the objects so their bounds do not overlap.',
        ))
      }
    }
  }

  const routes = map.routes
  for (let index = 0; index < routes.length; index += 1) {
    const route = routes[index]!
    if (route.requiresSwitchId !== null) {
      const switchObject = objectsById.get(route.requiresSwitchId)
      if (switchObject && switchObject.kind === 'switch' && switchObject.active) {
        issues.push(warning(
          'invalidPrerequisite',
          ['routes', index, 'requiresSwitchId'],
          `Route '${route.id}' requires switch '${route.requiresSwitchId}', which starts already active.`,
          'Start the switch inactive so the route has a real prerequisite step.',
        ))
      }
    }
    const waypoints = routeWaypoints(route)
    for (let w = 0; w < waypoints.length; w += 1) {
      const waypoint = waypoints[w]!
      for (const wall of walls) {
        if (distanceToRect(waypoint, wall) < radius - EPSILON) {
          issues.push(error(
            'invalidGeometry',
            ['routes', index, 'waypoints', w],
            `Route '${route.id}' waypoint ${w} lacks ${radius} clearance from wall '${wall.id}'.`,
            `Move the waypoint at least ${radius} units away from '${wall.id}'.`,
          ))
        }
      }
    }
  }

  const wallBlockers: Rect[] = walls.map(wall => wall)
  const grid = buildFreeGrid(width, height, radius, wallBlockers, options.gridStep)
  const goal = objectsById.get(map.goalObjectId)
  const requiredTargets: { id: string; rect: Rect; kind: string }[] = []
  if (goal) requiredTargets.push({ id: goal.id, rect: goal, kind: 'goal' })
  for (const checkpointId of map.checkpointOrder) {
    const checkpoint = objectsById.get(checkpointId)
    if (checkpoint) requiredTargets.push({ id: checkpoint.id, rect: checkpoint, kind: 'checkpoint' })
  }
  if (options.checkConnectivity !== false && width > 0 && height > 0 && slots.length > 0) {
    for (const slot of slots) {
      const reach = computeReachability(grid, [slot.position], radius)
      for (const target of requiredTargets) {
        if (!isRectReachable(reach, target.rect, radius + EPSILON)) {
          issues.push(error(
            target.kind === 'goal' ? 'unreachableRequiredGoal' : 'unreachableCheckpoint',
            ['spawnSlots', slot.slot],
            `${target.kind === 'goal' ? 'Required goal' : 'Checkpoint'} '${target.id}' is unreachable from spawn slot ${slot.slot}.`,
            'Clear a route from the spawn slot or reduce wall blockers.',
          ))
        }
      }
      for (const resource of objects.filter(object => object.kind === 'resource')) {
        if (!isRectReachable(reach, resource, radius + EPSILON)) {
          issues.push(error(
            'unreachableResource',
            ['spawnSlots', slot.slot],
            `Resource '${resource.id}' is unreachable from spawn slot ${slot.slot}.`,
            'Move the resource into a connected corridor.',
          ))
        }
      }
    }
  }

  return finishValidation(issues, options.maxErrors)
}

export function validateMapDefinition(input: unknown, options: ValidationOptions = {}): ValidationResult {
  return validateMapDefinitionData(input, options)
}
