import { WorldObjectSchema } from '@traitverse/schema/content'
import { PredicateSchema, visitPredicate } from '@traitverse/schema/rules'
import { ContentIdSchema, ExtentSchema, LIMITS, NameSchema, PointSchema, TickSchema } from '@traitverse/schema/shared'
import type { WorldObject } from '@traitverse/schema/content'
import {
  MAP_VERSION,
  MAX_PARTICIPANTS,
  MIN_PARTICIPANTS,
  RULESET_VERSION,
} from './types'
import type {
  CatalogLoadError,
  CourseRulesetSpec,
  CourseTeamSpec,
  ObstacleMapDefinition,
  RouteDefinition,
  SpawnSlot,
} from './types'

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function addError(
  errors: CatalogLoadError[],
  code: CatalogLoadError['code'],
  path: readonly (string | number)[],
  message: string,
  hint: string | null = null,
): void {
  errors.push({ code, path, message, hint })
}

function checkAllowedKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  path: readonly (string | number)[],
  errors: CatalogLoadError[],
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      addError(errors, 'invalidSchema', [...path, key], `Unexpected field '${key}'.`)
    }
  }
}

export function pointInsideRect(
  point: { readonly x: number; readonly y: number },
  rect: Pick<WorldObject, 'position' | 'width' | 'height'>,
): boolean {
  return (
    point.x >= rect.position.x &&
    point.x <= rect.position.x + rect.width &&
    point.y >= rect.position.y &&
    point.y <= rect.position.y + rect.height
  )
}

function segmentIntersectsRect(
  a: { readonly x: number; readonly y: number },
  b: { readonly x: number; readonly y: number },
  rect: Pick<WorldObject, 'position' | 'width' | 'height'>,
): boolean {
  const minX = rect.position.x
  const maxX = rect.position.x + rect.width
  const minY = rect.position.y
  const maxY = rect.position.y + rect.height
  let t0 = 0
  let t1 = 1
  const dx = b.x - a.x
  const dy = b.y - a.y

  const checks: readonly (readonly [number, number])[] = [
    [-dx, a.x - minX],
    [dx, maxX - a.x],
    [-dy, a.y - minY],
    [dy, maxY - a.y],
  ]

  for (const [p, q] of checks) {
    if (p === 0) {
      if (q < 0) return false
    } else {
      const r = q / p
      if (p < 0) {
        if (r > t1) return false
        if (r > t0) t0 = r
      } else {
        if (r < t0) return false
        if (r < t1) t1 = r
      }
    }
  }
  return t0 <= t1
}

const MAP_KEYS = new Set([
  'kind',
  'mapVersion',
  'id',
  'name',
  'description',
  'width',
  'height',
  'minParticipants',
  'maxParticipants',
  'defaultParticipantCount',
  'defaultSpawnSlots',
  'extraSpawnSlots',
  'objects',
  'checkpointOrder',
  'laneCheckpointIds',
  'convergenceCheckpointId',
  'goalObjectId',
  'routes',
  'objectSemantics',
  'endConditions',
])

const SPAWN_KEYS = new Set(['slot', 'label', 'defaultTemplateId', 'position', 'defaultTeamId'])
const ROUTE_KEYS = new Set([
  'id',
  'name',
  'description',
  'difficulty',
  'estimatedLength',
  'requiresSwitchId',
  'checkpointIds',
  'objectIds',
  'waypoints',
])
const SEMANTICS_KEYS = new Set(['wall', 'gate', 'switch', 'resource', 'puzzle', 'rest', 'checkpoint', 'goal'])
const END_CONDITION_KEYS = new Set([
  'defaultTickLimit',
  'allowManualStop',
  'allowUnlimited',
  'tiePolicy',
  'incompleteStatus',
  'completionCondition',
])
const VALID_COMPLETION = new Set(['allActiveFinished', 'firstFinished', 'teamCompleted', 'allTeamsCompleted', 'lastActive', 'never'])
const VALID_MODES = new Set(['progress', 'completionOrder', 'score', 'teamObjective', 'lastActive'])
const VALID_TIE_POLICY = new Set(['competition', 'dense'])
const VALID_SCORE_TIE_BREAKER = new Set(['tie', 'earlierLastScoreTick', 'higherProgress'])
const VALID_PROGRESS_TIE_BREAKER = new Set(['tie', 'earlierTick'])

export function validateParticipantCount(
  count: number,
  minParticipants: number = MIN_PARTICIPANTS,
  maxParticipants: number = MAX_PARTICIPANTS,
  path: readonly (string | number)[] = ['participantCount'],
): CatalogLoadError | null {
  if (typeof count !== 'number' || !Number.isInteger(count)) {
    return {
      code: 'invalidParticipantCount',
      path,
      message: `Participant count must be an integer between ${minParticipants} and ${maxParticipants} (received ${String(count)}).`,
      hint: `Choose a whole number from ${minParticipants} to ${maxParticipants}.`,
    }
  }
  if (count < minParticipants) {
    return {
      code: 'invalidParticipantCount',
      path,
      message: `Participant count ${count} is below the minimum of ${minParticipants} (valid range: ${minParticipants}-${maxParticipants}).`,
      hint: `Add at least ${minParticipants - count} more participant(s).`,
    }
  }
  if (count > maxParticipants) {
    return {
      code: 'invalidParticipantCount',
      path,
      message: `Participant count ${count} exceeds the maximum of ${maxParticipants} (valid range: ${minParticipants}-${maxParticipants}).`,
      hint: `Remove at least ${count - maxParticipants} participant(s).`,
    }
  }
  return null
}

