import { deepFreeze } from '@traitverse/schema/boundary'
import { ConfigurationSchema, ScenarioSchema } from '@traitverse/schema/content'
import { parsePlainJsonBoundary } from './inspect'
import {
  DEFAULT_ACTIONS,
  DEFAULT_CHARACTERS,
  DEFAULT_OBSTACLE_OBJECTIVES,
  DEFAULT_OBSTACLE_SEED,
  DEFAULT_TRAITS,
  OBSTACLE_COURSE_CONFIGURATION,
  OBSTACLE_COURSE_MAP,
  OBSTACLE_COURSE_RULESET,
  RESERVE_CHARACTERS,
  createObstacleCourseRulesetSpec,
} from './obstacleCourse'
import { MAX_PARTICIPANTS, MIN_PARTICIPANTS } from './types'
import type {
  BuildConfigurationOptions,
  CatalogErrorCode,
  CatalogLoadError,
  CatalogResult,
  CharacterTemplate,
  Configuration,
  CourseBundle,
  CourseRulesetSpec,
  ObstacleMapDefinition,
  Scenario,
} from './types'
import {
  pointInsideRect,
  validateCourseRulesetData,
  validateObstacleMapData,
  validateParticipantCount,
} from './validators'

function listAvailableIds(items: unknown, limit = 32): string {
  if (!Array.isArray(items)) return 'none'
  const ids: string[] = []
  for (const item of items) {
    if (item && typeof item === 'object' && 'id' in item && typeof (item as { id: unknown }).id === 'string') {
      ids.push((item as { id: string }).id)
    }
  }
  if (ids.length === 0) return 'none'
  if (ids.length <= limit) return ids.join(', ')
  return `${ids.slice(0, limit).join(', ')} (+${ids.length - limit} more)`
}

function enrichSchemaIssues(
  issues: readonly { readonly path: readonly (string | number)[]; readonly message: string }[],
  raw: unknown,
): readonly CatalogLoadError[] {
  const root = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
  const scenario = root && root['scenario'] && typeof root['scenario'] === 'object'
    ? (root['scenario'] as Record<string, unknown>)
    : root

  return issues.map(issue => {
    const path = issue.path
    const msg = issue.message
    let code: CatalogErrorCode = 'invalidSchema'
    let hint: string | null = null
    let message = msg

    const last = path[path.length - 1]
    if (msg.includes('Duplicate')) {
      code = 'duplicateId'
    } else if (msg.includes('Unknown reference') || msg.includes('Unknown object') || msg.includes('Unknown action')) {
      code = 'unknownReference'
      if (last === 'traitId') {
        hint = `Available traits: ${listAvailableIds(root?.['traits'])}.`
      } else if (last === 'templateId') {
        hint = `Available characters: ${listAvailableIds(root?.['characters'])}.`
      } else if (path.includes('actionIds')) {
        hint = `Available actions: ${listAvailableIds(root?.['actions'])}.`
      } else if (last === 'objectId') {
        hint = `Available objects: ${listAvailableIds(scenario?.['objects'])}.`
      }
    } else if (msg.includes('Expected one start per character')) {
      code = 'startMismatch'
      const charCount = Array.isArray(root?.['characters']) ? root['characters'].length : 0
      const startCount = Array.isArray(scenario?.['starts']) ? scenario['starts'].length : 0
      message = `Expected one start position per character (got ${startCount} start(s) for ${charCount} character(s)).`
      hint = 'Ensure scenario.starts contains exactly one matching entry for each character template.'
    } else if (
      (path[0] === 'characters' || (path[0] === 'scenario' && path[1] === 'starts') || path[0] === 'starts') &&
      path.length <= 2 &&
      (msg.includes('at least') || msg.includes('at most') || msg.includes('>=2') || msg.includes('<=10'))
    ) {
      code = 'invalidParticipantCount'
      const actual =
        path[0] === 'characters' && Array.isArray(root?.['characters'])
          ? root['characters'].length
          : Array.isArray(scenario?.['starts'])
            ? scenario['starts'].length
            : undefined
      message =
        actual !== undefined
          ? `Participant count ${actual} is outside the valid range (${MIN_PARTICIPANTS}-${MAX_PARTICIPANTS}).`
          : `Participant count must be between ${MIN_PARTICIPANTS} and ${MAX_PARTICIPANTS}.`
      hint = `Provide between ${MIN_PARTICIPANTS} and ${MAX_PARTICIPANTS} characters and matching start positions.`
    } else if (msg.includes('extends beyond') || msg.includes('outside scenario')) {
      code = 'outOfBounds'
    } else if (msg.includes('tickLimit')) {
      code = 'invalidEndCondition'
      hint = 'Set tickLimit to null for an unlimited run, or a positive integer tick count.'
    }

    return { code, path, message, hint }
  })
}

