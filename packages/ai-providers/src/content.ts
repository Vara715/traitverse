import { AI_LIMITS, inspectJsonBoundary, isPlainRecord, issue } from './limits'
import type { ValidationIssue, ValidationResult } from './limits'
import { DIMENSION_SET, parseEffect, parsePredicateRoot, visitPredicate } from './predicates'
import type { Effect, Predicate } from './predicates'

export const CONTENT_ID = /^[a-z][a-z0-9_-]{0,47}$/
export const COLOR = /^#[0-9a-fA-F]{6}$/
export const OBJECT_KINDS = Object.freeze([
  'wall', 'gate', 'switch', 'resource', 'goal', 'checkpoint', 'rest', 'puzzle',
] as const)
export type ObjectKind = typeof OBJECT_KINDS[number]
const OBJECT_KIND_SET: ReadonlySet<string> = new Set(OBJECT_KINDS)

export interface TraitModifier {
  readonly dimension: string
  readonly value: number
}

export interface TraitDefinition {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly color: string
  readonly modifiers: readonly TraitModifier[]
}

export interface CharacterTraitAssignment {
  readonly traitId: string
  readonly intensity: number
}

export interface CharacterTemplate {
  readonly id: string
  readonly name: string
  readonly color: string
  readonly traits: readonly CharacterTraitAssignment[]
}

export interface Point {
  readonly x: number
  readonly y: number
}

export interface WorldObject {
  readonly id: string
  readonly kind: ObjectKind
  readonly position: Point
  readonly width: number
  readonly height: number
  readonly active: boolean
  readonly actionIds: readonly string[]
}

export interface Objective {
  readonly id: string
  readonly name: string
  readonly completeWhen: Predicate
}

export interface ActionDefinition {
  readonly id: string
  readonly name: string
  readonly handler: 'move' | 'interact' | 'rest' | 'wait'
  readonly precondition: Predicate
  readonly effects: readonly Effect[]
  readonly durationTicks: number
  readonly energyCost: number
  readonly interruptible: boolean
}

export interface Scenario {
  readonly id: string
  readonly name: string
  readonly width: number
  readonly height: number
  readonly tickLimit: number | null
  readonly objects: readonly WorldObject[]
  readonly starts: readonly { readonly templateId: string; readonly position: Point }[]
  readonly objectives: readonly Objective[]
}

export interface SpawnSlot {
  readonly slot: number
  readonly label: string
  readonly defaultTemplateId: string | null
  readonly position: Point
  readonly defaultTeamId: string | null
}

export interface RouteDefinition {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly difficulty: 'easy' | 'medium' | 'hard'
  readonly estimatedLength: number
  readonly requiresSwitchId: string | null
  readonly checkpointIds: readonly string[]
  readonly objectIds: readonly string[]
  readonly waypoints: readonly Point[]
}

export interface MapDefinition {
  readonly kind: 'map'
  readonly mapVersion: 1
  readonly id: string
  readonly name: string
  readonly description: string
  readonly width: number
  readonly height: number
  readonly minParticipants: number
  readonly maxParticipants: number
  readonly defaultParticipantCount: number
  readonly defaultSpawnSlots: readonly SpawnSlot[]
  readonly extraSpawnSlots: readonly SpawnSlot[]
  readonly objects: readonly WorldObject[]
  readonly checkpointOrder: readonly string[]
  readonly laneCheckpointIds: readonly string[]
  readonly convergenceCheckpointId: string
  readonly goalObjectId: string
  readonly routes: readonly RouteDefinition[]
  readonly objectSemantics: Readonly<Record<string, string>>
  readonly endConditions: Readonly<Record<string, unknown>>
}

export interface TraitsArtifact {
  readonly traits: readonly TraitDefinition[]
  readonly characters: readonly CharacterTemplate[]
}

export interface ScenarioArtifact {
  readonly scenario: Scenario
  readonly traits?: readonly TraitDefinition[]
  readonly characters?: readonly CharacterTemplate[]
}

export interface MapArtifact {
  readonly map: MapDefinition
}

export interface DialogueParaphraseArtifact {
  readonly text: string
}

class Reader {
  readonly issues: ValidationIssue[] = []
  readonly path: readonly (string | number)[]
  constructor(path: readonly (string | number)[]) {
    this.path = path
  }

  child(...segment: (string | number)[]): readonly (string | number)[] {
    return [...this.path, ...segment]
  }

  record(value: unknown, allowed: readonly string[], path: readonly (string | number)[] = this.path): Record<string, unknown> | null {
    if (!isPlainRecord(value)) {
      this.issues.push(issue(path, 'Expected a plain object'))
      return null
    }
    const before = this.issues.length
    for (const key of Object.keys(value)) {
      if (!allowed.includes(key)) this.issues.push(issue([...path, key], `Unexpected field '${key}'`))
    }
    return this.issues.length === before ? value : null
  }

  string(value: unknown, path: readonly (string | number)[], max: number, pattern?: RegExp, min = 1): string | null {
    if (typeof value !== 'string' || value.length < min || value.length > max || (pattern !== undefined && !pattern.test(value))) {
      this.issues.push(issue(path, `Expected a string of ${min}..${max} characters${pattern !== undefined ? ' matching the required format' : ''}`))
      return null
    }
    return value
  }

  id(value: unknown, path: readonly (string | number)[]): string | null {
    return this.string(value, path, 48, CONTENT_ID)
  }