function validateSpawnSlot(
  raw: unknown,
  path: readonly (string | number)[],
  width: number,
  height: number,
  seenSlots: Set<number>,
  walls: readonly WorldObject[],
  errors: CatalogLoadError[],
): SpawnSlot | null {
  if (!isPlainRecord(raw)) {
    addError(errors, 'invalidSchema', path, 'Spawn slot must be an object.')
    return null
  }
  checkAllowedKeys(raw, SPAWN_KEYS, path, errors)
  const slot = raw['slot']
  const label = raw['label']
  const defaultTemplateId = raw['defaultTemplateId']
  const position = raw['position']
  const defaultTeamId = raw['defaultTeamId']

  if (typeof slot !== 'number' || !Number.isInteger(slot) || slot < 1 || slot > MAX_PARTICIPANTS) {
    addError(errors, 'invalidParticipantCount', [...path, 'slot'], `Spawn slot number must be an integer in 1..${MAX_PARTICIPANTS}.`)
  } else if (seenSlots.has(slot)) {
    addError(errors, 'duplicateId', [...path, 'slot'], `Duplicate spawn slot number ${slot}.`)
  } else {
    seenSlots.add(slot)
  }

  if (!NameSchema.safeParse(label).success) {
    addError(errors, 'invalidSchema', [...path, 'label'], 'Spawn slot label must be 1–80 characters.')
  }
  if (defaultTemplateId !== null && !ContentIdSchema.safeParse(defaultTemplateId).success) {
    addError(errors, 'invalidSchema', [...path, 'defaultTemplateId'], 'defaultTemplateId must be null or a lowercase content ID.')
  }
  if (defaultTeamId !== null && !ContentIdSchema.safeParse(defaultTeamId).success) {
    addError(errors, 'invalidSchema', [...path, 'defaultTeamId'], 'defaultTeamId must be null or a lowercase content ID.')
  }
  const posRes = PointSchema.safeParse(position)
  if (!posRes.success) {
    addError(errors, 'invalidSchema', [...path, 'position'], 'Spawn position must have finite non-negative x and y coordinates.')
    return null
  }
  if (posRes.data.x > width || posRes.data.y > height) {
    addError(errors, 'outOfBounds', [...path, 'position'], `Spawn slot (${posRes.data.x}, ${posRes.data.y}) lies outside map bounds ${width}x${height}.`)
  }
  for (const wall of walls) {
    if (pointInsideRect(posRes.data, wall)) {
      addError(
        errors,
        'invalidGeometry',
        [...path, 'position'],
        `Spawn slot ${String(slot)} overlaps solid barrier '${wall.id}'.`,
      )
    }
  }
  return {
    slot: typeof slot === 'number' ? slot : 0,
    label: typeof label === 'string' ? label : '',
    defaultTemplateId: typeof defaultTemplateId === 'string' ? defaultTemplateId : null,
    position: posRes.data,
    defaultTeamId: typeof defaultTeamId === 'string' ? defaultTeamId : null,
  }
}