/** Load and validate a standalone curated map JSON asset (text or plain object). */
export function loadObstacleMap(input: unknown): CatalogResult<ObstacleMapDefinition> {
  const boundary = parsePlainJsonBoundary(input)
  if (!boundary.ok) return boundary
  const validated = validateObstacleMapData(boundary.value)
  if (!validated.ok) return validated
  return { ok: true, value: deepFreeze(validated.map) }
}

/** Load and validate a standalone @traitverse/schema Scenario with rich diagnostics. */
export function loadScenario(input: unknown): CatalogResult<Scenario> {
  const boundary = parsePlainJsonBoundary(input)
  if (!boundary.ok) return boundary
  const parsed = ScenarioSchema.safeParse(boundary.value)
  if (!parsed.success) {
    return { ok: false, errors: enrichSchemaIssues(parsed.error.issues, boundary.value) }
  }
  return { ok: true, value: parsed.data }
}

/** Load and validate a full @traitverse/schema Configuration with rich diagnostics. */
export function loadConfiguration(input: unknown): CatalogResult<Configuration> {
  const boundary = parsePlainJsonBoundary(input)
  if (!boundary.ok) return boundary
  const parsed = ConfigurationSchema.safeParse(boundary.value)
  if (!parsed.success) {
    return { ok: false, errors: enrichSchemaIssues(parsed.error.issues, boundary.value) }
  }
  return { ok: true, value: parsed.data }
}

/** Load and validate a declarative CourseRulesetSpec against optional known object/character IDs. */
export function loadCourseRuleset(
  input: unknown,
  options?: { readonly knownObjectIds?: ReadonlySet<string>; readonly knownCharacterIds?: ReadonlySet<string> },
): CatalogResult<CourseRulesetSpec> {
  const boundary = parsePlainJsonBoundary(input)
  if (!boundary.ok) return boundary
  const validated = validateCourseRulesetData(boundary.value, options?.knownObjectIds, options?.knownCharacterIds)
  if (!validated.ok) return validated
  return { ok: true, value: deepFreeze(validated.ruleset) }
}

/**
 * Load and cross-validate a map asset, configuration asset, and optional ruleset asset together.
 * Verifies dimensions, object parity, start bounds/wall clearance, participant count (min..max),
 * and every object/character/action/trait reference.
 */
