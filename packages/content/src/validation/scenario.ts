import { parsePlainJsonBoundary } from '../catalog/inspect'
import { loadConfiguration, loadCourseRuleset } from '../catalog/loader'
import { validateParticipantCount } from '../catalog/validators'
import {
  computeParticipantRadius,
  distanceToRect,
  EPSILON,
  isFinitePoint,
  isPositiveFinite,
  pointDistance,
  pointInsideRect,
  rectInsideBounds,
  rectsOverlapStrict,
  type Point,
  type Rect,
} from './geometry'
import { buildFreeGrid, computeReachability, isRectReachable, type FreeGrid, type ReachGrid } from './grid'
import {
  analyzePrerequisites,
  findPrerequisiteCycles,
  collectPredicateObjectIds,
  evaluatePredicateAbstract,
  findBlockingGates,
  isRecord,
  predicateContradiction,
  type AbstractAction,
  type AbstractObject,
} from './prerequisites'
import {
  error,
  finishValidation,
  fromCatalogError,
  type ValidationIssue,
  type ValidationOptions,
  type ValidationResult,
} from './types'

interface ParsedObject extends Rect {
  readonly index: number
  readonly id: string
  readonly kind: string
  readonly active: boolean
  readonly actionIds: readonly string[]
  readonly validRect: boolean
}

interface ParsedStart {
  readonly index: number
  readonly templateId: string
  readonly position: Point | null
}

interface ParsedAction extends AbstractAction {
  readonly effectsList: readonly unknown[]
  readonly references: readonly string[]
}

interface ParsedTeam {
  readonly index: number
  readonly path: readonly (string | number)[]
  readonly id: string
  readonly members: readonly string[]
}

interface NormalizedScenarioInput {
  readonly scenario: Record<string, unknown>
  readonly root: Record<string, unknown>
  readonly draftLike: boolean
  readonly pathPrefix: readonly (string | number)[]
  readonly characters: readonly Record<string, unknown>[]
  readonly traits: readonly unknown[]
  readonly actions: readonly unknown[]
  readonly seed: unknown
}

function normalizeInput(input: unknown): NormalizedScenarioInput | ValidationIssue[] {
  let parsed = input
  if (typeof parsed === 'string') {
    const boundary = parsePlainJsonBoundary(parsed)
    if (!boundary.ok) return boundary.errors.map(fromCatalogError)
    parsed = boundary.value
  }
  if (!isRecord(parsed)) {
    return [error('invalidSchema', [], 'Scenario configuration must be an object.', 'Provide a configuration or editor draft.')]
  }
  const hasScenario = isRecord(parsed['scenario'])
  const draftLike = parsed['kind'] === 'editor-draft' || (!hasScenario && (
    Array.isArray(parsed['objects']) || Array.isArray(parsed['starts']) || 'width' in parsed
  ))
  const scenario = hasScenario ? parsed['scenario'] as Record<string, unknown> : draftLike ? parsed : {}
  const root = hasScenario ? (isRecord(parsed['scenario']) ? parsed : {}) : parsed
  const characters = Array.isArray(root['characters'])
    ? root['characters'].filter(isRecord)
    : []
  const traits = Array.isArray(root['traits']) ? root['traits'] : []
  const actions = Array.isArray(root['actions']) ? root['actions'] : []
  return {
    scenario,
    root,
    draftLike,
    pathPrefix: hasScenario ? ['scenario'] : [],
    characters,
    traits,
    actions,
    seed: root['seed'],
  }
}

function configCandidate(input: Record<string, unknown>, normalized: NormalizedScenarioInput): Record<string, unknown> {
  const s = normalized.scenario
  return {
    kind: normalized.draftLike ? 'configuration' : input['kind'],
    configVersion: normalized.draftLike ? 1 : input['configVersion'],
    seed: normalized.draftLike ? (typeof normalized.seed === 'number' ? normalized.seed : 0) : input['seed'],
    traits: normalized.draftLike ? normalized.traits : input['traits'],
    characters: normalized.draftLike ? normalized.root['characters'] : input['characters'],
    actions: normalized.draftLike ? normalized.actions : input['actions'],
    scenario: {
      id: s['id'],
      name: s['name'],
      width: s['width'],
      height: s['height'],
      tickLimit: s['tickLimit'],
      objects: s['objects'],
      starts: s['starts'],
      objectives: s['objectives'],
    },
  }
}

function remapCatalogPath(path: readonly (string | number)[], draftLike: boolean): (string | number)[] {
  if (draftLike && path[0] === 'scenario') return path.slice(1)
  return [...path]
}

function parseObjects(raw: unknown, pathPrefix: readonly (string | number)[], issues: ValidationIssue[]): ParsedObject[] {
  if (!Array.isArray(raw)) return []
  const result: ParsedObject[] = []
  raw.forEach((value, index) => {
    if (!isRecord(value)) return
    const id = typeof value['id'] === 'string' ? value['id'] : null
    const kind = typeof value['kind'] === 'string' ? value['kind'] : null
    const position = value['position']
    if (id === null || kind === null) return
    const pos = isFinitePoint(position) ? { x: position.x, y: position.y } : null
    const width = value['width']
    const height = value['height']
    const active = value['active'] === true
    const actionIds = Array.isArray(value['actionIds'])
      ? value['actionIds'].filter((entry): entry is string => typeof entry === 'string')
      : []
    const validRect = pos !== null && typeof width === 'number' && typeof height === 'number' &&
      Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
    if (!validRect && pos !== null) {
      issues.push(error(
        'invalidGeometry',
        [...pathPrefix, 'objects', index, 'position'],
        `Object '${id}' must have positive finite width and height.`,
        'Set width and height to values greater than zero.',
        'semantic',
      ))
    }
    result.push({
      index,
      id,
      kind,
      active,
      actionIds,
      position: pos ?? { x: 0, y: 0 },
      width: typeof width === 'number' && Number.isFinite(width) ? width : 0,
      height: typeof height === 'number' && Number.isFinite(height) ? height : 0,
      validRect,
    })
  })
  return result
}