  number(value: unknown, path: readonly (string | number)[], min: number, max: number, integer = false): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
      this.issues.push(issue(path, `Expected a finite ${integer ? 'integer' : 'number'} in ${min}..${max}`))
      return null
    }
    return value
  }

  boolean(value: unknown, path: readonly (string | number)[]): boolean | null {
    if (typeof value !== 'boolean') {
      this.issues.push(issue(path, 'Expected a boolean'))
      return null
    }
    return value
  }

  literal<V extends string | number | boolean | null>(value: unknown, expected: V, path: readonly (string | number)[]): V | null {
    if (value !== expected) {
      this.issues.push(issue(path, `Expected ${JSON.stringify(expected)}`))
      return null
    }
    return expected
  }

  array(value: unknown, path: readonly (string | number)[], max: number, min = 0): readonly unknown[] | null {
    if (!Array.isArray(value) || value.length < min || value.length > max) {
      this.issues.push(issue(path, `Expected an array of ${min}..${max} items`))
      return null
    }
    return value
  }

  point(value: unknown, path: readonly (string | number)[] = this.path): Point | null {
    const obj = this.record(value, ['x', 'y'], path)
    if (obj === null) return null
    const x = this.number(obj['x'], [...path, 'x'], 0, AI_LIMITS.maxJsonArrayItems * 1000)
    const y = this.number(obj['y'], [...path, 'y'], 0, AI_LIMITS.maxJsonArrayItems * 1000)
    return x === null || y === null ? null : { x, y }
  }
}

const GEOMETRY_EPSILON = 1e-9

function pointInsideRect(point: Point, rect: Pick<WorldObject, 'position' | 'width' | 'height'>): boolean {
  return (
    point.x >= rect.position.x - GEOMETRY_EPSILON &&
    point.x <= rect.position.x + rect.width + GEOMETRY_EPSILON &&
    point.y >= rect.position.y - GEOMETRY_EPSILON &&
    point.y <= rect.position.y + rect.height + GEOMETRY_EPSILON
  )
}

function rectsOverlapStrict(a: Pick<WorldObject, 'position' | 'width' | 'height'>, b: Pick<WorldObject, 'position' | 'width' | 'height'>): boolean {
  const overlapX = Math.min(a.position.x + a.width, b.position.x + b.width) - Math.max(a.position.x, b.position.x)
  const overlapY = Math.min(a.position.y + a.height, b.position.y + b.height) - Math.max(a.position.y, b.position.y)
  return overlapX > GEOMETRY_EPSILON && overlapY > GEOMETRY_EPSILON
}