export function loadObstacleCourseBundle(
  mapInput: unknown,
  configurationInput: unknown,
  rulesetInput?: unknown,
): CatalogResult<CourseBundle> {
  const errors: CatalogLoadError[] = []

  const mapResult = loadObstacleMap(mapInput)
  if (!mapResult.ok) errors.push(...mapResult.errors)

  const configResult = loadConfiguration(configurationInput)
  if (!configResult.ok) errors.push(...configResult.errors)

  if (!mapResult.ok || !configResult.ok) {
    return { ok: false, errors }
  }

  const map = mapResult.value
  const configuration = configResult.value

  // Cross-validate map and configuration agreement.
  if (configuration.scenario.width !== map.width || configuration.scenario.height !== map.height) {
    errors.push({
      code: 'invalidGeometry',
      path: ['scenario', 'width'],
      message: `Configuration scenario bounds (${configuration.scenario.width}x${configuration.scenario.height}) do not match map bounds (${map.width}x${map.height}).`,
      hint: 'Ensure both map and scenario share identical arena dimensions.',
    })
  }

  const countErr = validateParticipantCount(
    configuration.characters.length,
    map.minParticipants,
    map.maxParticipants,
    ['characters'],
  )
  if (countErr) errors.push(countErr)

  const mapObjIds = new Set(map.objects.map(o => o.id))
  const cfgObjIds = new Set(configuration.scenario.objects.map(o => o.id))
  for (const objId of mapObjIds) {
    if (!cfgObjIds.has(objId)) {
      errors.push({
        code: 'unknownReference',
        path: ['scenario', 'objects'],
        message: `Configuration scenario is missing map object '${objId}'.`,
        hint: `Include all map objects from '${map.id}' in scenario.objects.`,
      })
    }
  }
  for (const objId of cfgObjIds) {
    if (!mapObjIds.has(objId)) {
      errors.push({
        code: 'unknownReference',
        path: ['scenario', 'objects'],
        message: `Configuration scenario object '${objId}' does not exist in map '${map.id}'.`,
        hint: `Available map objects: ${[...mapObjIds].join(', ')}.`,
      })
    }
  }

  // Verify no start overlaps a solid active wall in the configuration.
  const walls = configuration.scenario.objects.filter(o => o.kind === 'wall' && o.active)
  for (let i = 0; i < configuration.scenario.starts.length; i += 1) {
    const start = configuration.scenario.starts[i]
    if (!start) continue
    for (const wall of walls) {
      if (pointInsideRect(start.position, wall)) {
        errors.push({
          code: 'invalidGeometry',
          path: ['scenario', 'starts', i, 'position'],
          message: `Start for '${start.templateId}' at (${start.position.x}, ${start.position.y}) overlaps wall '${wall.id}'.`,
          hint: 'Move the start position into an open staging area.',
        })
      }
    }
  }

  // Validate ruleset (defaults to curated ruleset aligned with current participant lineup).
  const charIds = new Set(configuration.characters.map(c => c.id))
  const rawRuleset =
    rulesetInput !== undefined
      ? rulesetInput
      : createObstacleCourseRulesetSpec({
          tickLimit: configuration.scenario.tickLimit,
          participantTemplateIds: configuration.characters.map(c => c.id),
        })

  const rulesetResult = loadCourseRuleset(rawRuleset, {
    knownObjectIds: cfgObjIds,
    knownCharacterIds: charIds,
  })
  if (!rulesetResult.ok) errors.push(...rulesetResult.errors)

  if (errors.length > 0 || !rulesetResult.ok) return { ok: false, errors }

  return {
    ok: true,
    value: deepFreeze<CourseBundle>({
      map,
      configuration,
      ruleset: rulesetResult.value,
    }),
  }
}

/**
 * Assemble a validated, deeply frozen obstacle course Configuration from the curated map
 * and configurable participant count (2..10, default 6), character selection, seed, and tickLimit (null = unlimited).
 */