function parseStarts(raw: unknown): ParsedStart[] {
  if (!Array.isArray(raw)) return []
  const starts: ParsedStart[] = []
  raw.forEach((value, index) => {
    if (!isRecord(value)) return
    const templateId = typeof value['templateId'] === 'string' ? value['templateId'] : `#${index}`
    const position = isFinitePoint(value['position']) ? { x: value['position'].x, y: value['position'].y } : null
    starts.push({ index, templateId, position })
  })
  return starts
}

function parseActions(raw: readonly unknown[]): ParsedAction[] {
  return raw.map((value, index) => {
    if (!isRecord(value)) {
      return {
        id: `#${index}`,
        index,
        handler: '',
        precondition: null,
        effects: [],
        effectsList: [],
        references: [],
      }
    }
    const id = typeof value['id'] === 'string' ? value['id'] : `#${index}`
    const effects = Array.isArray(value['effects']) ? value['effects'] : []
    const refs = new Set<string>()
    for (const ref of collectPredicateObjectIds(value['precondition'])) refs.add(ref)
    for (const effect of effects) {
      if (isRecord(effect) && typeof effect['objectId'] === 'string') refs.add(effect['objectId'])
    }
    return {
      id,
      index,
      handler: typeof value['handler'] === 'string' ? value['handler'] : '',
      precondition: value['precondition'],
      effects,
      effectsList: effects,
      references: [...refs],
    }
  })
}

function parseTeams(
  value: unknown,
  basePath: readonly (string | number)[],
  issues: ValidationIssue[],
): ParsedTeam[] {
  if (!Array.isArray(value)) return []
  const teams: ParsedTeam[] = []
  value.forEach((entry, index) => {
    if (!isRecord(entry)) {
      issues.push(error(
        'invalidTeam',
        [...basePath, 'teams', index],
        `Team entry ${index} must be an object.`,
        'Provide each team as an object with an id and member list.',
        'semantic',
      ))
      return
    }
    const id = typeof entry['id'] === 'string' && entry['id'].length > 0 ? entry['id'] : `#${index}`
    if (id.startsWith('#')) {
      issues.push(error(
        'invalidTeam',
        [...basePath, 'teams', index, 'id'],
        `Team entry ${index} is missing a valid id.`,
        'Give each team a non-empty string id.',
        'semantic',
      ))
    }
    let members: string[] = []
    if (Array.isArray(entry['memberTemplateIds'])) {
      members = entry['memberTemplateIds'].filter((member): member is string => typeof member === 'string')
    } else if (Array.isArray(entry['memberIds'])) {
      members = entry['memberIds']
        .filter((member): member is string => typeof member === 'string')
        .map(member => member.replace(/^agent:/, ''))
    } else if (entry['memberTemplateIds'] !== undefined || entry['memberIds'] !== undefined) {
      issues.push(error(
        'invalidTeam',
        [...basePath, 'teams', index, 'memberTemplateIds'],
        `Team '${id}' has an invalid member list.`,
        'Provide memberTemplateIds or memberIds as an array of character identifiers.',
        'semantic',
      ))
    }
    teams.push({
      index,
      path: [...basePath, 'teams', index, 'memberTemplateIds'],
      id,
      members,
    })
  })
  return teams
}

function findRulesetRoot(root: Record<string, unknown>, options: ValidationOptions): Record<string, unknown> | null {
  const raw = options.ruleset ?? root['ruleset']
  if (!isRecord(raw)) return null
  return raw
}