function segmentIntersectsRect(a: Point, b: Point, rect: Pick<WorldObject, 'position' | 'width' | 'height'>): boolean {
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

function unique(ids: readonly string[], reader: Reader, path: readonly (string | number)[], label: string): void {
  const seen = new Set<string>()
  ids.forEach((id, i) => {
    if (seen.has(id)) reader.issues.push(issue([...path, i], `Duplicate ${label} '${id}'`))
    seen.add(id)
  })
}

export function parseTraitDefinition(value: unknown, path: readonly (string | number)[] = []): ValidationResult<TraitDefinition> {
  const reader = new Reader(path)
  const raw = reader.record(value, ['id', 'name', 'description', 'color', 'modifiers'])
  if (raw === null) return { ok: false, issues: reader.issues }
  const id = reader.id(raw['id'], reader.child('id'))
  const name = reader.string(raw['name'], reader.child('name'), 80)
  const description = reader.string(raw['description'], reader.child('description'), 512, undefined, 0)
  const color = reader.string(raw['color'], reader.child('color'), 7, COLOR)
  const mods = reader.array(raw['modifiers'], reader.child('modifiers'), AI_LIMITS.maxModifiers)
  const modifiers: TraitModifier[] = []
  if (mods !== null) {
    const dimensions: string[] = []
    mods.forEach((entry, i) => {
      const itemPath = reader.child('modifiers', i)
      const mod = reader.record(entry, ['dimension', 'value'], itemPath)
      if (mod === null) return
      const dimension = reader.string(mod['dimension'], [...itemPath, 'dimension'], 32)
      const modifierValue = reader.number(mod['value'], [...itemPath, 'value'], -1, 1)
      if (dimension !== null && !DIMENSION_SET.has(dimension)) {
        reader.issues.push(issue([...itemPath, 'dimension'], `Unknown dimension '${dimension}'`))
      }
      if (dimension !== null && modifierValue !== null) {
        dimensions.push(dimension)
        modifiers.push({ dimension, value: modifierValue })
      }
    })
    unique(dimensions, reader, reader.child('modifiers'), 'modifier dimension')
  }
  if (reader.issues.length > 0) return { ok: false, issues: reader.issues }
  return {
    ok: true,
    value: { id: id!, name: name!, description: description!, color: color!, modifiers },
  }
}

export function parseCharacterTemplate(value: unknown, path: readonly (string | number)[] = []): ValidationResult<CharacterTemplate> {
  const reader = new Reader(path)
  const raw = reader.record(value, ['id', 'name', 'color', 'traits'])
  if (raw === null) return { ok: false, issues: reader.issues }
  const id = reader.id(raw['id'], reader.child('id'))
  const name = reader.string(raw['name'], reader.child('name'), 80)
  const color = reader.string(raw['color'], reader.child('color'), 7, COLOR)
  const traitsRaw = reader.array(raw['traits'], reader.child('traits'), AI_LIMITS.maxTraits, 1)
  const traits: CharacterTraitAssignment[] = []
  if (traitsRaw !== null) {
    const traitIds: string[] = []
    traitsRaw.forEach((entry, i) => {
      const itemPath = reader.child('traits', i)
      const item = reader.record(entry, ['traitId', 'intensity'], itemPath)
      if (item === null) return
      const traitId = reader.id(item['traitId'], [...itemPath, 'traitId'])
      const intensity = reader.number(item['intensity'], [...itemPath, 'intensity'], 0, 1)
      if (traitId !== null && intensity !== null) {
        traitIds.push(traitId)
        traits.push({ traitId, intensity })
      }
    })
    unique(traitIds, reader, reader.child('traits'), 'traitId')
  }
  if (reader.issues.length > 0) return { ok: false, issues: reader.issues }
  return { ok: true, value: { id: id!, name: name!, color: color!, traits } }
}

export function parseWorldObject(value: unknown, path: readonly (string | number)[] = []): ValidationResult<WorldObject> {
  const reader = new Reader(path)
  const raw = reader.record(value, ['id', 'kind', 'position', 'width', 'height', 'active', 'actionIds'])
  if (raw === null) return { ok: false, issues: reader.issues }
  const id = reader.id(raw['id'], reader.child('id'))
  const kind = raw['kind']
  if (typeof kind !== 'string' || !OBJECT_KIND_SET.has(kind)) {
    reader.issues.push(issue(reader.child('kind'), 'Unknown object kind'))
  }
  const position = reader.point(raw['position'], reader.child('position'))
  const width = reader.number(raw['width'], reader.child('width'), 0.0001, 16_384)
  const height = reader.number(raw['height'], reader.child('height'), 0.0001, 16_384)
  const active = reader.boolean(raw['active'], reader.child('active'))
  const actionsRaw = reader.array(raw['actionIds'], reader.child('actionIds'), 64)
  const actionIds: string[] = []
  if (actionsRaw !== null) {
    actionsRaw.forEach((action, i) => {
      const parsed = reader.id(action, reader.child('actionIds', i))
      if (parsed !== null) actionIds.push(parsed)
    })
    unique(actionIds, reader, reader.child('actionIds'), 'actionId')
  }
  if (reader.issues.length > 0) return { ok: false, issues: reader.issues }
  return {
    ok: true,
    value: { id: id!, kind: kind as ObjectKind, position: position!, width: width!, height: height!, active: active!, actionIds },
  }
}

function parseObjective(value: unknown, path: readonly (string | number)[]): ValidationResult<Objective> {
  const reader = new Reader(path)
  const raw = reader.record(value, ['id', 'name', 'completeWhen'])
  if (raw === null) return { ok: false, issues: reader.issues }
  const id = reader.id(raw['id'], [...path, 'id'])
  const name = reader.string(raw['name'], [...path, 'name'], 80)
  const predicate = parsePredicateRoot(raw['completeWhen'], [...path, 'completeWhen'])
  if (!predicate.ok) reader.issues.push(...predicate.issues)
  if (reader.issues.length > 0 || !predicate.ok) return { ok: false, issues: reader.issues }
  return { ok: true, value: { id: id!, name: name!, completeWhen: predicate.value } }
}

export function parseScenario(value: unknown, path: readonly (string | number)[] = []): ValidationResult<Scenario> {
  const reader = new Reader(path)
  const raw = reader.record(value, ['id', 'name', 'width', 'height', 'tickLimit', 'objects', 'starts', 'objectives'])
  if (raw === null) return { ok: false, issues: reader.issues }
  const id = reader.id(raw['id'], reader.child('id'))
  const name = reader.string(raw['name'], reader.child('name'), 80)
  const width = reader.number(raw['width'], reader.child('width'), 1, 16_384)
  const height = reader.number(raw['height'], reader.child('height'), 1, 16_384)
  let tickLimit: number | null = null
  if (raw['tickLimit'] !== null) {
    const parsed = reader.number(raw['tickLimit'], reader.child('tickLimit'), 1, 2_147_483_647, true)
    tickLimit = parsed
  }
  const objectsRaw = reader.array(raw['objects'], reader.child('objects'), AI_LIMITS.maxScenarioObjects)
  const startsRaw = reader.array(raw['starts'], reader.child('starts'), AI_LIMITS.maxStarts, 2)
  const objectivesRaw = reader.array(raw['objectives'], reader.child('objectives'), AI_LIMITS.maxObjectives, 1)
  const objects: WorldObject[] = []
  if (objectsRaw !== null) {
    objectsRaw.forEach((entry, i) => {
      const parsed = parseWorldObject(entry, reader.child('objects', i))
      if (parsed.ok) objects.push(parsed.value)
      else reader.issues.push(...parsed.issues)
    })
  }
  const starts: { readonly templateId: string; readonly position: Point }[] = []
  if (startsRaw !== null) {
    startsRaw.forEach((entry, i) => {
      const itemPath = reader.child('starts', i)
      const item = reader.record(entry, ['templateId', 'position'], itemPath)
      if (item === null) return
      const templateId = reader.id(item['templateId'], [...itemPath, 'templateId'])
      const position = reader.point(item['position'], [...itemPath, 'position'])
      if (templateId !== null && position !== null) starts.push({ templateId, position })
    })
    unique(starts.map(s => s.templateId), reader, reader.child('starts'), 'templateId')
  }
  const objectives: Objective[] = []
  if (objectivesRaw !== null) {
    objectivesRaw.forEach((entry, i) => {
      const parsed = parseObjective(entry, reader.child('objectives', i))
      if (parsed.ok) objectives.push(parsed.value)
      else reader.issues.push(...parsed.issues)
    })
  }
  const objectIds = new Set(objects.map(o => o.id))
  unique(objects.map(o => o.id), reader, reader.child('objects'), 'object id')
  unique(objectives.map(o => o.id), reader, reader.child('objectives'), 'objective id')
  if (width !== null && height !== null) {
    objects.forEach((obj, i) => {
      if (obj.position.x + obj.width > width || obj.position.y + obj.height > height) {
        reader.issues.push(issue(reader.child('objects', i, 'position'), 'Object extends beyond the scenario'))
      }
    })
    starts.forEach((start, i) => {
      if (start.position.x > width || start.position.y > height) {
        reader.issues.push(issue(reader.child('starts', i, 'position'), 'Start outside scenario'))
      }
    })
  }
  for (let i = 0; i < objects.length; i += 1) {
    const a = objects[i]!
    const aSolid = (a.kind === 'wall' || a.kind === 'gate') && a.active
    if (!aSolid) continue
    for (let j = i + 1; j < objects.length; j += 1) {
      const b = objects[j]!
      if (((b.kind === 'wall' || b.kind === 'gate') && b.active) && rectsOverlapStrict(a, b)) {
        reader.issues.push(issue(reader.child('objects', j, 'position'), `Solid object '${b.id}' overlaps solid object '${a.id}'`))
      }
    }
  }
  objectives.forEach((objective, i) => {
    visitPredicate(objective.completeWhen, (node, path) => {
      if ('objectId' in node && !objectIds.has(node.objectId)) {
        reader.issues.push(issue([...reader.child('objectives', i), ...path, 'objectId'], `Unknown object '${node.objectId}'`))
      }
    })
  })
  if (reader.issues.length > 0) return { ok: false, issues: reader.issues }
  return {
    ok: true,
    value: { id: id!, name: name!, width: width!, height: height!, tickLimit, objects, starts, objectives },
  }
}

function parseSpawnSlot(value: unknown, path: readonly (string | number)[]): ValidationResult<SpawnSlot> {
  const reader = new Reader(path)
  const raw = reader.record(value, ['slot', 'label', 'defaultTemplateId', 'position', 'defaultTeamId'])
  if (raw === null) return { ok: false, issues: reader.issues }
  const slot = reader.number(raw['slot'], [...path, 'slot'], 1, AI_LIMITS.maxStarts, true)
  const label = reader.string(raw['label'], [...path, 'label'], 80)
  const template = raw['defaultTemplateId'] === null ? null : reader.id(raw['defaultTemplateId'], [...path, 'defaultTemplateId'])
  const position = reader.point(raw['position'], [...path, 'position'])
  const team = raw['defaultTeamId'] === null ? null : reader.id(raw['defaultTeamId'], [...path, 'defaultTeamId'])
  if (reader.issues.length > 0) return { ok: false, issues: reader.issues }
  return { ok: true, value: { slot: slot!, label: label!, defaultTemplateId: template, position: position!, defaultTeamId: team } }
}

function parseRoute(value: unknown, path: readonly (string | number)[]): ValidationResult<RouteDefinition> {
  const reader = new Reader(path)
  const allowed = ['id', 'name', 'description', 'difficulty', 'estimatedLength', 'requiresSwitchId', 'checkpointIds', 'objectIds', 'waypoints']
  const raw = reader.record(value, allowed, path)
  if (raw === null) return { ok: false, issues: reader.issues }
  const id = reader.id(raw['id'], [...path, 'id'])
  const name = reader.string(raw['name'], [...path, 'name'], 80)
  const description = reader.string(raw['description'], [...path, 'description'], 512, undefined, 0)
  const difficulty = raw['difficulty']
  if (difficulty !== 'easy' && difficulty !== 'medium' && difficulty !== 'hard') {
    reader.issues.push(issue([...path, 'difficulty'], 'Expected easy, medium, or hard'))
  }
  const estimatedLength = reader.number(raw['estimatedLength'], [...path, 'estimatedLength'], 0.0001, 100_000)
  const switchId = raw['requiresSwitchId'] === null ? null : reader.id(raw['requiresSwitchId'], [...path, 'requiresSwitchId'])
  const readIds = (entry: unknown, key: string, max: number, min = 0): string[] | null => {
    const items = reader.array(entry, [...path, key], max, min)
    if (items === null) return null
    const result: string[] = []
    items.forEach((item, i) => {
      const id = reader.id(item, [...path, key, i])
      if (id !== null) result.push(id)
    })
    return result
  }
  const checkpointIds = readIds(raw['checkpointIds'], 'checkpointIds', AI_LIMITS.maxObjectives, 1)
  const objectIds = readIds(raw['objectIds'], 'objectIds', AI_LIMITS.maxScenarioObjects, 0)
  const waypointsRaw = reader.array(raw['waypoints'], [...path, 'waypoints'], AI_LIMITS.maxJsonArrayItems, 2)
  const waypoints: Point[] = []
  if (waypointsRaw !== null) {
    waypointsRaw.forEach((entry, i) => {
      const point = reader.point(entry, [...path, 'waypoints', i])
      if (point !== null) waypoints.push(point)
    })
  }
  if (reader.issues.length > 0) return { ok: false, issues: reader.issues }
  return {
    ok: true,
    value: {
      id: id!, name: name!, description: description!, difficulty: difficulty as 'easy' | 'medium' | 'hard',
      estimatedLength: estimatedLength!, requiresSwitchId: switchId,
      checkpointIds: checkpointIds!, objectIds: objectIds!, waypoints,
    },
  }
}

export function parseMapDefinition(value: unknown, path: readonly (string | number)[] = []): ValidationResult<MapDefinition> {
  const reader = new Reader(path)
  const allowed = [
    'kind', 'mapVersion', 'id', 'name', 'description', 'width', 'height', 'minParticipants', 'maxParticipants',
    'defaultParticipantCount', 'defaultSpawnSlots', 'extraSpawnSlots', 'objects', 'checkpointOrder',
    'laneCheckpointIds', 'convergenceCheckpointId', 'goalObjectId', 'routes', 'objectSemantics', 'endConditions',
  ]
  const raw = reader.record(value, allowed)
  if (raw === null) return { ok: false, issues: reader.issues }
  const kind = reader.literal(raw['kind'], 'map', reader.child('kind'))
  const mapVersion = reader.literal(raw['mapVersion'], 1, reader.child('mapVersion'))
  const id = reader.id(raw['id'], reader.child('id'))
  const name = reader.string(raw['name'], reader.child('name'), 80)
  const description = reader.string(raw['description'], reader.child('description'), 512, undefined, 0)
  const width = reader.number(raw['width'], reader.child('width'), 1, 16_384)
  const height = reader.number(raw['height'], reader.child('height'), 1, 16_384)
  const minParticipants = reader.number(raw['minParticipants'], reader.child('minParticipants'), 2, 10, true)
  const maxParticipants = reader.number(raw['maxParticipants'], reader.child('maxParticipants'), 2, 10, true)
  const defaultParticipantCount = reader.number(raw['defaultParticipantCount'], reader.child('defaultParticipantCount'), 2, 10, true)
  if (minParticipants !== null && maxParticipants !== null && minParticipants > maxParticipants) {
    reader.issues.push(issue(reader.child('minParticipants'), 'minParticipants exceeds maxParticipants'))
  }
  const REQUIRED_SEMANTICS: Readonly<Record<ObjectKind, string>> = {
    wall: 'solidWhenActive',
    gate: 'blockingWhenActive',
    switch: 'pressedWhenActive',
    resource: 'availableWhenActive',
    puzzle: 'unsolvedWhenActive',
    rest: 'availableWhenActive',
    checkpoint: 'armedWhenActive',
    goal: 'openWhenActive',
  }
  const VALID_TIE_POLICIES: ReadonlySet<string> = new Set(['competition', 'dense'])
  const VALID_COMPLETION_CONDITIONS: ReadonlySet<string> = new Set([
    'allActiveFinished', 'firstFinished', 'teamCompleted', 'allTeamsCompleted', 'lastActive', 'never',
  ])
  if (minParticipants !== null && maxParticipants !== null && defaultParticipantCount !== null) {
    if (defaultParticipantCount < minParticipants || defaultParticipantCount > maxParticipants) {
      reader.issues.push(issue(reader.child('defaultParticipantCount'), 'defaultParticipantCount must be within minParticipants..maxParticipants'))
    }
  }
  const parseSlots = (entry: unknown, key: string): SpawnSlot[] => {
    const items = reader.array(entry, reader.child(key), AI_LIMITS.maxStarts)
    if (items === null) return []
    const result: SpawnSlot[] = []
    items.forEach((item, i) => {
      const parsed = parseSpawnSlot(item, reader.child(key, i))
      if (parsed.ok) result.push(parsed.value)
      else reader.issues.push(...parsed.issues)
    })
    return result
  }
  const defaultSpawnSlots = parseSlots(raw['defaultSpawnSlots'], 'defaultSpawnSlots')
  const extraSpawnSlots = parseSlots(raw['extraSpawnSlots'], 'extraSpawnSlots')
  const objectsRaw = reader.array(raw['objects'], reader.child('objects'), AI_LIMITS.maxScenarioObjects, 1)
  const objects: WorldObject[] = []
  if (objectsRaw !== null) {
    objectsRaw.forEach((entry, i) => {
      const parsed = parseWorldObject(entry, reader.child('objects', i))
      if (parsed.ok) objects.push(parsed.value)
      else reader.issues.push(...parsed.issues)
    })
  }
  const readIdList = (entry: unknown, key: string, min = 1): string[] => {
    const items = reader.array(entry, reader.child(key), AI_LIMITS.maxScenarioObjects, min)
    if (items === null) return []
    const result: string[] = []
    items.forEach((item, i) => {
      const id = reader.id(item, reader.child(key, i))
      if (id !== null) result.push(id)
    })
    return result
  }
  const checkpointOrder = readIdList(raw['checkpointOrder'], 'checkpointOrder')
  const laneCheckpointIds = readIdList(raw['laneCheckpointIds'], 'laneCheckpointIds')
  const convergenceCheckpointId = reader.id(raw['convergenceCheckpointId'], reader.child('convergenceCheckpointId'))
  const goalObjectId = reader.id(raw['goalObjectId'], reader.child('goalObjectId'))
  const routesRaw = reader.array(raw['routes'], reader.child('routes'), 16, 1)
  const routes: RouteDefinition[] = []
  if (routesRaw !== null) {
    routesRaw.forEach((entry, i) => {
      const parsed = parseRoute(entry, reader.child('routes', i))
      if (parsed.ok) routes.push(parsed.value)
      else reader.issues.push(...parsed.issues)
    })
  }
  const semantics = reader.record(raw['objectSemantics'], [...OBJECT_KINDS], reader.child('objectSemantics'))
  if (semantics !== null) {
    for (const objectKind of OBJECT_KINDS) {
      if (semantics[objectKind] !== REQUIRED_SEMANTICS[objectKind]) {
        reader.issues.push(issue(reader.child('objectSemantics', objectKind), `Expected '${REQUIRED_SEMANTICS[objectKind]}'`))
      }
    }
  }
  const endConditions = reader.record(raw['endConditions'], [
    'defaultTickLimit', 'allowManualStop', 'allowUnlimited', 'tiePolicy', 'incompleteStatus', 'completionCondition',
  ], reader.child('endConditions'))
  if (endConditions !== null) {
    const defaultTickLimit = endConditions['defaultTickLimit']
    if (defaultTickLimit !== null) {
      reader.number(defaultTickLimit, reader.child('endConditions', 'defaultTickLimit'), 1, 2_147_483_647, true)
    }
    reader.boolean(endConditions['allowManualStop'], reader.child('endConditions', 'allowManualStop'))
    reader.boolean(endConditions['allowUnlimited'], reader.child('endConditions', 'allowUnlimited'))
    const tiePolicy = endConditions['tiePolicy']
    if (typeof tiePolicy !== 'string' || !VALID_TIE_POLICIES.has(tiePolicy)) {
      reader.issues.push(issue(reader.child('endConditions', 'tiePolicy'), 'Expected competition or dense'))
    }
    reader.literal(endConditions['incompleteStatus'], 'dnf', reader.child('endConditions', 'incompleteStatus'))
    const completionCondition = endConditions['completionCondition']
    if (typeof completionCondition !== 'string' || !VALID_COMPLETION_CONDITIONS.has(completionCondition)) {
      reader.issues.push(issue(reader.child('endConditions', 'completionCondition'), 'Unsupported completionCondition'))
    }
  }
  const objectsById = new Map(objects.map(o => [o.id, o]))
  const walls = objects.filter(o => o.kind === 'wall' && o.active)
  unique(objects.map(o => o.id), reader, reader.child('objects'), 'object id')
  unique(checkpointOrder, reader, reader.child('checkpointOrder'), 'checkpoint id')
  unique(routes.map(r => r.id), reader, reader.child('routes'), 'route id')
  const seenSlots = new Set<number>()
  const checkSlots = (slots: readonly SpawnSlot[], key: string): void => {
    slots.forEach((slot, i) => {
      if (seenSlots.has(slot.slot)) {
        reader.issues.push(issue(reader.child(key, i, 'slot'), `Duplicate spawn slot ${slot.slot}`))
      }
      seenSlots.add(slot.slot)
      if (width !== null && height !== null && (slot.position.x > width || slot.position.y > height)) {
        reader.issues.push(issue(reader.child(key, i, 'position'), 'Spawn slot lies outside map bounds'))
      }
      for (const wall of walls) {
        if (pointInsideRect(slot.position, wall)) {
          reader.issues.push(issue(reader.child(key, i, 'position'), `Spawn slot ${slot.slot} overlaps wall '${wall.id}'`))
        }
      }
    })
  }
  checkSlots(defaultSpawnSlots, 'defaultSpawnSlots')
  checkSlots(extraSpawnSlots, 'extraSpawnSlots')
  if (width !== null && height !== null) {
    objects.forEach((obj, i) => {
      if (obj.position.x + obj.width > width || obj.position.y + obj.height > height) {
        reader.issues.push(issue(reader.child('objects', i, 'position'), 'Object extends beyond the map'))
      }
    })
  }
  for (let i = 0; i < objects.length; i += 1) {
    const a = objects[i]!
    const aSolid = (a.kind === 'wall' || a.kind === 'gate') && a.active
    if (!aSolid) continue
    for (let j = i + 1; j < objects.length; j += 1) {
      const b = objects[j]!
      if (((b.kind === 'wall' || b.kind === 'gate') && b.active) && rectsOverlapStrict(a, b)) {
        reader.issues.push(issue(reader.child('objects', j, 'position'), `Solid object '${b.id}' overlaps solid object '${a.id}'`))
      }
    }
  }
  const knownObjects = (ids: readonly string[], key: readonly (string | number)[], kind?: ObjectKind): void => {
    ids.forEach((objectId, i) => {
      const obj = objectsById.get(objectId)
      if (obj === undefined) reader.issues.push(issue([...key, i], `Unknown object '${objectId}'`))
      else if (kind !== undefined && obj.kind !== kind) reader.issues.push(issue([...key, i], `Expected '${kind}' object`))
    })
  }
  knownObjects(checkpointOrder, reader.child('checkpointOrder'), 'checkpoint')
  knownObjects(laneCheckpointIds, reader.child('laneCheckpointIds'), 'checkpoint')
  knownObjects(convergenceCheckpointId === null ? [] : [convergenceCheckpointId], reader.child('convergenceCheckpointId'), 'checkpoint')
  knownObjects(goalObjectId === null ? [] : [goalObjectId], reader.child('goalObjectId'), 'goal')
  routes.forEach((route, i) => {
    if (route.requiresSwitchId !== null) {
      const sw = objectsById.get(route.requiresSwitchId)
      if (sw === undefined) reader.issues.push(issue(reader.child('routes', i, 'requiresSwitchId'), `Unknown switch '${route.requiresSwitchId}'`))
      else if (sw.kind !== 'switch') reader.issues.push(issue(reader.child('routes', i, 'requiresSwitchId'), `Expected 'switch' object`))
    }
    knownObjects(route.checkpointIds, reader.child('routes', i, 'checkpointIds'), 'checkpoint')
    knownObjects(route.objectIds, reader.child('routes', i, 'objectIds'))
    route.waypoints.forEach((wp, w) => {
      if (width !== null && height !== null && (wp.x > width || wp.y > height)) {
        reader.issues.push(issue(reader.child('routes', i, 'waypoints', w), 'Waypoint lies outside map bounds'))
      }
      for (const wall of walls) {
        if (pointInsideRect(wp, wall)) {
          reader.issues.push(issue(reader.child('routes', i, 'waypoints', w), `Waypoint lies inside wall '${wall.id}'`))
        }
      }
      if (w > 0) {
        const prev = route.waypoints[w - 1]!
        for (const wall of walls) {
          if (segmentIntersectsRect(prev, wp, wall)) {
            reader.issues.push(issue(reader.child('routes', i, 'waypoints', w), `Route segment intersects wall '${wall.id}'`))
          }
        }
      }
    })
  })
  if (defaultParticipantCount !== null && defaultSpawnSlots.length !== defaultParticipantCount) {
    reader.issues.push(issue(reader.child('defaultSpawnSlots'), 'Default spawn slot count differs from defaultParticipantCount'))
  }
  if (maxParticipants !== null && defaultSpawnSlots.length + extraSpawnSlots.length < maxParticipants) {
    reader.issues.push(issue(reader.child('extraSpawnSlots'), 'Not enough spawn slots for maxParticipants'))
  }
  if (reader.issues.length > 0) return { ok: false, issues: reader.issues }
  return {
    ok: true,
    value: {
      kind: kind!, mapVersion: mapVersion!, id: id!, name: name!, description: description!,
      width: width!, height: height!, minParticipants: minParticipants!, maxParticipants: maxParticipants!,
      defaultParticipantCount: defaultParticipantCount!, defaultSpawnSlots, extraSpawnSlots, objects,
      checkpointOrder, laneCheckpointIds, convergenceCheckpointId: convergenceCheckpointId!,
      goalObjectId: goalObjectId!, routes,
      objectSemantics: semantics as Readonly<Record<string, string>>,
      endConditions: endConditions as Readonly<Record<string, unknown>>,
    },
  }
}

function boundedInput(value: unknown, path: readonly (string | number)[]): readonly ValidationIssue[] {
  return inspectJsonBoundary(value, AI_LIMITS.maxOutputBytes).map(entry => issue([...path, ...entry.path], entry.message))
}

export function validateTraitsArtifact(value: unknown): ValidationResult<TraitsArtifact> {
  const boundary = boundedInput(value, [])
  if (boundary.length > 0) return { ok: false, issues: boundary }
  const reader = new Reader([])
  const raw = reader.record(value, ['traits', 'characters'])
  if (raw === null) return { ok: false, issues: reader.issues }
  const traitsRaw = reader.array(raw['traits'], ['traits'], AI_LIMITS.maxTraits, 1)
  const charactersRaw = reader.array(raw['characters'], ['characters'], AI_LIMITS.maxCharacters, 2)
  const traits: TraitDefinition[] = []
  const characters: CharacterTemplate[] = []
  if (traitsRaw !== null) {
    traitsRaw.forEach((entry, i) => {
      const parsed = parseTraitDefinition(entry, ['traits', i])
      if (parsed.ok) traits.push(parsed.value)
      else reader.issues.push(...parsed.issues)
    })
  }
  if (charactersRaw !== null) {
    charactersRaw.forEach((entry, i) => {
      const parsed = parseCharacterTemplate(entry, ['characters', i])
      if (parsed.ok) characters.push(parsed.value)
      else reader.issues.push(...parsed.issues)
    })
  }
  const traitIds = new Set(traits.map(t => t.id))
  unique(traits.map(t => t.id), reader, ['traits'], 'trait id')
  unique(characters.map(c => c.id), reader, ['characters'], 'character id')
  characters.forEach((character, i) => {
    character.traits.forEach((assignment, j) => {
      if (!traitIds.has(assignment.traitId)) {
        reader.issues.push(issue(['characters', i, 'traits', j, 'traitId'], `Unknown trait '${assignment.traitId}'`))
      }
    })
  })
  if (reader.issues.length > 0) return { ok: false, issues: reader.issues }
  return { ok: true, value: { traits, characters } }
}

export function validateScenarioArtifact(value: unknown): ValidationResult<ScenarioArtifact> {
  const boundary = boundedInput(value, [])
  if (boundary.length > 0) return { ok: false, issues: boundary }
  const reader = new Reader([])
  const raw = reader.record(value, ['scenario', 'traits', 'characters'])
  if (raw === null) return { ok: false, issues: reader.issues }
  const scenario = parseScenario(raw['scenario'], ['scenario'])
  if (!scenario.ok) reader.issues.push(...scenario.issues)
  const traits: TraitDefinition[] = []
  const characters: CharacterTemplate[] = []
  if (raw['traits'] !== undefined) {
    const items = reader.array(raw['traits'], ['traits'], AI_LIMITS.maxTraits, 1)
    if (items !== null) {
      items.forEach((entry, i) => {
        const parsed = parseTraitDefinition(entry, ['traits', i])
        if (parsed.ok) traits.push(parsed.value)
        else reader.issues.push(...parsed.issues)
      })
    }
  }
  if (raw['characters'] !== undefined) {
    const items = reader.array(raw['characters'], ['characters'], AI_LIMITS.maxCharacters, 2)
    if (items !== null) {
      items.forEach((entry, i) => {
        const parsed = parseCharacterTemplate(entry, ['characters', i])
        if (parsed.ok) characters.push(parsed.value)
        else reader.issues.push(...parsed.issues)
      })
    }
  }
  if (traits.length > 0) unique(traits.map(t => t.id), reader, ['traits'], 'trait id')
  if (characters.length > 0) unique(characters.map(c => c.id), reader, ['characters'], 'character id')
  if (scenario.ok) {
    const characterIds = new Set(characters.length > 0 ? characters.map(c => c.id) : scenario.value.starts.map(s => s.templateId))
    if (scenario.value.starts.length !== characterIds.size || scenario.value.starts.some(s => !characterIds.has(s.templateId))) {
      reader.issues.push(issue(['scenario', 'starts'], 'Expected one start per character'))
    }
    if (traits.length > 0) {
      const traitIds = new Set(traits.map(t => t.id))
      characters.forEach((character, i) => {
        character.traits.forEach((assignment, j) => {
          if (!traitIds.has(assignment.traitId)) {
            reader.issues.push(issue(['characters', i, 'traits', j, 'traitId'], `Unknown trait '${assignment.traitId}'`))
          }
        })
      })
    }
  }
  if (reader.issues.length > 0 || !scenario.ok) return { ok: false, issues: reader.issues }
  const artifact: ScenarioArtifact = {
    scenario: scenario.value,
    ...(traits.length > 0 ? { traits } : {}),
    ...(characters.length > 0 ? { characters } : {}),
  }
  return { ok: true, value: artifact }
}

export function validateMapArtifact(value: unknown): ValidationResult<MapArtifact> {
  const boundary = boundedInput(value, [])
  if (boundary.length > 0) return { ok: false, issues: boundary }
  const reader = new Reader([])
  const raw = reader.record(value, ['map'])
  if (raw === null) return { ok: false, issues: reader.issues }
  const map = parseMapDefinition(raw['map'], ['map'])
  if (!map.ok) return { ok: false, issues: [...reader.issues, ...map.issues] }
  return { ok: true, value: { map: map.value } }
}

export function validateDialogueParaphraseArtifact(value: unknown): ValidationResult<DialogueParaphraseArtifact> {
  const boundary = boundedInput(value, [])
  if (boundary.length > 0) return { ok: false, issues: boundary }
  const reader = new Reader([])
  const raw = reader.record(value, ['text'])
  if (raw === null) return { ok: false, issues: reader.issues }
  const text = reader.string(raw['text'], ['text'], AI_LIMITS.maxTextChars, undefined, 1)
  if (text === null || text.trim().length === 0) {
    if (reader.issues.length === 0) reader.issues.push(issue(['text'], 'Paraphrase must not be blank'))
    return { ok: false, issues: reader.issues }
  }
  return { ok: true, value: { text } }
}

export function validateActionDefinition(value: unknown, path: readonly (string | number)[] = []): ValidationResult<ActionDefinition> {
  const boundary = boundedInput(value, path)
  if (boundary.length > 0) return { ok: false, issues: boundary }
  const reader = new Reader(path)
  const raw = reader.record(value, ['id', 'name', 'handler', 'precondition', 'effects', 'durationTicks', 'energyCost', 'interruptible'])
  if (raw === null) return { ok: false, issues: reader.issues }
  const id = reader.id(raw['id'], reader.child('id'))
  const name = reader.string(raw['name'], reader.child('name'), 80)
  const handler = raw['handler']
  if (handler !== 'move' && handler !== 'interact' && handler !== 'rest' && handler !== 'wait') {
    reader.issues.push(issue(reader.child('handler'), 'Unknown action handler'))
  }
  const precondition = parsePredicateRoot(raw['precondition'], reader.child('precondition'))
  if (!precondition.ok) reader.issues.push(...precondition.issues)
  const effectsRaw = reader.array(raw['effects'], reader.child('effects'), 16)
  const effects: Effect[] = []
  if (effectsRaw !== null) {
    effectsRaw.forEach((entry, i) => {
      const effect = parseEffect(entry, reader.child('effects', i))
      if (effect.ok) effects.push(effect.value)
      else reader.issues.push(...effect.issues)
    })
  }
  const durationTicks = reader.number(raw['durationTicks'], reader.child('durationTicks'), 1, 3600, true)
  const energyCost = reader.number(raw['energyCost'], reader.child('energyCost'), 0, 1)
  const interruptible = reader.boolean(raw['interruptible'], reader.child('interruptible'))
  if (reader.issues.length > 0 || !precondition.ok) return { ok: false, issues: reader.issues }
  return {
    ok: true,
    value: { id: id!, name: name!, handler: handler as ActionDefinition['handler'], precondition: precondition.value, effects, durationTicks: durationTicks!, energyCost: energyCost!, interruptible: interruptible! },
  }
}