export function validateObstacleMapData(raw: unknown): { readonly ok: true; readonly map: ObstacleMapDefinition } | { readonly ok: false; readonly errors: readonly CatalogLoadError[] } {
  const errors: CatalogLoadError[] = []
  if (!isPlainRecord(raw)) {
    return { ok: false, errors: [{ code: 'invalidSchema', path: [], message: 'Map definition must be a plain object.', hint: null }] }
  }
  checkAllowedKeys(raw, MAP_KEYS, [], errors)

  if (raw['kind'] !== 'map') {
    addError(errors, 'invalidSchema', ['kind'], `Expected kind 'map', received '${String(raw['kind'])}'.`)
  }
  if (raw['mapVersion'] !== MAP_VERSION) {
    addError(errors, 'invalidSchema', ['mapVersion'], `Expected mapVersion ${MAP_VERSION}, received '${String(raw['mapVersion'])}'.`)
  }
  if (!ContentIdSchema.safeParse(raw['id']).success) {
    addError(errors, 'invalidSchema', ['id'], 'Map id must be a lowercase content ID.')
  }
  if (!NameSchema.safeParse(raw['name']).success) {
    addError(errors, 'invalidSchema', ['name'], 'Map name must be 1–80 characters.')
  }
  if (typeof raw['description'] !== 'string' || raw['description'].length > 512) {
    addError(errors, 'invalidSchema', ['description'], 'Map description must be a string up to 512 characters.')
  }

  const widthRes = ExtentSchema.safeParse(raw['width'])
  const heightRes = ExtentSchema.safeParse(raw['height'])
  const width = widthRes.success ? widthRes.data : 0
  const height = heightRes.success ? heightRes.data : 0
  if (!widthRes.success) addError(errors, 'invalidSchema', ['width'], 'Map width must be a positive finite extent.')
  if (!heightRes.success) addError(errors, 'invalidSchema', ['height'], 'Map height must be a positive finite extent.')

  const minParticipants = raw['minParticipants']
  const maxParticipants = raw['maxParticipants']
  const defaultParticipantCount = raw['defaultParticipantCount']
  if (typeof minParticipants !== 'number' || !Number.isInteger(minParticipants) || minParticipants < MIN_PARTICIPANTS || minParticipants > MAX_PARTICIPANTS) {
    addError(errors, 'invalidParticipantCount', ['minParticipants'], `minParticipants must be an integer in ${MIN_PARTICIPANTS}..${MAX_PARTICIPANTS}.`)
  }
  if (typeof maxParticipants !== 'number' || !Number.isInteger(maxParticipants) || maxParticipants < MIN_PARTICIPANTS || maxParticipants > MAX_PARTICIPANTS) {
    addError(errors, 'invalidParticipantCount', ['maxParticipants'], `maxParticipants must be an integer in ${MIN_PARTICIPANTS}..${MAX_PARTICIPANTS}.`)
  }
  if (typeof minParticipants === 'number' && typeof maxParticipants === 'number' && minParticipants > maxParticipants) {
    addError(errors, 'invalidParticipantCount', ['minParticipants'], `minParticipants (${minParticipants}) cannot exceed maxParticipants (${maxParticipants}).`)
  }
  if (typeof defaultParticipantCount !== 'number' || !Number.isInteger(defaultParticipantCount)) {
    addError(errors, 'invalidParticipantCount', ['defaultParticipantCount'], 'defaultParticipantCount must be an integer.')
  } else if (typeof minParticipants === 'number' && typeof maxParticipants === 'number') {
    const countErr = validateParticipantCount(defaultParticipantCount, minParticipants, maxParticipants, ['defaultParticipantCount'])
    if (countErr) errors.push(countErr)
  }

  // Validate world objects via @traitverse/schema WorldObjectSchema.
  const objects: WorldObject[] = []
  const objectsById = new Map<string, WorldObject>()
  const rawObjects = raw['objects']
  if (!Array.isArray(rawObjects) || rawObjects.length > LIMITS.objects) {
    addError(errors, 'invalidSchema', ['objects'], `Map objects must be an array of at most ${LIMITS.objects} items.`)
  } else {
    for (let i = 0; i < rawObjects.length; i += 1) {
      const parsed = WorldObjectSchema.safeParse(rawObjects[i])
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          addError(errors, 'invalidSchema', ['objects', i, ...issue.path], issue.message)
        }
        continue
      }
      const obj = parsed.data
      if (objectsById.has(obj.id)) {
        addError(errors, 'duplicateId', ['objects', i, 'id'], `Duplicate object ID '${obj.id}'.`)
      } else {
        objectsById.set(obj.id, obj)
      }
      if (width > 0 && height > 0 && (obj.position.x + obj.width > width || obj.position.y + obj.height > height)) {
        addError(errors, 'outOfBounds', ['objects', i, 'position'], `Object '${obj.id}' extends beyond map bounds ${width}x${height}.`)
      }
      objects.push(obj)
    }
  }

  const walls = objects.filter(o => o.kind === 'wall' && o.active)
  const seenSlots = new Set<number>()
  const defaultSpawnSlots: SpawnSlot[] = []
  const extraSpawnSlots: SpawnSlot[] = []

  const rawDefaultSlots = raw['defaultSpawnSlots']
  if (!Array.isArray(rawDefaultSlots)) {
    addError(errors, 'invalidSchema', ['defaultSpawnSlots'], 'defaultSpawnSlots must be an array.')
  } else {
    for (let i = 0; i < rawDefaultSlots.length; i += 1) {
      const slot = validateSpawnSlot(rawDefaultSlots[i], ['defaultSpawnSlots', i], width, height, seenSlots, walls, errors)
      if (slot) defaultSpawnSlots.push(slot)
    }
    if (typeof defaultParticipantCount === 'number' && rawDefaultSlots.length !== defaultParticipantCount) {
      addError(
        errors,
        'startMismatch',
        ['defaultSpawnSlots'],
        `Expected ${defaultParticipantCount} default spawn slots to match defaultParticipantCount (found ${rawDefaultSlots.length}).`,
      )
    }
  }

  const rawExtraSlots = raw['extraSpawnSlots']
  if (!Array.isArray(rawExtraSlots)) {
    addError(errors, 'invalidSchema', ['extraSpawnSlots'], 'extraSpawnSlots must be an array.')
  } else {
    for (let i = 0; i < rawExtraSlots.length; i += 1) {
      const slot = validateSpawnSlot(rawExtraSlots[i], ['extraSpawnSlots', i], width, height, seenSlots, walls, errors)
      if (slot) extraSpawnSlots.push(slot)
    }
  }

  if (typeof maxParticipants === 'number' && defaultSpawnSlots.length + extraSpawnSlots.length < maxParticipants) {
    addError(
      errors,
      'invalidParticipantCount',
      ['extraSpawnSlots'],
      `Total spawn slots (${defaultSpawnSlots.length + extraSpawnSlots.length}) are fewer than maxParticipants (${maxParticipants}).`,
    )
  }

  const availableObjectsHint = `Available objects: ${[...objectsById.keys()].join(', ')}.`

  // Checkpoints & goal references.
  const checkpointOrder: string[] = []
  const rawCpOrder = raw['checkpointOrder']
  if (!Array.isArray(rawCpOrder) || rawCpOrder.length === 0) {
    addError(errors, 'invalidSchema', ['checkpointOrder'], 'checkpointOrder must be a non-empty array of checkpoint object IDs.')
  } else {
    const seenCp = new Set<string>()
    for (let i = 0; i < rawCpOrder.length; i += 1) {
      const cpId = rawCpOrder[i]
      if (typeof cpId !== 'string') {
        addError(errors, 'invalidSchema', ['checkpointOrder', i], 'Checkpoint ID must be a string.')
        continue
      }
      if (seenCp.has(cpId)) {
        addError(errors, 'duplicateId', ['checkpointOrder', i], `Duplicate checkpoint ID '${cpId}' in checkpointOrder.`)
      }
      seenCp.add(cpId)
      const obj = objectsById.get(cpId)
      if (!obj) {
        addError(errors, 'unknownReference', ['checkpointOrder', i], `Unknown checkpoint object '${cpId}'.`, availableObjectsHint)
      } else if (obj.kind !== 'checkpoint') {
        addError(errors, 'unknownReference', ['checkpointOrder', i], `Object '${cpId}' has kind '${obj.kind}', expected 'checkpoint'.`)
      }
      checkpointOrder.push(cpId)
    }
  }

  const laneCheckpointIds: string[] = []
  const rawLaneCps = raw['laneCheckpointIds']
  if (!Array.isArray(rawLaneCps) || rawLaneCps.length === 0) {
    addError(errors, 'invalidSchema', ['laneCheckpointIds'], 'laneCheckpointIds must be a non-empty array of checkpoint IDs.')
  } else {
    for (let i = 0; i < rawLaneCps.length; i += 1) {
      const cpId = rawLaneCps[i]
      if (typeof cpId !== 'string' || !objectsById.has(cpId)) {
        addError(errors, 'unknownReference', ['laneCheckpointIds', i], `Unknown lane checkpoint '${String(cpId)}'.`, availableObjectsHint)
      } else if (objectsById.get(cpId)?.kind !== 'checkpoint') {
        addError(errors, 'unknownReference', ['laneCheckpointIds', i], `Object '${cpId}' is not a checkpoint.`)
      } else {
        laneCheckpointIds.push(cpId)
      }
    }
  }

  const convergenceCheckpointId = raw['convergenceCheckpointId']
  if (typeof convergenceCheckpointId !== 'string' || !objectsById.has(convergenceCheckpointId)) {
    addError(
      errors,
      'unknownReference',
      ['convergenceCheckpointId'],
      `Unknown convergence checkpoint '${String(convergenceCheckpointId)}'.`,
      availableObjectsHint,
    )
  } else if (objectsById.get(convergenceCheckpointId)?.kind !== 'checkpoint') {
    addError(errors, 'unknownReference', ['convergenceCheckpointId'], `Object '${convergenceCheckpointId}' is not a checkpoint.`)
  }

  const goalObjectId = raw['goalObjectId']
  if (typeof goalObjectId !== 'string' || !objectsById.has(goalObjectId)) {
    addError(errors, 'unknownReference', ['goalObjectId'], `Unknown goal object '${String(goalObjectId)}'.`, availableObjectsHint)
  } else if (objectsById.get(goalObjectId)?.kind !== 'goal') {
    addError(errors, 'unknownReference', ['goalObjectId'], `Object '${goalObjectId}' has kind '${objectsById.get(goalObjectId)?.kind}', expected 'goal'.`)
  }

  // Routes validation (alternate routes, valid object/checkpoint refs, wall clearance).
  const routes: RouteDefinition[] = []
  const rawRoutes = raw['routes']
  if (!Array.isArray(rawRoutes) || rawRoutes.length === 0) {
    addError(errors, 'invalidRoute', ['routes'], 'At least one route is required in the map definition.')
  } else {
    const seenRouteIds = new Set<string>()
    for (let i = 0; i < rawRoutes.length; i += 1) {
      const r = rawRoutes[i]
      const rp = ['routes', i] as const
      if (!isPlainRecord(r)) {
        addError(errors, 'invalidRoute', rp, 'Route must be an object.')
        continue
      }
      checkAllowedKeys(r, ROUTE_KEYS, rp, errors)
      const rId = r['id']
      if (!ContentIdSchema.safeParse(rId).success) {
        addError(errors, 'invalidRoute', [...rp, 'id'], 'Route id must be a lowercase content ID.')
      } else if (typeof rId === 'string' && seenRouteIds.has(rId)) {
        addError(errors, 'duplicateId', [...rp, 'id'], `Duplicate route ID '${rId}'.`)
      } else if (typeof rId === 'string') {
        seenRouteIds.add(rId)
      }
      if (!NameSchema.safeParse(r['name']).success) {
        addError(errors, 'invalidRoute', [...rp, 'name'], 'Route name must be 1–80 characters.')
      }
      if (typeof r['description'] !== 'string' || r['description'].length > 512) {
        addError(errors, 'invalidRoute', [...rp, 'description'], 'Route description must be a string up to 512 characters.')
      }
      const diff = r['difficulty']
      if (diff !== 'easy' && diff !== 'medium' && diff !== 'hard') {
        addError(errors, 'invalidRoute', [...rp, 'difficulty'], `Unsupported route difficulty '${String(diff)}'.`)
      }
      if (typeof r['estimatedLength'] !== 'number' || !Number.isFinite(r['estimatedLength']) || r['estimatedLength'] <= 0) {
        addError(errors, 'invalidRoute', [...rp, 'estimatedLength'], 'estimatedLength must be a positive finite number.')
      }
      const reqSwitch = r['requiresSwitchId']
      if (reqSwitch !== null) {
        if (typeof reqSwitch !== 'string' || !objectsById.has(reqSwitch)) {
          addError(errors, 'unknownReference', [...rp, 'requiresSwitchId'], `Route '${String(rId)}' references unknown switch '${String(reqSwitch)}'.`, availableObjectsHint)
        } else if (objectsById.get(reqSwitch)?.kind !== 'switch') {
          addError(errors, 'unknownReference', [...rp, 'requiresSwitchId'], `Object '${reqSwitch}' is not a switch.`)
        }
      }
      const rawRouteCps = r['checkpointIds']
      const routeCps: string[] = []
      if (!Array.isArray(rawRouteCps) || rawRouteCps.length === 0) {
        addError(errors, 'invalidRoute', [...rp, 'checkpointIds'], 'Route checkpointIds must be a non-empty array.')
      } else {
        for (let j = 0; j < rawRouteCps.length; j += 1) {
          const cp = rawRouteCps[j]
          if (typeof cp !== 'string' || !objectsById.has(cp)) {
            addError(errors, 'unknownReference', [...rp, 'checkpointIds', j], `Route '${String(rId)}' references unknown checkpoint '${String(cp)}'.`, availableObjectsHint)
          } else if (objectsById.get(cp)?.kind !== 'checkpoint') {
            addError(errors, 'unknownReference', [...rp, 'checkpointIds', j], `Object '${cp}' is not a checkpoint.`)
          } else {
            routeCps.push(cp)
          }
        }
      }
      const rawRouteObjs = r['objectIds']
      const routeObjs: string[] = []
      if (!Array.isArray(rawRouteObjs)) {
        addError(errors, 'invalidRoute', [...rp, 'objectIds'], 'Route objectIds must be an array.')
      } else {
        for (let j = 0; j < rawRouteObjs.length; j += 1) {
          const objId = rawRouteObjs[j]
          if (typeof objId !== 'string' || !objectsById.has(objId)) {
            addError(errors, 'unknownReference', [...rp, 'objectIds', j], `Route '${String(rId)}' references unknown object '${String(objId)}'.`, availableObjectsHint)
          } else {
            routeObjs.push(objId)
          }
        }
      }
      const rawWps = r['waypoints']
      const wps: { x: number; y: number }[] = []
      if (!Array.isArray(rawWps) || rawWps.length < 2) {
        addError(errors, 'invalidRoute', [...rp, 'waypoints'], 'Route must have at least two waypoints.')
      } else {
        for (let j = 0; j < rawWps.length; j += 1) {
          const wp = PointSchema.safeParse(rawWps[j])
          if (!wp.success) {
            addError(errors, 'invalidRoute', [...rp, 'waypoints', j], 'Waypoint must be a valid point.')
            continue
          }
          if (width > 0 && height > 0 && (wp.data.x > width || wp.data.y > height)) {
            addError(errors, 'outOfBounds', [...rp, 'waypoints', j], `Waypoint (${wp.data.x}, ${wp.data.y}) lies outside map bounds ${width}x${height}.`)
          }
          for (const wall of walls) {
            if (pointInsideRect(wp.data, wall)) {
              addError(errors, 'invalidGeometry', [...rp, 'waypoints', j], `Route '${String(rId)}' waypoint ${j} lies inside wall '${wall.id}'.`)
            }
          }
          const prev = wps[wps.length - 1]
          if (prev) {
            for (const wall of walls) {
              if (segmentIntersectsRect(prev, wp.data, wall)) {
                addError(errors, 'invalidGeometry', [...rp, 'waypoints', j], `Route '${String(rId)}' segment ${j - 1}->${j} intersects wall '${wall.id}'.`)
              }
            }
          }
          wps.push(wp.data)
        }
      }
      routes.push({
        id: typeof rId === 'string' ? rId : '',
        name: typeof r['name'] === 'string' ? r['name'] : '',
        description: typeof r['description'] === 'string' ? r['description'] : '',
        difficulty: diff === 'easy' || diff === 'medium' || diff === 'hard' ? diff : 'medium',
        estimatedLength: typeof r['estimatedLength'] === 'number' ? r['estimatedLength'] : 0,
        requiresSwitchId: typeof reqSwitch === 'string' ? reqSwitch : null,
        checkpointIds: routeCps,
        objectIds: routeObjs,
        waypoints: wps,
      })
    }
  }

  // Object semantics & end conditions.
  const sem = raw['objectSemantics']
  if (!isPlainRecord(sem)) {
    addError(errors, 'invalidSchema', ['objectSemantics'], 'objectSemantics must be an object.')
  } else {
    checkAllowedKeys(sem, SEMANTICS_KEYS, ['objectSemantics'], errors)
    if (sem['wall'] !== 'solidWhenActive') addError(errors, 'invalidSchema', ['objectSemantics', 'wall'], "Expected 'solidWhenActive'.")
    if (sem['gate'] !== 'blockingWhenActive') addError(errors, 'invalidSchema', ['objectSemantics', 'gate'], "Expected 'blockingWhenActive'.")
    if (sem['switch'] !== 'pressedWhenActive') addError(errors, 'invalidSchema', ['objectSemantics', 'switch'], "Expected 'pressedWhenActive'.")
    if (sem['resource'] !== 'availableWhenActive') addError(errors, 'invalidSchema', ['objectSemantics', 'resource'], "Expected 'availableWhenActive'.")
    if (sem['puzzle'] !== 'unsolvedWhenActive') addError(errors, 'invalidSchema', ['objectSemantics', 'puzzle'], "Expected 'unsolvedWhenActive'.")
    if (sem['rest'] !== 'availableWhenActive') addError(errors, 'invalidSchema', ['objectSemantics', 'rest'], "Expected 'availableWhenActive'.")
    if (sem['checkpoint'] !== 'armedWhenActive') addError(errors, 'invalidSchema', ['objectSemantics', 'checkpoint'], "Expected 'armedWhenActive'.")
    if (sem['goal'] !== 'openWhenActive') addError(errors, 'invalidSchema', ['objectSemantics', 'goal'], "Expected 'openWhenActive'.")
  }

  const end = raw['endConditions']
  if (!isPlainRecord(end)) {
    addError(errors, 'invalidEndCondition', ['endConditions'], 'endConditions must be an object.')
  } else {
    checkAllowedKeys(end, END_CONDITION_KEYS, ['endConditions'], errors)
    const tickLimit = end['defaultTickLimit']
    if (tickLimit !== null && !TickSchema.min(1).safeParse(tickLimit).success) {
      addError(errors, 'invalidEndCondition', ['endConditions', 'defaultTickLimit'], `defaultTickLimit must be null (unlimited) or an integer in 1..${LIMITS.tick}.`)
    }
    if (typeof end['allowManualStop'] !== 'boolean') {
      addError(errors, 'invalidEndCondition', ['endConditions', 'allowManualStop'], 'allowManualStop must be a boolean.')
    }
    if (typeof end['allowUnlimited'] !== 'boolean') {
      addError(errors, 'invalidEndCondition', ['endConditions', 'allowUnlimited'], 'allowUnlimited must be a boolean.')
    }
    if (typeof end['tiePolicy'] !== 'string' || !VALID_TIE_POLICY.has(end['tiePolicy'])) {
      addError(errors, 'invalidEndCondition', ['endConditions', 'tiePolicy'], `Unsupported tiePolicy '${String(end['tiePolicy'])}'.`)
    }
    if (end['incompleteStatus'] !== 'dnf') {
      addError(errors, 'invalidEndCondition', ['endConditions', 'incompleteStatus'], "Expected incompleteStatus 'dnf'.")
    }
    if (typeof end['completionCondition'] !== 'string' || !VALID_COMPLETION.has(end['completionCondition'])) {
      addError(errors, 'invalidEndCondition', ['endConditions', 'completionCondition'], `Unsupported completionCondition '${String(end['completionCondition'])}'.`)
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors }
  }

  return {
    ok: true,
    map: raw as unknown as ObstacleMapDefinition,
  }
}