function validateTeams(
  teams: readonly ParsedTeam[],
  ruleset: Record<string, unknown> | null,
  characterIds: readonly string[],
  options: ValidationOptions,
  issues: ValidationIssue[],
): void {
  const minTeamSize = typeof options.minTeamSize === 'number' && Number.isInteger(options.minTeamSize) && options.minTeamSize >= 0
    ? options.minTeamSize
    : 1
  const knownCharacters = new Set(characterIds)
  const teamIds = new Set<string>()
  const assigned = new Map<string, string>()
  for (const team of teams) {
    if (teamIds.has(team.id)) {
      issues.push(error(
        'duplicateId',
        [...team.path.slice(0, -2), team.index, 'id'],
        `Duplicate team ID '${team.id}'.`,
        'Give each team a unique ID.',
        'semantic',
      ))
    }
    teamIds.add(team.id)
    if (team.members.length < minTeamSize) {
      issues.push(error(
        'insufficientTeamMembers',
        team.path,
        `Team '${team.id}' has insufficient team members (${team.members.length} found, minimum ${minTeamSize}).`,
        `Add at least ${Math.max(1, minTeamSize - team.members.length)} more member(s) or lower minTeamSize.`,
        'semantic',
      ))
    }
    team.members.forEach((member, memberIndex) => {
      const memberPath = [...team.path, memberIndex]
      if (knownCharacters.size > 0 && !knownCharacters.has(member)) {
        issues.push(error(
          'unknownTeamMember',
          memberPath,
          `Team '${team.id}' references unknown participant '${member}'.`,
          knownCharacters.size > 0 ? `Available participants: ${[...knownCharacters].join(', ')}.` : null,
          'semantic',
        ))
        return
      }
      const existing = assigned.get(member)
      if (existing !== undefined) {
        issues.push(error(
          'duplicateTeamMember',
          memberPath,
          `Participant '${member}' is assigned to more than one team ('${existing}' and '${team.id}').`,
          'Assign each participant to at most one team.',
          'semantic',
        ))
      } else {
        assigned.set(member, team.id)
      }
    })
  }
  if (options.requireTeamCoverage === true) {
    for (const character of characterIds) {
      if (!assigned.has(character)) {
        issues.push(error(
          'insufficientTeamMembers',
          ['teams'],
          `Participant '${character}' is not assigned to any team.`,
          'Add the participant to a team roster.',
          'semantic',
        ))
      }
    }
  }
  if (!ruleset) {
    if (teams.length === 0) return
  }
  const objectives = ruleset && Array.isArray(ruleset['objectives']) ? ruleset['objectives'] : []
  for (let index = 0; index < objectives.length; index += 1) {
    const objective = objectives[index]
    if (!isRecord(objective)) continue
    const teamRule = isRecord(objective['teamRule']) ? objective['teamRule'] : null
    const isTeamObjective = objective['mode'] === 'teamObjective' || teamRule !== null
    if (!isTeamObjective) continue
    const objectiveId = typeof objective['id'] === 'string' ? objective['id'] : `#${index}`
    if (teams.length === 0) {
      issues.push(error(
        'insufficientTeamMembers',
        ['ruleset', 'objectives', index, 'teamRule'],
        `Team objective '${objectiveId}' requires at least one team with members.`,
        'Define teams and add participants to them.',
        'semantic',
      ))
      continue
    }
    const aggregation = teamRule && typeof teamRule['aggregation'] === 'string' ? teamRule['aggregation'] : null
    if (aggregation === 'quorum') {
      const quorum = teamRule && typeof teamRule['quorumCount'] === 'number' ? teamRule['quorumCount'] : 0
      for (const team of teams) {
        if (team.members.length < quorum) {
          issues.push(error(
            'insufficientTeamMembers',
            team.path,
            `Team '${team.id}' has insufficient team members for objective '${objectiveId}' quorum ${quorum}: ${team.members.length} available.`,
            `Add ${quorum - team.members.length} member(s) to team '${team.id}' or lower quorumCount.`,
            'semantic',
          ))
        }
      }
    }
    if (aggregation === null) {
      issues.push(error(
        'invalidRule',
        ['ruleset', 'objectives', index, 'teamRule'],
        `Team objective '${objectiveId}' is missing a valid teamRule aggregation.`,
        'Set aggregation to allMembers, anyMember or quorum.',
        'semantic',
      ))
    }
  }
}

function validateScenarioObjectives(
  rawObjectives: unknown,
  objectsById: ReadonlyMap<string, ParsedObject>,
  pathPrefix: readonly (string | number)[],
  issues: ValidationIssue[],
): void {
  if (!Array.isArray(rawObjectives)) return
  rawObjectives.forEach((objective, index) => {
    if (!isRecord(objective)) return
    const objectiveId = typeof objective['id'] === 'string' ? objective['id'] : `#${index}`
    const referenced = [...new Set(collectPredicateObjectIds(objective['completeWhen']))]
    for (const objectId of referenced) {
      if (objectsById.has(objectId)) continue
      issues.push(error(
        'unknownReference',
        [...pathPrefix, 'objectives', index, 'completeWhen'],
        `Objective '${objectiveId}' references unknown object '${objectId}'.`,
        `Reference an existing object ID (available: ${[...objectsById.keys()].join(', ') || 'none'}).`,
        'semantic',
      ))
    }
    if (objectiveId === 'finish' && referenced.length > 0) {
      const referencesGoal = referenced.some(objectId => objectsById.get(objectId)?.kind === 'goal')
      if (!referencesGoal) {
        issues.push(error(
          'missingGoal',
          [...pathPrefix, 'objectives', index, 'completeWhen'],
          `Finish objective '${objectiveId}' must reference a goal object.`,
          'Set the finish objective completeWhen condition to an atObject predicate targeting a goal.',
          'semantic',
        ))
      }
    }
  })
}

function collectGoalReferences(
  scenario: Record<string, unknown>,
  ruleset: Record<string, unknown> | null,
  objectsById: ReadonlyMap<string, ParsedObject>,
): Set<string> {
  const result = new Set<string>()
  const objectives = Array.isArray(scenario['objectives']) ? scenario['objectives'] : []
  for (const objective of objectives) {
    if (!isRecord(objective)) continue
    for (const id of collectPredicateObjectIds(objective['completeWhen'])) {
      if (objectsById.get(id)?.kind === 'goal') result.add(id)
    }
  }
  if (ruleset && Array.isArray(ruleset['objectives'])) {
    for (const objective of ruleset['objectives']) {
      if (!isRecord(objective) || objective['required'] === false) continue
      for (const id of collectPredicateObjectIds(objective['completeWhen'])) {
        if (objectsById.get(id)?.kind === 'goal') result.add(id)
      }
      if (Array.isArray(objective['progressStages'])) {
        for (const stage of objective['progressStages']) {
          if (!isRecord(stage)) continue
          for (const id of collectPredicateObjectIds(stage['when'])) {
            if (objectsById.get(id)?.kind === 'goal') result.add(id)
          }
        }
      }
    }
  }
  return result
}