export function buildObstacleCourseConfiguration(options?: BuildConfigurationOptions): CatalogResult<Configuration> {
  const map = options?.map ?? OBSTACLE_COURSE_MAP
  const traits = options?.traits ?? DEFAULT_TRAITS
  const actions = options?.actions ?? DEFAULT_ACTIONS
  const objectives = options?.objectives ?? DEFAULT_OBSTACLE_OBJECTIVES
  const seed = options?.seed ?? DEFAULT_OBSTACLE_SEED
  const tickLimit = options?.tickLimit !== undefined ? options.tickLimit : map.endConditions.defaultTickLimit

  const rosterPool: readonly CharacterTemplate[] = [...DEFAULT_CHARACTERS, ...RESERVE_CHARACTERS]
  const poolById = new Map(rosterPool.map(c => [c.id, c]))

  let selectedCharacters: readonly CharacterTemplate[]

  if (options?.characters !== undefined) {
    const countErr = validateParticipantCount(options.characters.length, map.minParticipants, map.maxParticipants, ['characters'])
    if (countErr) return { ok: false, errors: [countErr] }
    selectedCharacters = options.characters
    if (options.participantCount !== undefined && options.participantCount !== options.characters.length) {
      return {
        ok: false,
        errors: [
          {
            code: 'invalidParticipantCount',
            path: ['participantCount'],
            message: `participantCount (${options.participantCount}) does not match supplied characters length (${options.characters.length}).`,
            hint: 'Omit participantCount or ensure it matches characters.length.',
          },
        ],
      }
    }
  } else if (options?.characterIds !== undefined) {
    const countErr = validateParticipantCount(options.characterIds.length, map.minParticipants, map.maxParticipants, ['characterIds'])
    if (countErr) return { ok: false, errors: [countErr] }
    const errors: CatalogLoadError[] = []
    const resolved: CharacterTemplate[] = []
    const seen = new Set<string>()
    for (let i = 0; i < options.characterIds.length; i += 1) {
      const id = options.characterIds[i]
      if (!id) continue
      if (seen.has(id)) {
        errors.push({
          code: 'duplicateId',
          path: ['characterIds', i],
          message: `Duplicate participant ID '${id}'.`,
          hint: 'Each participant must use a unique character template.',
        })
        continue
      }
      seen.add(id)
      const found = poolById.get(id)
      if (!found) {
        errors.push({
          code: 'unknownReference',
          path: ['characterIds', i],
          message: `Unknown character template '${id}'.`,
          hint: `Available characters: ${rosterPool.map(c => c.id).join(', ')}.`,
        })
        continue
      }
      resolved.push(found)
    }
    if (errors.length > 0) return { ok: false, errors }
    if (options.participantCount !== undefined && options.participantCount !== resolved.length) {
      return {
        ok: false,
        errors: [
          {
            code: 'invalidParticipantCount',
            path: ['participantCount'],
            message: `participantCount (${options.participantCount}) does not match characterIds length (${resolved.length}).`,
            hint: 'Omit participantCount or ensure it matches characterIds.length.',
          },
        ],
      }
    }
    selectedCharacters = resolved
  } else {
    const count = options?.participantCount ?? map.defaultParticipantCount
    const countErr = validateParticipantCount(count, map.minParticipants, map.maxParticipants, ['participantCount'])
    if (countErr) return { ok: false, errors: [countErr] }
    selectedCharacters = rosterPool.slice(0, count)
  }

  const allSlots = [...map.defaultSpawnSlots, ...map.extraSpawnSlots]
  if (selectedCharacters.length > allSlots.length) {
    return {
      ok: false,
      errors: [
        {
          code: 'invalidParticipantCount',
          path: ['characters'],
          message: `Map '${map.id}' defines only ${allSlots.length} spawn slots for ${selectedCharacters.length} participants.`,
          hint: `Reduce participant count to at most ${allSlots.length}.`,
        },
      ],
    }
  }

  const candidate = {
    kind: 'configuration' as const,
    configVersion: 1 as const,
    seed,
    traits,
    characters: selectedCharacters,
    actions,
    scenario: {
      id: map.id,
      name: map.name,
      width: map.width,
      height: map.height,
      tickLimit,
      starts: selectedCharacters.map((character, idx) => {
        const slot = allSlots[idx]!
        return {
          templateId: character.id,
          position: { x: slot.position.x, y: slot.position.y },
        }
      }),
      objects: map.objects,
      objectives,
    },
  }

  return loadConfiguration(candidate)
}

/** Convenience loader returning the validated default 6-participant obstacle course bundle. */
export function createDefaultObstacleCourseBundle(): CatalogResult<CourseBundle> {
  return loadObstacleCourseBundle(OBSTACLE_COURSE_MAP, OBSTACLE_COURSE_CONFIGURATION, OBSTACLE_COURSE_RULESET)
}