export function validateCourseRulesetData(
  raw: unknown,
  knownObjectIds?: ReadonlySet<string>,
  knownCharacterIds?: ReadonlySet<string>,
): { readonly ok: true; readonly ruleset: CourseRulesetSpec } | { readonly ok: false; readonly errors: readonly CatalogLoadError[] } {
  const errors: CatalogLoadError[] = []
  if (!isPlainRecord(raw)) {
    return { ok: false, errors: [{ code: 'invalidRuleset', path: [], message: 'Ruleset must be a plain object.', hint: null }] }
  }
  const allowedTop = new Set(['kind', 'rulesetVersion', 'id', 'name', 'primaryMode', 'objectives', 'teams', 'recoveryPolicy', 'endConditions'])
  checkAllowedKeys(raw, allowedTop, [], errors)

  if (raw['kind'] !== 'ruleset') addError(errors, 'invalidRuleset', ['kind'], `Expected kind 'ruleset', received '${String(raw['kind'])}'.`)
  if (raw['rulesetVersion'] !== RULESET_VERSION) {
    addError(errors, 'invalidRuleset', ['rulesetVersion'], `Expected rulesetVersion ${RULESET_VERSION}.`)
  }
  if (!ContentIdSchema.safeParse(raw['id']).success) addError(errors, 'invalidRuleset', ['id'], 'Ruleset id must be a lowercase content ID.')
  if (!NameSchema.safeParse(raw['name']).success) addError(errors, 'invalidRuleset', ['name'], 'Ruleset name must be 1–80 characters.')
  if (typeof raw['primaryMode'] !== 'string' || !VALID_MODES.has(raw['primaryMode'])) {
    addError(errors, 'invalidRuleset', ['primaryMode'], `Unsupported primaryMode '${String(raw['primaryMode'])}'.`)
  }

  const checkPred = (value: unknown, path: readonly (string | number)[]) => {
    const parsed = PredicateSchema.safeParse(value)
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        addError(errors, 'invalidRuleset', [...path, ...issue.path], issue.message)
      }
      return
    }
    if (knownObjectIds) {
      visitPredicate(parsed.data, (node, rel) => {
        if ('objectId' in node && !knownObjectIds.has(node.objectId)) {
          addError(
            errors,
            'unknownReference',
            [...path, ...rel, 'objectId'],
            `Unknown object reference '${node.objectId}'.`,
            `Available objects: ${[...knownObjectIds].join(', ')}.`,
          )
        }
      })
    }
  }

  // Teams
  const rawTeams = raw['teams']
  const teams: CourseTeamSpec[] = []
  if (!Array.isArray(rawTeams) || rawTeams.length > MAX_PARTICIPANTS) {
    addError(errors, 'invalidRuleset', ['teams'], `teams must be an array of at most ${MAX_PARTICIPANTS} teams.`)
  } else {
    const teamIds = new Set<string>()
    const assigned = new Set<string>()
    for (let i = 0; i < rawTeams.length; i += 1) {
      const t = rawTeams[i]
      if (!isPlainRecord(t)) {
        addError(errors, 'invalidRuleset', ['teams', i], 'Team must be an object.')
        continue
      }
      checkAllowedKeys(t, new Set(['id', 'name', 'memberTemplateIds']), ['teams', i], errors)
      const tId = t['id']
      if (!ContentIdSchema.safeParse(tId).success) addError(errors, 'invalidRuleset', ['teams', i, 'id'], 'Invalid team ID.')
      else if (typeof tId === 'string' && teamIds.has(tId)) addError(errors, 'duplicateId', ['teams', i, 'id'], `Duplicate team ID '${tId}'.`)
      else if (typeof tId === 'string') teamIds.add(tId)
      if (!NameSchema.safeParse(t['name']).success) addError(errors, 'invalidRuleset', ['teams', i, 'name'], 'Team name must be 1–80 characters.')
      const members = t['memberTemplateIds']
      if (!Array.isArray(members) || members.length === 0) {
        addError(errors, 'invalidRuleset', ['teams', i, 'memberTemplateIds'], `Team '${String(tId)}' must have at least one member.`)
      } else {
        for (let j = 0; j < members.length; j += 1) {
          const m = members[j]
          if (typeof m !== 'string' || !ContentIdSchema.safeParse(m).success) {
            addError(errors, 'invalidRuleset', ['teams', i, 'memberTemplateIds', j], 'Member ID must be a lowercase content ID.')
          } else if (knownCharacterIds && !knownCharacterIds.has(m)) {
            addError(
              errors,
              'unknownReference',
              ['teams', i, 'memberTemplateIds', j],
              `Team '${String(tId)}' references unknown character '${m}'.`,
              `Available characters: ${[...knownCharacterIds].join(', ')}.`,
            )
          } else if (assigned.has(m)) {
            addError(errors, 'duplicateId', ['teams', i, 'memberTemplateIds', j], `Character '${m}' belongs to more than one team.`)
          } else {
            assigned.add(m)
          }
        }
      }
      teams.push(t as unknown as CourseTeamSpec)
    }
  }

  // Objectives
  const rawObjs = raw['objectives']
  if (!Array.isArray(rawObjs) || rawObjs.length < 1 || rawObjs.length > LIMITS.objectives) {
    addError(errors, 'invalidRuleset', ['objectives'], `Expected 1..${LIMITS.objectives} objectives.`)
  } else {
    const objIds = new Set<string>()
    for (let i = 0; i < rawObjs.length; i += 1) {
      const o = rawObjs[i]
      if (!isPlainRecord(o)) {
        addError(errors, 'invalidRuleset', ['objectives', i], 'Objective must be an object.')
        continue
      }
      const allowedObj = new Set([
        'id',
        'name',
        'mode',
        'required',
        'terminal',
        'completeWhen',
        'points',
        'repeatable',
        'maxCompletionsPerParticipant',
        'cooldownTicks',
        'progressStages',
        'teamRule',
        'eliminationWhen',
        'lastActiveRule',
      ])
      checkAllowedKeys(o, allowedObj, ['objectives', i], errors)
      const oId = o['id']
      if (!ContentIdSchema.safeParse(oId).success) addError(errors, 'invalidRuleset', ['objectives', i, 'id'], 'Invalid objective ID.')
      else if (typeof oId === 'string' && objIds.has(oId)) addError(errors, 'duplicateId', ['objectives', i, 'id'], `Duplicate objective ID '${oId}'.`)
      else if (typeof oId === 'string') objIds.add(oId)
      if (!NameSchema.safeParse(o['name']).success) addError(errors, 'invalidRuleset', ['objectives', i, 'name'], 'Objective name must be 1–80 characters.')
      if (typeof o['mode'] !== 'string' || !VALID_MODES.has(o['mode'])) {
        addError(errors, 'invalidRuleset', ['objectives', i, 'mode'], `Unsupported objective mode '${String(o['mode'])}'.`)
      }
      if (typeof o['required'] !== 'boolean') addError(errors, 'invalidRuleset', ['objectives', i, 'required'], 'required must be a boolean.')
      if (typeof o['terminal'] !== 'boolean') addError(errors, 'invalidRuleset', ['objectives', i, 'terminal'], 'terminal must be a boolean.')
      if (typeof o['repeatable'] !== 'boolean') addError(errors, 'invalidRuleset', ['objectives', i, 'repeatable'], 'repeatable must be a boolean.')
      if (typeof o['points'] !== 'number' || !Number.isFinite(o['points']) || o['points'] < 0 || o['points'] > 100_000) {
        addError(errors, 'invalidRuleset', ['objectives', i, 'points'], 'points must be a finite number in 0..100000.')
      }
      if (typeof o['maxCompletionsPerParticipant'] !== 'number' || !Number.isInteger(o['maxCompletionsPerParticipant']) || o['maxCompletionsPerParticipant'] < 1) {
        addError(errors, 'invalidRuleset', ['objectives', i, 'maxCompletionsPerParticipant'], 'maxCompletionsPerParticipant must be a positive integer.')
      }
      if (!TickSchema.safeParse(o['cooldownTicks']).success) {
        addError(errors, 'invalidRuleset', ['objectives', i, 'cooldownTicks'], 'cooldownTicks must be a non-negative integer tick.')
      }
      checkPred(o['completeWhen'], ['objectives', i, 'completeWhen'])
      if (o['eliminationWhen'] !== null) checkPred(o['eliminationWhen'], ['objectives', i, 'eliminationWhen'])
      const stages = o['progressStages']
      if (!Array.isArray(stages) || stages.length > 16) {
        addError(errors, 'invalidRuleset', ['objectives', i, 'progressStages'], 'progressStages must be an array of at most 16 stages.')
      } else {
        const seenStageIds = new Set<string>()
        for (let s = 0; s < stages.length; s += 1) {
          const st = stages[s]
          if (!isPlainRecord(st)) {
            addError(errors, 'invalidRuleset', ['objectives', i, 'progressStages', s], 'Progress stage must be an object.')
            continue
          }
          checkAllowedKeys(st, new Set(['id', 'label', 'weight', 'when']), ['objectives', i, 'progressStages', s], errors)
          if (!ContentIdSchema.safeParse(st['id']).success) {
            addError(errors, 'invalidRuleset', ['objectives', i, 'progressStages', s, 'id'], 'Invalid progress stage ID.')
          } else if (typeof st['id'] === 'string' && seenStageIds.has(st['id'])) {
            addError(errors, 'duplicateId', ['objectives', i, 'progressStages', s, 'id'], `Duplicate progress stage ID '${st['id']}'.`)
          } else if (typeof st['id'] === 'string') {
            seenStageIds.add(st['id'])
          }
          if (!NameSchema.safeParse(st['label']).success) {
            addError(errors, 'invalidRuleset', ['objectives', i, 'progressStages', s, 'label'], 'Stage label must be 1–80 characters.')
          }
          if (typeof st['weight'] !== 'number' || !Number.isFinite(st['weight']) || st['weight'] <= 0) {
            addError(errors, 'invalidRuleset', ['objectives', i, 'progressStages', s, 'weight'], 'Stage weight must be a positive finite number.')
          }
          checkPred(st['when'], ['objectives', i, 'progressStages', s, 'when'])
        }
      }
      const tr = o['teamRule']
      if (o['mode'] === 'teamObjective') {
        if (teams.length === 0) {
          addError(errors, 'invalidRuleset', ['objectives', i, 'teamRule'], 'teamObjective requires at least one team.')
        }
        if (!isPlainRecord(tr)) {
          addError(errors, 'invalidRuleset', ['objectives', i, 'teamRule'], 'teamObjective requires a teamRule object.')
        }
      }
      if (tr !== null && isPlainRecord(tr)) {
        checkAllowedKeys(tr, new Set(['aggregation', 'quorumCount', 'requireActiveOnly']), ['objectives', i, 'teamRule'], errors)
        const agg = tr['aggregation']
        if (agg !== 'allMembers' && agg !== 'anyMember' && agg !== 'quorum') {
          addError(errors, 'invalidRuleset', ['objectives', i, 'teamRule', 'aggregation'], `Unsupported aggregation '${String(agg)}'.`)
        }
        if (agg === 'quorum' && (typeof tr['quorumCount'] !== 'number' || !Number.isInteger(tr['quorumCount']) || tr['quorumCount'] < 1)) {
          addError(errors, 'invalidRuleset', ['objectives', i, 'teamRule', 'quorumCount'], 'quorum requires a positive integer quorumCount.')
        }
        if (typeof tr['requireActiveOnly'] !== 'boolean') {
          addError(errors, 'invalidRuleset', ['objectives', i, 'teamRule', 'requireActiveOnly'], 'requireActiveOnly must be a boolean.')
        }
      }
      const lar = o['lastActiveRule']
      if (lar !== null) {
        if (!isPlainRecord(lar)) {
          addError(errors, 'invalidRuleset', ['objectives', i, 'lastActiveRule'], 'lastActiveRule must be null or an object.')
        } else {
          checkAllowedKeys(lar, new Set(['minSurvivors', 'winOnZeroActive']), ['objectives', i, 'lastActiveRule'], errors)
          if (typeof lar['minSurvivors'] !== 'number' || !Number.isInteger(lar['minSurvivors']) || lar['minSurvivors'] < 1 || lar['minSurvivors'] > LIMITS.agents) {
            addError(errors, 'invalidRuleset', ['objectives', i, 'lastActiveRule', 'minSurvivors'], `minSurvivors must be an integer in 1..${LIMITS.agents}.`)
          }
          if (lar['winOnZeroActive'] !== 'draw' && lar['winOnZeroActive'] !== 'latestEliminated') {
            addError(errors, 'invalidRuleset', ['objectives', i, 'lastActiveRule', 'winOnZeroActive'], `Unsupported winOnZeroActive '${String(lar['winOnZeroActive'])}'.`)
          }
        }
      }
    }
  }

  // Recovery policy
  const rec = raw['recoveryPolicy']
  if (!isPlainRecord(rec)) {
    addError(errors, 'invalidRuleset', ['recoveryPolicy'], 'recoveryPolicy must be an object.')
  } else {
    checkAllowedKeys(
      rec,
      new Set(['enabled', 'maxRecoveriesPerParticipant', 'windowTicks', 'cooldownTicks', 'preserveProgress', 'preserveScore', 'blocksCompletion', 'recoverWhen']),
      ['recoveryPolicy'],
      errors,
    )
    if (typeof rec['enabled'] !== 'boolean') {
      addError(errors, 'invalidRuleset', ['recoveryPolicy', 'enabled'], 'enabled must be a boolean.')
    }
    if (
      typeof rec['maxRecoveriesPerParticipant'] !== 'number' ||
      !Number.isInteger(rec['maxRecoveriesPerParticipant']) ||
      rec['maxRecoveriesPerParticipant'] < 0 ||
      rec['maxRecoveriesPerParticipant'] > 16
    ) {
      addError(errors, 'invalidRuleset', ['recoveryPolicy', 'maxRecoveriesPerParticipant'], 'maxRecoveriesPerParticipant must be an integer in 0..16.')
    }
    if (rec['windowTicks'] !== null && !TickSchema.min(1).safeParse(rec['windowTicks']).success) {
      addError(errors, 'invalidRuleset', ['recoveryPolicy', 'windowTicks'], 'windowTicks must be null or a positive integer tick.')
    }
    if (!TickSchema.safeParse(rec['cooldownTicks']).success) {
      addError(errors, 'invalidRuleset', ['recoveryPolicy', 'cooldownTicks'], 'cooldownTicks must be a non-negative integer tick.')
    }
    for (const flag of ['preserveProgress', 'preserveScore', 'blocksCompletion'] as const) {
      if (typeof rec[flag] !== 'boolean') {
        addError(errors, 'invalidRuleset', ['recoveryPolicy', flag], `${flag} must be a boolean.`)
      }
    }
    if (rec['recoverWhen'] !== null) checkPred(rec['recoverWhen'], ['recoveryPolicy', 'recoverWhen'])
  }

  // End conditions
  const end = raw['endConditions']
  if (!isPlainRecord(end)) {
    addError(errors, 'invalidEndCondition', ['endConditions'], 'endConditions must be an object.')
  } else {
    checkAllowedKeys(
      end,
      new Set(['tickLimit', 'allowManualStop', 'completionCondition', 'tiePolicy', 'scoreTieBreaker', 'progressTieBreaker']),
      ['endConditions'],
      errors,
    )
    if (end['tickLimit'] !== null && !TickSchema.min(1).safeParse(end['tickLimit']).success) {
      addError(errors, 'invalidEndCondition', ['endConditions', 'tickLimit'], `tickLimit must be null (unlimited) or an integer in 1..${LIMITS.tick}.`)
    }
    if (typeof end['allowManualStop'] !== 'boolean') {
      addError(errors, 'invalidEndCondition', ['endConditions', 'allowManualStop'], 'allowManualStop must be a boolean.')
    }
    if (typeof end['completionCondition'] !== 'string' || !VALID_COMPLETION.has(end['completionCondition'])) {
      addError(errors, 'invalidEndCondition', ['endConditions', 'completionCondition'], `Unsupported completionCondition '${String(end['completionCondition'])}'.`)
    }
    if (typeof end['tiePolicy'] !== 'string' || !VALID_TIE_POLICY.has(end['tiePolicy'])) {
      addError(errors, 'invalidEndCondition', ['endConditions', 'tiePolicy'], `Unsupported tiePolicy '${String(end['tiePolicy'])}'.`)
    }
    if (typeof end['scoreTieBreaker'] !== 'string' || !VALID_SCORE_TIE_BREAKER.has(end['scoreTieBreaker'])) {
      addError(errors, 'invalidEndCondition', ['endConditions', 'scoreTieBreaker'], `Unsupported scoreTieBreaker '${String(end['scoreTieBreaker'])}'.`)
    }
    if (typeof end['progressTieBreaker'] !== 'string' || !VALID_PROGRESS_TIE_BREAKER.has(end['progressTieBreaker'])) {
      addError(errors, 'invalidEndCondition', ['endConditions', 'progressTieBreaker'], `Unsupported progressTieBreaker '${String(end['progressTieBreaker'])}'.`)
    }
  }

  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, ruleset: raw as unknown as CourseRulesetSpec }
}