function effectOpensObject(action: ParsedAction, objectId: string): boolean {
  return action.effectsList.some(effect =>
    isRecord(effect) &&
    effect['op'] === 'setObjectActive' &&
    effect['objectId'] === objectId &&
    effect['value'] === false,
  )
}

function validateGeometry(
  objects: readonly ParsedObject[],
  width: number,
  height: number,
  pathPrefix: readonly (string | number)[],
  issues: ValidationIssue[],
  requireObjectClearance = false,
): void {
  if (!(width > 0) || !(height > 0)) return
  for (const object of objects) {
    if (!object.validRect) continue
    if (!rectInsideBounds(object, width, height) || object.position.x < 0 || object.position.y < 0) {
      issues.push(error(
        'outOfBounds',
        [...pathPrefix, 'objects', object.index, 'position'],
        `Object '${object.id}' extends outside the ${width}x${height} scenario bounds.`,
        'Move or resize the object so it fits inside the arena.',
        'semantic',
      ))
    }
  }
  for (let i = 0; i < objects.length; i += 1) {
    const a = objects[i]!
    if (!a.validRect) continue
    for (let j = i + 1; j < objects.length; j += 1) {
      const b = objects[j]!
      if (!b.validRect) continue
      if (!rectsOverlapStrict(a, b)) continue
      const aSolid = (a.kind === 'wall' || a.kind === 'gate') && a.active
      const bSolid = (b.kind === 'wall' || b.kind === 'gate') && b.active
      if (aSolid && bSolid) {
        issues.push(error(
          'objectOverlap',
          [...pathPrefix, 'objects', b.index, 'position'],
          `Solid object '${b.id}' overlaps solid object '${a.id}'.`,
          'Separate walls and closed gates so they only touch at edges.',
          'semantic',
        ))
      } else if (aSolid) {
        issues.push(error(
          'invalidGeometry',
          [...pathPrefix, 'objects', b.index, 'position'],
          `Object '${b.id}' overlaps solid barrier '${a.id}'.`,
          `Move '${b.id}' clear of wall or closed gate geometry.`,
          'semantic',
        ))
      } else if (bSolid) {
        issues.push(error(
          'invalidGeometry',
          [...pathPrefix, 'objects', a.index, 'position'],
          `Object '${a.id}' overlaps solid barrier '${b.id}'.`,
          `Move '${a.id}' clear of wall or closed gate geometry.`,
          'semantic',
        ))
      } else if (requireObjectClearance) {
        issues.push(error(
          'invalidGeometry',
          [...pathPrefix, 'objects', b.index, 'position'],
          `Object '${b.id}' overlaps object '${a.id}' without required clearance.`,
          'Separate the objects so their bounds do not overlap.',
          'semantic',
        ))
      }
    }
  }
}

function validateStarts(
  starts: readonly ParsedStart[],
  width: number,
  height: number,
  radius: number,
  solids: readonly ParsedObject[],
  pathPrefix: readonly (string | number)[],
  options: ValidationOptions,
  issues: ValidationIssue[],
): void {
  for (const start of starts) {
    if (!start.position) continue
    const position = start.position
    if (position.x < 0 || position.y < 0 || position.x > width || position.y > height) {
      issues.push(error(
        'startOutOfBounds',
        [...pathPrefix, 'starts', start.index, 'position'],
        `Start for '${start.templateId}' at (${position.x}, ${position.y}) lies outside scenario bounds ${width}x${height}.`,
        'Move the start inside the arena.',
        'semantic',
      ))
      continue
    }
    if (radius > 0 && (position.x < radius - EPSILON || position.y < radius - EPSILON ||
      position.x > width - radius + EPSILON || position.y > height - radius + EPSILON)) {
      issues.push(error(
        'startClearance',
        [...pathPrefix, 'starts', start.index, 'position'],
        `Start for '${start.templateId}' at (${position.x}, ${position.y}) lacks ${radius} clearance from the arena boundary.`,
        `Move the start at least ${radius} units from every edge.`,
        'semantic',
      ))
    }
    for (const solid of solids) {
      if (!solid.validRect) continue
      if (distanceToRect(position, solid) < radius - EPSILON || pointInsideRect(position, solid)) {
        issues.push(error(
          'startClearance',
          [...pathPrefix, 'starts', start.index, 'position'],
          `Start for '${start.templateId}' at (${position.x}, ${position.y}) lacks clearance from solid object '${solid.id}'.`,
          `Move the start at least ${radius} units away from walls and closed gates.`,
          'semantic',
        ))
      }
    }
    if (options.requireStartsClearOfEachOther !== false) {
      for (const other of starts) {
        if (other.index <= start.index || !other.position) continue
        const spacing = pointDistance(position, other.position)
        if (spacing < radius * 2 - EPSILON) {
          issues.push(error(
            'startOverlap',
            [...pathPrefix, 'starts', other.index, 'position'],
            `Start for '${other.templateId}' is too close to start for '${start.templateId}' (${spacing.toFixed(2)} < ${(radius * 2).toFixed(2)}).`,
            `Separate starts by at least ${(radius * 2).toFixed(2)} units.`,
            'semantic',
          ))
        }
      }
    }
  }
}

function validateResources(
  objects: readonly ParsedObject[],
  actions: readonly ParsedAction[],
  options: ValidationOptions,
  pathPrefix: readonly (string | number)[],
  issues: ValidationIssue[],
): void {
  const resources = objects.filter(object => object.kind === 'resource')
  if (typeof options.minResources === 'number' && resources.length < options.minResources) {
    issues.push(error(
      'missingResource',
      [...pathPrefix, 'objects'],
      `Expected at least ${options.minResources} resource object(s), found ${resources.length}.`,
      'Add resource objects from the palette.',
      'semantic',
    ))
  }
  if (typeof options.maxResources === 'number' && resources.length > options.maxResources) {
    issues.push(error(
      'invalidResource',
      [...pathPrefix, 'objects'],
      `Resource count ${resources.length} exceeds the maximum of ${options.maxResources}.`,
      'Remove excess resource objects.',
      'semantic',
    ))
  }
  const resourceIds = new Set(resources.map(resource => resource.id))
  if (options.requiredResourceIds) {
    for (const required of options.requiredResourceIds) {
      if (!resourceIds.has(required)) {
        issues.push(error(
          'missingResource',
          [...pathPrefix, 'objects'],
          `Required resource '${required}' is missing.`,
          'Add the missing resource object or remove it from requiredResourceIds.',
          'semantic',
        ))
      }
    }
  }
  const requireActions = options.requireResourceActions !== false
  for (const resource of resources) {
    if (!resource.active) {
      const canActivate = actions.some(action => action.effectsList.some(effect =>
        isRecord(effect) &&
        effect['op'] === 'setObjectActive' &&
        effect['objectId'] === resource.id &&
        effect['value'] === true,
      ))
      if (!canActivate) {
        issues.push(error(
          'resourceUnavailable',
          [...pathPrefix, 'objects', resource.index, 'active'],
          `Resource '${resource.id}' starts inactive and no action can activate it.`,
          `Make the resource active initially or add an action that sets '${resource.id}' active.`,
          'semantic',
        ))
      }
    }
    if (requireActions) {
      const hasAction = actions.some(action => action.references.includes(resource.id))
      if (!hasAction) {
        issues.push(error(
          'invalidResource',
          [...pathPrefix, 'objects', resource.index],
          `Resource '${resource.id}' has no action that can collect or interact with it.`,
          `Add an action with an atObject precondition or effect referencing '${resource.id}'.`,
          'semantic',
        ))
      }
    }
  }
}

function checkTeamObjectiveWithoutRuleset(
  ruleset: Record<string, unknown> | null,
  teams: readonly ParsedTeam[],
  issues: ValidationIssue[],
): void {
  if (!ruleset) return
  const objectives = Array.isArray(ruleset['objectives']) ? ruleset['objectives'] : []
  const hasTeamObjective = objectives.some(objective =>
    isRecord(objective) && (objective['mode'] === 'teamObjective' || isRecord(objective['teamRule'])),
  )
  if (hasTeamObjective && teams.length === 0) {
    issues.push(error(
      'insufficientTeamMembers',
      ['ruleset', 'teams'],
      'Team objective requires at least one team with members.',
      'Define a team roster with at least one participant.',
      'semantic',
    ))
  }
}

export function validateConfigurationData(
  input: unknown,
  options: ValidationOptions = {},
): ValidationResult {
  const normalized = normalizeInput(input)
  if (Array.isArray(normalized)) return finishValidation(normalized, options.maxErrors)
  const { scenario, root, draftLike, pathPrefix, characters } = normalized
  const issues: ValidationIssue[] = []

  const candidate = configCandidate(root, normalized)
  const imported = loadConfiguration(candidate)
  if (!imported.ok) {
    for (const catalogError of imported.errors) {
      issues.push({
        ...fromCatalogError(catalogError),
        path: remapCatalogPath(catalogError.path, draftLike),
      })
    }
  }

  const rawWidth = scenario['width']
  const rawHeight = scenario['height']
  const width = typeof rawWidth === 'number' && Number.isFinite(rawWidth) && rawWidth > 0 ? rawWidth : 0
  const height = typeof rawHeight === 'number' && Number.isFinite(rawHeight) && rawHeight > 0 ? rawHeight : 0
  const radius = typeof options.clearance === 'number' && Number.isFinite(options.clearance) && options.clearance >= 0
    ? options.clearance
    : computeParticipantRadius(width, height)

  const objects = parseObjects(scenario['objects'], pathPrefix, issues)
  const objectsById = new Map<string, ParsedObject>()
  for (const object of objects) {
    if (!objectsById.has(object.id)) objectsById.set(object.id, object)
  }
  const starts = parseStarts(scenario['starts'])
  const actions = parseActions(normalized.actions)
  const characterIds = characters
    .map(character => typeof character['id'] === 'string' ? character['id'] : null)
    .filter((id): id is string => id !== null)
  const seenCharacterIds = new Set<string>()
  characters.forEach((character, index) => {
    const id = character['id']
    if (typeof id !== 'string') return
    if (seenCharacterIds.has(id)) {
      issues.push(error(
        'duplicateParticipant',
        ['characters', index, 'id'],
        `Participant '${id}' is defined more than once.`,
        'Give each participant character template a unique ID.',
        'semantic',
      ))
    }
    seenCharacterIds.add(id)
  })
  const seenStartIds = new Set<string>()
  starts.forEach(start => {
    if (seenStartIds.has(start.templateId)) {
      issues.push(error(
        'duplicateParticipant',
        [...pathPrefix, 'starts', start.index, 'templateId'],
        `Start for participant '${start.templateId}' is defined more than once.`,
        'Provide exactly one start position per participant.',
        'semantic',
      ))
    }
    seenStartIds.add(start.templateId)
  })

  const minParticipants = typeof options.minParticipants === 'number' && Number.isInteger(options.minParticipants)
    ? options.minParticipants
    : 2
  const maxParticipants = typeof options.maxParticipants === 'number' && Number.isInteger(options.maxParticipants)
    ? options.maxParticipants
    : 10
  if (Array.isArray(root['characters'])) {
    const countError = validateParticipantCount(characters.length, minParticipants, maxParticipants, ['characters'])
    if (countError) issues.push({ ...fromCatalogError(countError), path: [...countError.path] })
  }
  if (Array.isArray(scenario['starts']) && Array.isArray(root['characters']) &&
    starts.length !== characters.length) {
    issues.push(error(
      'startMismatch',
      [...pathPrefix, 'starts'],
      `Expected one start position per character (got ${starts.length} start(s) for ${characters.length} character(s)).`,
      'Ensure scenario.starts contains exactly one matching entry for each character template.',
      'semantic',
    ))
  }

  validateGeometry(objects, width, height, pathPrefix, issues, options.requireObjectClearance === true)

  const solids = objects.filter(object =>
    (object.kind === 'wall' || object.kind === 'gate') && object.active && object.validRect,
  )
  validateStarts(starts, width, height, radius, solids, pathPrefix, options, issues)
  validateResources(objects, actions, options, pathPrefix, issues)

  const providedRuleset = options.ruleset !== undefined ? options.ruleset : root['ruleset']
  if (providedRuleset !== undefined && !isRecord(providedRuleset)) {
    issues.push(error(
      'invalidSchema',
      ['ruleset'],
      'Ruleset must be an object.',
      'Provide a valid CourseRulesetSpec object or omit the ruleset.',
      'import',
    ))
  }
  const rawRuleset = findRulesetRoot(root, options)
  if (rawRuleset) {
    const loadedRuleset = loadCourseRuleset(rawRuleset, {
      knownObjectIds: new Set(objects.map(object => object.id)),
      knownCharacterIds: new Set(characterIds),
    })
    if (!loadedRuleset.ok) {
      for (const catalogError of loadedRuleset.errors) {
        issues.push({
          ...fromCatalogError(catalogError),
          path: ['ruleset', ...catalogError.path],
        })
      }
    }
  }
  if (options.teams !== undefined && !Array.isArray(options.teams)) {
    issues.push(error(
      'invalidTeam',
      ['teams'],
      'Teams must be provided as an array.',
      'Provide teams as CourseTeamSpec objects or omit the teams option.',
      'semantic',
    ))
  }
  const teamSource = Array.isArray(options.teams)
    ? options.teams
    : Array.isArray(root['teams'])
      ? root['teams']
      : rawRuleset && Array.isArray(rawRuleset['teams'])
        ? rawRuleset['teams']
        : undefined
  const teamBase = Array.isArray(root['teams']) || Array.isArray(options.teams) ? [] : ['ruleset']
  const teams = parseTeams(teamSource, teamBase as readonly (string | number)[], issues)
  if (teamSource !== undefined) {
    validateTeams(teams, rawRuleset, characterIds, options, issues)
  } else {
    checkTeamObjectiveWithoutRuleset(rawRuleset, teams, issues)
  }
  if (options.minTeamSize !== undefined && options.minTeamSize > 0 && teamSource === undefined) {
    issues.push(error(
      'insufficientTeamMembers',
      ['teams'],
      `Expected teams with at least ${options.minTeamSize} member(s), but no teams are defined.`,
      'Define team rosters for participants.',
      'semantic',
    ))
  }
  if (options.requireTeamCoverage === true && teamSource === undefined) {
    for (const characterId of characterIds) {
      issues.push(error(
        'insufficientTeamMembers',
        ['teams'],
        `Participant '${characterId}' is not assigned to any team.`,
        'Define team rosters that include every participant.',
        'semantic',
      ))
    }
  }

  const rawObjectives = scenario['objectives']
  if (options.requireObjectives !== false && (!Array.isArray(rawObjectives) || rawObjectives.length === 0)) {
    issues.push(error(
      'noObjectives',
      [...pathPrefix, 'objectives'],
      'Scenario requires at least one objective.',
      'Add a finish objective that references the goal object.',
      'semantic',
    ))
  }

  const goals = objects.filter(object => object.kind === 'goal')
  if (options.requireGoal !== false && goals.length === 0) {
    issues.push(error(
      'missingGoal',
      [...pathPrefix, 'objects'],
      'Scenario requires at least one goal object.',
      'Add a goal object from the palette and reference it from a required objective.',
      'semantic',
    ))
  }
  for (const requiredId of options.requiredGoalIds ?? []) {
    const object = objectsById.get(requiredId)
    if (!object) {
      issues.push(error(
        'unknownReference',
        [...pathPrefix, 'objects'],
        `Required goal '${requiredId}' does not reference an existing object.`,
        'Add a goal with that ID or update requiredGoalIds.',
        'semantic',
      ))
    } else if (object.kind !== 'goal') {
      issues.push(error(
        'missingGoal',
        [...pathPrefix, 'objects', object.index],
        `Required goal '${requiredId}' is not a goal object (kind '${object.kind}').`,
        'Change the object kind to goal or update requiredGoalIds.',
        'semantic',
      ))
    }
  }
  validateScenarioObjectives(scenario['objectives'], objectsById, pathPrefix, issues)
  const requiredGoalIds = new Set<string>(options.requiredGoalIds ?? [])
  for (const referenced of collectGoalReferences(scenario, rawRuleset, objectsById)) {
    requiredGoalIds.add(referenced)
  }

  for (const action of actions) {
    const contradiction = predicateContradiction(action.precondition)
    if (contradiction) {
      issues.push(error(
        'invalidPrerequisite',
        ['actions', action.index, 'precondition'],
        `Invalid prerequisite for action '${action.id}': ${contradiction}.`,
        'Remove conflicting objectActive requirements from the precondition.',
        'semantic',
      ))
    }
  }

  const abstractObjects: AbstractObject[] = objects
    .filter(object => object.validRect)
    .map(object => ({
      id: object.id,
      kind: object.kind,
      active: object.active,
      position: object.position,
      width: object.width,
      height: object.height,
    }))
  const abstractActions: AbstractAction[] = actions.map(action => ({
    id: action.id,
    index: action.index,
    handler: action.handler,
    precondition: action.precondition,
    effects: action.effectsList,
  }))
  const startPoints = starts
    .map(start => start.position)
    .filter((position): position is Point => position !== null)
  const buildGrid = (blockers: readonly Rect[]): FreeGrid =>
    buildFreeGrid(width, height, radius, blockers, options.gridStep)
  const initialActive = new Map(abstractObjects.map(object => [object.id, object.active]))
  const analysis = analyzePrerequisites(
    abstractObjects,
    abstractActions,
    startPoints,
    width,
    height,
    radius,
    buildGrid,
    typeof options.maxUnlockIterations === 'number' ? options.maxUnlockIterations : 64,
  )

  if (options.checkPrerequisites !== false) {
    for (const cycle of findPrerequisiteCycles(abstractActions, analysis.active, analysis.appliedActions, initialActive)) {
      const action = actions.find(entry => entry.id === cycle[0])
      issues.push(error(
        'cyclicPrerequisite',
        ['actions', action?.index ?? 0, 'precondition'],
        `Cyclic action prerequisites: ${cycle.join(' -> ')}.`,
        'Break the cycle by making one action available before the objects it unlocks are required.',
        'semantic',
      ))
    }
    for (const unsatisfied of analysis.unsatisfiedActions) {
      const action = unsatisfied.action
      const gateSuffix = analysis.lockedGateIds.length > 0 && /unreachable/i.test(unsatisfied.reason)
        ? ` (locked gates: ${analysis.lockedGateIds.join(', ')}; possible cyclic prerequisite)`
        : ''
      issues.push(error(
        'invalidPrerequisite',
        ['actions', action.index, 'precondition'],
        `Invalid prerequisite for action '${action.id}': ${unsatisfied.reason}${gateSuffix}.`,
        'Ensure every referenced object is reachable and earlier actions can satisfy its state requirements.',
        'semantic',
      ))
      issues.push(error(
        'unsatisfiedPrerequisite',
        ['actions', action.index, 'precondition'],
        `Unsatisfied prerequisite for action '${action.id}': ${unsatisfied.reason}${gateSuffix}.`,
        'Make the referenced object reachable and arrange earlier actions to establish the required state.',
        'semantic',
      ))
    }
  }

  if (options.checkConnectivity !== false && width > 0 && height > 0 && startPoints.length > 0) {
    const activeMap = new Map(analysis.active)
    const activeSolids = objects.filter(object =>
      object.validRect && (object.kind === 'wall' || object.kind === 'gate') && object.active,
    )
    for (const goal of goals) {
      if (!goal.validRect) continue
      const overlappingSolid = activeSolids.filter(solid => rectsOverlapStrict(goal, solid))
      if (overlappingSolid.length === 0 && isRectReachable(analysis.reach, goal, radius + EPSILON)) continue
      const blockingGates = findBlockingGates(
        abstractObjects,
        activeMap,
        startPoints,
        goal,
        width,
        height,
        radius,
        buildGrid,
      )
      const required = requiredGoalIds.has(goal.id)
      const gateText = blockingGates.length > 0
        ? ` Blocked by closed gate(s): ${blockingGates.join(', ')}.`
        : overlappingSolid.length > 0
          ? ` Blocked by overlapping solid object(s): ${overlappingSolid.map(solid => solid.id).join(', ')}.`
          : ' Blocked by walls or missing navigable space.'
      if (blockingGates.length > 0) {
        issues.push(error(
          'blockedPath',
          [...pathPrefix, 'objects', goal.index, 'position'],
          `Path to goal '${goal.id}' is blocked by closed gate(s): ${blockingGates.join(', ')}.`,
          'Unlock the blocking gates or move the goal onto a reachable route.',
          'semantic',
        ))
      }
      issues.push(error(
        required ? 'unreachableRequiredGoal' : 'unreachableGoal',
        [...pathPrefix, 'objects', goal.index, 'position'],
        `${required ? 'Required goal' : 'Goal'} '${goal.id}' is unreachable from participant starts.${gateText}`,
        'Clear a passage, widen the corridor, or add an action that unlocks blocking gates.',
        'semantic',
      ))
      for (const gateId of blockingGates) {
        const gate = objectsById.get(gateId)
        if (!gate) continue
        const hasOpeningAction = actions.some(action => effectOpensObject(action, gateId))
        if (!hasOpeningAction) {
          issues.push(error(
            'invalidPrerequisite',
            [...pathPrefix, 'objects', gate.index],
            `Invalid prerequisite for goal '${goal.id}': gate '${gateId}' has no action that opens it.`,
            `Add an action that sets '${gateId}' inactive, for example after reaching its switch.`,
            'semantic',
          ))
        }
      }
    }

    for (const checkpoint of objects.filter(object => object.kind === 'checkpoint' && object.active && object.validRect)) {
      if (isRectReachable(analysis.reach, checkpoint, radius + EPSILON)) continue
      const blockingGates = findBlockingGates(
        abstractObjects,
        activeMap,
        startPoints,
        checkpoint,
        width,
        height,
        radius,
        buildGrid,
      )
      const gateText = blockingGates.length > 0
        ? ` Blocked by closed gate(s): ${blockingGates.join(', ')}.`
        : ' Blocked by walls or missing navigable space.'
      if (blockingGates.length > 0) {
        issues.push(error(
          'blockedPath',
          [...pathPrefix, 'objects', checkpoint.index, 'position'],
          `Path to checkpoint '${checkpoint.id}' is blocked by closed gate(s): ${blockingGates.join(', ')}.`,
          'Unlock the blocking gates or move the checkpoint onto a reachable route.',
          'semantic',
        ))
      }
      issues.push(error(
        'unreachableCheckpoint',
        [...pathPrefix, 'objects', checkpoint.index, 'position'],
        `Checkpoint '${checkpoint.id}' is unreachable from participant starts.${gateText}`,
        'Clear a passage, move the checkpoint, or add an action that unlocks blocking gates.',
        'semantic',
      ))
    }

    const blockersForFinalState = (): Rect[] => abstractObjects.filter(object =>
      (object.kind === 'wall' || object.kind === 'gate') &&
      (analysis.active.get(object.id) ?? object.active),
    )
    if (requiredGoalIds.size > 0) {
      for (const start of starts) {
        if (!start.position) continue
        const individualReach: ReachGrid = computeReachability(
          buildFreeGrid(width, height, radius, blockersForFinalState(), options.gridStep),
          [start.position],
          radius,
        )
        for (const goalId of requiredGoalIds) {
          const goal = objectsById.get(goalId)
          if (!goal || goal.kind !== 'goal' || !goal.validRect) continue
          if (isRectReachable(analysis.reach, goal, radius + EPSILON) &&
            !isRectReachable(individualReach, goal, radius + EPSILON)) {
            issues.push(error(
              'unreachableRequiredGoal',
              [...pathPrefix, 'starts', start.index, 'position'],
              `Start for '${start.templateId}' cannot reach required goal '${goal.id}'.`,
              'Move the start into the same connected region as the goal or open a connecting route.',
              'semantic',
            ))
          }
        }
      }
    }
  }

  for (const resource of objects.filter(object => object.kind === 'resource' && object.validRect)) {
    if (options.checkConnectivity === false) continue
    if (!isRectReachable(analysis.reach, resource, radius + EPSILON)) {
      issues.push(error(
        'unreachableResource',
        [...pathPrefix, 'objects', resource.index, 'position'],
        `Resource '${resource.id}' is unreachable from participant starts.`,
        'Move the resource into a connected area or unlock the blocked route.',
        'semantic',
      ))
    }
  }

  return finishValidation(issues, options.maxErrors)
}

export function validateScenarioInput(input: unknown, options: ValidationOptions = {}): ValidationResult {
  return validateConfigurationData(input, options)
}

export function validateScenario(
  scenario: unknown,
  context?: {
    readonly characters?: readonly unknown[]
    readonly traits?: readonly unknown[]
    readonly actions?: readonly unknown[]
    readonly seed?: number
    readonly teams?: readonly unknown[]
    },
  options: ValidationOptions = {},
): ValidationResult {
  if (isRecord(scenario) && isRecord(scenario['scenario'])) {
    return validateConfigurationData(scenario, options)
  }
  const candidate = isRecord(scenario)
    ? {
        kind: 'configuration',
        configVersion: 1,
        seed: context?.seed ?? 1,
        traits: context?.traits ?? [],
        characters: context?.characters ?? [],
        actions: context?.actions ?? [],
        scenario,
      }
    : scenario
  return validateConfigurationData(candidate, context?.teams !== undefined && options.teams === undefined
    ? { ...options, teams: context.teams }
    : options)
}

export function isPlayable(result: ValidationResult): boolean {
  return result.ok && result.blockers.length === 0
}

export function explainBlockers(result: ValidationResult): readonly string[] {
  return result.blockers.map(issue => issue.message)
}

export function summarizeIssuesForPredicate(
  result: ValidationResult,
  predicate: unknown,
  objectId: string,
): string | null {
  const active = new Map<string, boolean>()
  const reachable = new Set<string>([objectId])
  const evaluation = evaluatePredicateAbstract(predicate, active, reachable)
  if (evaluation.truth === 'false') return evaluation.reasons[0] ?? 'predicate is false'
  return result.ok ? null : result.errors[0]?.message ?? null
}

export function clearPotentialResidue(point: Point, width: number, height: number, radius: number, blockers: readonly Rect[]): boolean {
  if (point.x < radius || point.y < radius || point.x > width - radius || point.y > height - radius) return false
  return blockers.every(blocker => distanceToRect(point, blocker) >= radius && !pointInsideRect(point, blocker))
}

export function validateObjectInsideScenario(object: Rect, width: number, height: number): boolean {
  return isFinitePoint(object.position) && isPositiveFinite(object.width) && isPositiveFinite(object.height) &&
    rectInsideBounds(object, width, height)
}
