import type {
  ActionDefinition,
  CharacterTemplate,
  Configuration,
  CourseBundle,
  CourseRulesetSpec,
  ObstacleMapDefinition,
  SpawnSlot,
  WorldObject,
} from '../catalog/types'
import { DEFAULT_ACTIONS, DEFAULT_CHARACTERS, DEFAULT_TRAITS, RESERVE_CHARACTERS } from '../catalog/obstacleCourse'
import { loadObstacleCourseBundle } from '../catalog/loader'
import {
  computeParticipantRadius,
  distanceToRect,
  validateConfigurationData,
  validateMapDefinitionData,
  type ValidationIssue,
  type ValidationResult,
} from '../validation/index'
import { error, finishValidation, fromCatalogError } from '../validation/types'
import type {
  GenerateCourseOptions,
  GeneratedCourseFailure,
  GeneratedCourseResult,
  GeneratedCourseSuccess,
  GeneratedCourseValue,
  GenerationAttempt,
  GenerationTemplateId,
} from './types'
import { GENERATION_TEMPLATE_IDS, getGenerationTemplate, isGenerationTemplateId, selectGenerationTemplate } from './templates'
import { createGenerationRng, fnv1aHex, intBetween, mixGenerationSeed, pickOne } from './random'
import { createGeneratedRuleset } from './ruleset'
import { FALLBACK_SOURCE_LABEL, createKnownValidFallback } from './fallback'

export const DEFAULT_GENERATION_SEED = 20261220
export const DEFAULT_GENERATION_PARTICIPANTS = 6
export const DEFAULT_GENERATION_MAX_ATTEMPTS = 6
export const MAX_GENERATION_ATTEMPTS = 32
export const DEFAULT_GENERATION_WIDTH = 96
export const DEFAULT_GENERATION_HEIGHT = 56
export const DEFAULT_GENERATION_TICK_LIMIT = 1800

export type GenerateCourseInput = GenerateCourseOptions | number

interface NormalizedGenerationOptions {
  readonly seed: number
  readonly participantCount: number
  readonly templateId: GenerationTemplateId
  readonly requestedTemplate: GenerationTemplateId | undefined
  readonly width: number
  readonly height: number
  readonly tickLimit: number | null
  readonly maxAttempts: number
  readonly fallbackOnExhaustion: boolean
}

interface MutableObject {
  readonly id: string
  readonly kind: WorldObject['kind']
  position: { x: number; y: number }
  width: number
  height: number
  active: boolean
  actionIds: string[]
}

interface CandidateBuild {
  readonly map: unknown
  readonly configuration: unknown
  readonly ruleset: CourseRulesetSpec
}

interface CandidateSuccess {
  readonly ok: true
  readonly bundle: CourseBundle
  readonly errors: readonly ValidationIssue[]
  readonly warnings: readonly ValidationIssue[]
}

interface CandidateFailure {
  readonly ok: false
  readonly errors: readonly ValidationIssue[]
}

const BASE_ACTIONS: readonly ActionDefinition[] = DEFAULT_ACTIONS.filter(action => action.id === 'walk' || action.id === 'wait')
const ROSTER: readonly CharacterTemplate[] = [...DEFAULT_CHARACTERS, ...RESERVE_CHARACTERS]
const MAX_LAYOUT_EXTENT = 16_384

function generationFailure(
  seed: number | null,
  templateId: GenerationTemplateId | null,
  errors: readonly ValidationIssue[],
  options: {
    readonly attempts?: number
    readonly fallbackReason?: string | null
    readonly history?: readonly GenerationAttempt[]
  } = {},
): GeneratedCourseFailure {
  return {
    ok: false,
    seed,
    templateId,
    attempts: options.attempts ?? 0,
    usedFallback: false,
    fallbackReason: options.fallbackReason ?? null,
    history: options.history ?? [],
    errors,
    value: null,
  }
}

function normalizeOptions(input: GenerateCourseInput | undefined): NormalizedGenerationOptions | GeneratedCourseFailure {
  const options: GenerateCourseOptions = typeof input === 'number' ? { seed: input } : input ?? {}
  const seed = options.seed ?? DEFAULT_GENERATION_SEED
  if (typeof seed !== 'number' || !Number.isInteger(seed) || seed < 0 || seed > 0xffff_ffff) {
    return generationFailure(null, null, [{
      code: 'invalidSchema',
      path: ['seed'],
      message: `Generation seed must be an integer in 0..${0xffff_ffff} (received ${String(seed)}).`,
      hint: 'Use a non-negative 32-bit integer seed.',
      severity: 'error',
      origin: 'semantic',
    }])
  }
  if (options.template !== undefined && !isGenerationTemplateId(options.template)) {
    return generationFailure(seed, null, [{
      code: 'invalidSchema',
      path: ['template'],
      message: `Unsupported generation template '${String(options.template)}'.`,
      hint: `Use one of: ${GENERATION_TEMPLATE_IDS.join(', ')}.`,
      severity: 'error',
      origin: 'semantic',
    }])
  }
  const participantCount = options.participantCount ?? DEFAULT_GENERATION_PARTICIPANTS
  if (typeof participantCount !== 'number' || !Number.isInteger(participantCount) || participantCount < 2 || participantCount > 10) {
    return generationFailure(seed, options.template ?? null, [{
      code: 'invalidParticipantCount',
      path: ['participantCount'],
      message: `Participant count ${String(participantCount)} is outside the valid range (2-10).`,
      hint: 'Provide a whole number from 2 to 10 participants.',
      severity: 'error',
      origin: 'semantic',
    }])
  }
  const width = options.width ?? DEFAULT_GENERATION_WIDTH
  const height = options.height ?? DEFAULT_GENERATION_HEIGHT
  if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0 || width > MAX_LAYOUT_EXTENT) {
    return generationFailure(seed, options.template ?? null, [{
      code: 'invalidSchema',
      path: ['width'],
      message: `Generation width must be a positive finite number up to ${MAX_LAYOUT_EXTENT}.`,
      hint: 'Use a width between 1 and 16384.',
      severity: 'error',
      origin: 'semantic',
    }])
  }
  if (typeof height !== 'number' || !Number.isFinite(height) || height <= 0 || height > MAX_LAYOUT_EXTENT) {
    return generationFailure(seed, options.template ?? null, [{
      code: 'invalidSchema',
      path: ['height'],
      message: `Generation height must be a positive finite number up to ${MAX_LAYOUT_EXTENT}.`,
      hint: 'Use a height between 1 and 16384.',
      severity: 'error',
      origin: 'semantic',
    }])
  }
  const tickLimit = options.tickLimit !== undefined ? options.tickLimit : DEFAULT_GENERATION_TICK_LIMIT
  if (tickLimit !== null && (typeof tickLimit !== 'number' || !Number.isInteger(tickLimit) || tickLimit < 1 || tickLimit > 2_147_483_647)) {
    return generationFailure(seed, options.template ?? null, [{
      code: 'invalidEndCondition',
      path: ['tickLimit'],
      message: `tickLimit must be null or a positive integer tick up to 2147483647 (received ${String(tickLimit)}).`,
      hint: 'Use null for an unlimited run or a positive whole tick limit.',
      severity: 'error',
      origin: 'semantic',
    }])
  }
  const rawMaxAttempts = options.maxAttempts ?? options.maxRetries ?? DEFAULT_GENERATION_MAX_ATTEMPTS
  const maxAttempts = typeof rawMaxAttempts === 'number' && Number.isFinite(rawMaxAttempts)
    ? Math.max(0, Math.min(MAX_GENERATION_ATTEMPTS, Math.floor(rawMaxAttempts)))
    : DEFAULT_GENERATION_MAX_ATTEMPTS
  const templateId = selectGenerationTemplate(seed, options.template)
  return {
    seed,
    participantCount,
    templateId,
    requestedTemplate: options.template,
    width,
    height,
    tickLimit,
    maxAttempts,
    fallbackOnExhaustion: options.fallbackOnExhaustion !== false,
  }
}

function selectedIndices(count: number, total = 10): number[] {
  if (count >= total) return Array.from({ length: total }, (_, index) => index)
  if (count <= 1) return [0]
  const indices: number[] = []
  for (let i = 0; i < count; i += 1) {
    let index = Math.round((i * (total - 1)) / (count - 1))
    while (indices.includes(index) && index < total - 1) index += 1
    while (indices.includes(index) && index > 0) index -= 1
    indices.push(index)
  }
  return indices
}

function buildSpawnSlots(width: number, height: number, count: number): {
  readonly defaultSpawnSlots: SpawnSlot[]
  readonly extraSpawnSlots: SpawnSlot[]
  readonly startX: number
  readonly positions: readonly { readonly x: number; readonly y: number }[]
  readonly starts: readonly { readonly templateId: string; readonly position: { readonly x: number; readonly y: number } }[]
} {
  const radius = computeParticipantRadius(width, height)
  const startX = Math.min(Math.max(6, 2 + radius + 1.5), Math.max(2 + radius + 1.5, width * 0.25))
  const margin = Math.max(2 + radius + 1, 4)
  const usable = height - margin * 2
  const positions = Array.from({ length: 10 }, (_, index) => ({
    x: startX,
    y: Math.round((margin + (usable * index) / 9) * 1000) / 1000,
  }))
  const indices = selectedIndices(count)
  const remaining = Array.from({ length: 10 }, (_, index) => index).filter(index => !indices.includes(index))
  const defaultSpawnSlots: SpawnSlot[] = indices.map((positionIndex, slotIndex) => ({
    slot: slotIndex + 1,
    label: `Lane ${slotIndex + 1}`,
    defaultTemplateId: ROSTER[slotIndex]?.id ?? null,
    position: positions[positionIndex]!,
    defaultTeamId: slotIndex % 2 === 0 ? 'team_alpha' : 'team_beta',
  }))
  const extraSpawnSlots: SpawnSlot[] = remaining.map((positionIndex, extraIndex) => {
    const globalIndex = count + extraIndex
    return {
      slot: globalIndex + 1,
      label: `Reserve ${globalIndex + 1}`,
      defaultTemplateId: ROSTER[globalIndex]?.id ?? null,
      position: positions[positionIndex]!,
      defaultTeamId: globalIndex % 2 === 0 ? 'team_alpha' : 'team_beta',
    }
  })
  const starts = defaultSpawnSlots.map(slot => ({
    templateId: slot.defaultTemplateId ?? ROSTER[0]!.id,
    position: { x: slot.position.x, y: slot.position.y },
  }))
  return { defaultSpawnSlots, extraSpawnSlots, startX: positions[0]!.x, positions, starts }
}

function objectsOverlapWithMargin(a: MutableObject, b: MutableObject, margin: number): boolean {
  const overlapX = Math.min(a.position.x + a.width + margin, b.position.x + b.width) - Math.max(a.position.x - margin, b.position.x)
  const overlapY = Math.min(a.position.y + a.height + margin, b.position.y + b.height) - Math.max(a.position.y - margin, b.position.y)
  return overlapX > 1e-9 && overlapY > 1e-9
}

function buildCandidate(
  options: NormalizedGenerationOptions,
  layoutSeed: number,
): CandidateBuild {
  const { width, height, participantCount, seed, tickLimit, templateId } = options
  const template = getGenerationTemplate(templateId)
  const rng = createGenerationRng(layoutSeed)
  const radius = computeParticipantRadius(width, height)
  const { defaultSpawnSlots, extraSpawnSlots, startX, starts } = buildSpawnSlots(width, height, participantCount)
  const objects: MutableObject[] = []
  const actions: ActionDefinition[] = [...BASE_ACTIONS]
  const goalX = Math.min(width - 8, Math.max(4, width - 8))
  const corridorY = Math.round(height / 2)

  const addObject = (object: MutableObject): MutableObject => {
    objects.push(object)
    return object
  }
  addObject({ id: 'wall_north', kind: 'wall', position: { x: 0, y: 0 }, width, height: 2, active: true, actionIds: [] })
  addObject({ id: 'wall_south', kind: 'wall', position: { x: 0, y: height - 2 }, width, height: 2, active: true, actionIds: [] })
  addObject({ id: 'wall_west', kind: 'wall', position: { x: 0, y: 2 }, width: 2, height: Math.max(0, height - 4), active: true, actionIds: [] })
  addObject({ id: 'wall_east', kind: 'wall', position: { x: width - 2, y: 2 }, width: 2, height: Math.max(0, height - 4), active: true, actionIds: [] })

  const baffleWallThickness = Math.max(2, Math.min(3, Math.round(width * 0.025)))
  const baffleMinX = Math.round(startX + Math.max(12, (goalX - startX) * 0.32))
  const baffleMaxX = Math.round(goalX - Math.max(12, (goalX - startX) * 0.24))
  const minBaffleHeight = Math.max(3, Math.floor(height * 0.16))
  const maxBaffleHeight = Math.max(
    minBaffleHeight,
    Math.min(Math.floor(height * 0.26), Math.floor(height / 2 - (2 + radius + 3) - radius)),
  )
  const baffleZone = Math.max(0, baffleMaxX - baffleMinX)
  const capacity = Math.floor(baffleZone / 16)
  const canFitBaffle = baffleZone > 0 && capacity >= 1 && maxBaffleHeight >= minBaffleHeight && height > 2 * (2 + radius + 3) + radius * 2 + minBaffleHeight
  let baffleCount = 0
  if (canFitBaffle) {
    const capped = Math.min(3, capacity)
    baffleCount = templateId === 'gauntlet'
      ? capped
      : templateId === 'lanes'
        ? intBetween(rng, 1, Math.min(2, capped))
        : intBetween(rng, 1, capped)
  }
  const baffleJitter = baffleCount > 0 ? Math.min(2, baffleZone / (baffleCount * 4)) : 0
  for (let index = 0; index < baffleCount; index += 1) {
    const xRaw = baffleMinX + (baffleZone * (index + 0.5)) / baffleCount + (rng() * 2 - 1) * baffleJitter
    const x = Math.max(baffleMinX, Math.min(baffleMaxX, Math.round(xRaw)))
    const h = intBetween(rng, minBaffleHeight, maxBaffleHeight)
    const topSide = templateId === 'courtyard' ? rng() < 0.5 : index % 2 === 0
    const y = topSide
      ? Math.round(Math.max(2 + radius + 2, height * 0.1))
      : Math.round(Math.max(2 + radius + 2, height - 2 - radius - 3 - h))
    addObject({
      id: `wall_baffle_${index + 1}`,
      kind: 'wall',
      position: { x, y },
      width: baffleWallThickness,
      height: h,
      active: true,
      actionIds: [],
    })
  }

  const goalHeight = Math.max(2, height - 8)
  const goalObject = addObject({
    id: 'goal_finish',
    kind: 'goal',
    position: { x: goalX, y: 4 },
    width: 4,
    height: goalHeight,
    active: true,
    actionIds: ['walk'],
  })

  const checkpointWidth = 3
  const checkpointHeight = Math.max(4, Math.min(8, Math.round(height * 0.11)))
  const checkpointX = Math.max(4, Math.round(goalX - Math.max(10, (goalX - startX) * 0.2)))
  const checkpointY = Math.max(2, Math.min(height - 2 - checkpointHeight, Math.round(corridorY - checkpointHeight / 2)))
  const checkpointObject = addObject({
    id: 'checkpoint_1',
    kind: 'checkpoint',
    position: { x: checkpointX, y: checkpointY },
    width: checkpointWidth,
    height: checkpointHeight,
    active: true,
    actionIds: ['walk'],
  })

  const featureCandidates = (featureWidth: number, featureHeight: number): { x: number; y: number }[] => {
    const xMin = Math.max(4, startX + Math.max(2 * radius + 2, 5))
    const xMax = goalX - featureWidth - 3
    const yMin = Math.max(4, 2 + radius + 1)
    const yMax = height - 2 - radius - 1 - featureHeight
    if (xMax < xMin || yMax < yMin) return []
    const step = Math.max(4, Math.round(2 * radius + 2))
    const candidates: { x: number; y: number }[] = []
    for (let x = Math.round(xMin); x <= Math.round(xMax); x += step) {
      for (let y = Math.round(yMin); y <= Math.round(yMax); y += step) {
        const trial: MutableObject = {
          id: 'candidate',
          kind: 'resource',
          position: { x, y },
          width: featureWidth,
          height: featureHeight,
          active: true,
          actionIds: [],
        }
        if (objects.some(object => objectsOverlapWithMargin(trial, object, 1.5))) continue
        if (starts.some(start => distanceToRect(start.position, { position: trial.position, width: featureWidth, height: featureHeight }) < radius + 1)) continue
        candidates.push({ x, y })
      }
    }
    return candidates
  }

  const placeFeature = (id: string, kind: WorldObject['kind'], featureWidth: number, featureHeight: number, active: boolean): MutableObject | null => {
    const candidates = featureCandidates(featureWidth, featureHeight)
    const chosen = pickOne(rng, candidates)
    if (!chosen) return null
    return addObject({
      id,
      kind,
      position: chosen,
      width: featureWidth,
      height: featureHeight,
      active,
      actionIds: [],
    })
  }

  const switchObject = placeFeature('switch_1', 'switch', 3, 3, false)
  const gateHeight = Math.max(4, Math.min(8, Math.round(height * 0.11)))
  const gateObject = placeFeature('gate_1', 'gate', 2, gateHeight, true)
  const resourcePrimary = placeFeature('resource_1', 'resource', 3, 3, true)
  const resourceSecondary = (templateId !== 'lanes' || rng() < 0.5)
    ? placeFeature('resource_2', 'resource', 3, 3, true)
    : null
  const restSize = Math.max(3, Math.min(4, Math.round(height * 0.07)))
  const restObject = placeFeature('rest_1', 'rest', restSize, restSize, true)
  const puzzleSize = Math.max(3, Math.min(4, Math.round(height * 0.08)))
  const puzzleObject = templateId === 'courtyard' || rng() < 0.75
    ? placeFeature('puzzle_1', 'puzzle', puzzleSize, puzzleSize, true)
    : null

  if (switchObject && gateObject) {
    switchObject.actionIds.push('toggle_gate_1')
    actions.push({
      id: 'toggle_gate_1',
      name: 'Toggle Gate',
      handler: 'interact',
      durationTicks: 6,
      energyCost: 0.04,
      interruptible: false,
      precondition: {
        op: 'all',
        children: [
          { op: 'atObject', objectId: switchObject.id },
          { op: 'objectActive', objectId: switchObject.id, value: false },
        ],
      },
      effects: [
        { op: 'setObjectActive', objectId: switchObject.id, value: true },
        { op: 'setObjectActive', objectId: gateObject.id, value: false },
        { op: 'changeStat', stat: 'confidence', delta: 0.1 },
      ],
    })
  }

  const addResourceAction = (resource: MutableObject, suffix: string, energyGain: number, moraleGain: number): void => {
    const actionId = `collect_resource_${suffix}`
    resource.actionIds.push(actionId)
    actions.push({
      id: actionId,
      name: `Collect Resource ${suffix}`,
      handler: 'interact',
      durationTicks: 4,
      energyCost: 0.02,
      interruptible: true,
      precondition: {
        op: 'all',
        children: [
          { op: 'atObject', objectId: resource.id },
          { op: 'objectActive', objectId: resource.id, value: true },
        ],
      },
      effects: [
        { op: 'setObjectActive', objectId: resource.id, value: false },
        { op: 'changeStat', stat: 'energy', delta: energyGain },
        { op: 'changeStat', stat: 'morale', delta: moraleGain },
      ],
    })
  }
  if (resourcePrimary) addResourceAction(resourcePrimary, '1', 0.2, 0.1)
  if (resourceSecondary) addResourceAction(resourceSecondary, '2', 0.15, 0.05)

  if (restObject) {
    restObject.actionIds.push('rest_at_1')
    actions.push({
      id: 'rest_at_1',
      name: 'Rest at Station',
      handler: 'rest',
      durationTicks: 8,
      energyCost: 0,
      interruptible: true,
      precondition: {
        op: 'all',
        children: [
          { op: 'atObject', objectId: restObject.id },
          { op: 'objectActive', objectId: restObject.id, value: true },
        ],
      },
      effects: [
        { op: 'changeStat', stat: 'energy', delta: 0.25 },
        { op: 'changeStat', stat: 'focus', delta: 0.15 },
        { op: 'changeStat', stat: 'morale', delta: 0.1 },
      ],
    })
  }

  if (puzzleObject) {
    puzzleObject.actionIds.push('solve_puzzle_1')
    actions.push({
      id: 'solve_puzzle_1',
      name: 'Solve Puzzle',
      handler: 'interact',
      durationTicks: 10,
      energyCost: 0.05,
      interruptible: true,
      precondition: {
        op: 'all',
        children: [
          { op: 'atObject', objectId: puzzleObject.id },
          { op: 'objectActive', objectId: puzzleObject.id, value: true },
          { op: 'compareStat', stat: 'focus', cmp: 'gte', value: 0.25 },
        ],
      },
      effects: [
        { op: 'setObjectActive', objectId: puzzleObject.id, value: false },
        { op: 'changeStat', stat: 'confidence', delta: 0.2 },
        { op: 'changeStat', stat: 'focus', delta: -0.05 },
      ],
    })
  }

  const mapId = `seeded-${templateId}-${seed}`
  const mapName = `${template.name} ${seed}`
  const routeObjectIds = [
    switchObject?.id,
    gateObject?.id,
    resourcePrimary?.id,
    resourceSecondary?.id,
    restObject?.id,
    puzzleObject?.id,
    checkpointObject.id,
    goalObject.id,
  ].filter((id): id is string => typeof id === 'string')
  const mapRaw = {
    kind: 'map',
    mapVersion: 1,
    id: mapId,
    name: mapName,
    description: template.description,
    width,
    height,
    minParticipants: 2,
    maxParticipants: 10,
    defaultParticipantCount: participantCount,
    defaultSpawnSlots,
    extraSpawnSlots,
    objects,
    checkpointOrder: [checkpointObject.id],
    laneCheckpointIds: [checkpointObject.id],
    convergenceCheckpointId: checkpointObject.id,
    goalObjectId: goalObject.id,
    routes: [
      {
        id: 'main_route',
        name: `${template.name} Main Route`,
        description: template.description,
        difficulty: templateId === 'gauntlet' ? 'hard' : templateId === 'courtyard' ? 'medium' : 'easy',
        estimatedLength: Math.max(1, Math.round(goalX + 2 - startX)),
        requiresSwitchId: switchObject && gateObject ? switchObject.id : null,
        checkpointIds: [checkpointObject.id],
        objectIds: routeObjectIds,
        waypoints: [
          { x: startX, y: corridorY },
          { x: goalX + 2, y: corridorY },
        ],
      },
    ],
    objectSemantics: {
      wall: 'solidWhenActive',
      gate: 'blockingWhenActive',
      switch: 'pressedWhenActive',
      resource: 'availableWhenActive',
      puzzle: 'unsolvedWhenActive',
      rest: 'availableWhenActive',
      checkpoint: 'armedWhenActive',
      goal: 'openWhenActive',
    },
    endConditions: {
      defaultTickLimit: tickLimit,
      allowManualStop: true,
      allowUnlimited: true,
      tiePolicy: 'competition',
      incompleteStatus: 'dnf',
      completionCondition: 'allActiveFinished',
    },
  }

  const configurationRaw = {
    kind: 'configuration',
    configVersion: 1,
    seed,
    traits: DEFAULT_TRAITS,
    characters: ROSTER.slice(0, participantCount),
    actions,
    scenario: {
      id: mapId,
      name: mapName,
      width,
      height,
      tickLimit,
      starts,
      objects,
      objectives: [
        {
          id: 'reach_checkpoint',
          name: 'Reach the central checkpoint',
          completeWhen: { op: 'atObject', objectId: checkpointObject.id },
        },
        {
          id: 'finish',
          name: 'Reach the finish goal',
          completeWhen: { op: 'atObject', objectId: goalObject.id },
        },
      ],
    },
  }

  const ruleset = createGeneratedRuleset({
    mapId,
    mapName,
    goalObjectId: goalObject.id,
    checkpointObjectId: checkpointObject.id,
    participantTemplateIds: ROSTER.slice(0, participantCount).map(character => character.id),
    tickLimit,
  })

  return { map: mapRaw, configuration: configurationRaw, ruleset }
}

function validateCandidate(candidate: CandidateBuild): CandidateSuccess | CandidateFailure {
  const loaded = loadObstacleCourseBundle(candidate.map, candidate.configuration, candidate.ruleset)
  if (!loaded.ok) {
    return { ok: false, errors: loaded.errors.map(fromCatalogError) }
  }
  const scenarioResult: ValidationResult = validateConfigurationData(loaded.value.configuration, {
    ruleset: loaded.value.ruleset,
    minParticipants: 2,
    maxParticipants: 10,
    maxErrors: 24,
  })
  const mapResult: ValidationResult = validateMapDefinitionData(loaded.value.map, { maxErrors: 24 })
  const merged = finishValidation(
    [...scenarioResult.errors, ...scenarioResult.warnings, ...mapResult.errors, ...mapResult.warnings],
    48,
  )
  if (!merged.ok) return { ok: false, errors: merged.errors }
  return { ok: true, bundle: loaded.value, errors: merged.errors, warnings: merged.warnings }
}

export function generatedCourseValue(bundle: CourseBundle): GeneratedCourseValue {
  return {
    map: bundle.map,
    configuration: bundle.configuration,
    config: bundle.configuration,
    ruleset: bundle.ruleset,
    bundle,
  }
}

export function fingerprintGeneratedCourse(
  map: ObstacleMapDefinition,
  configuration: Configuration,
  ruleset?: CourseRulesetSpec,
): string {
  const mapHash = fnv1aHex(JSON.stringify(map))
  const scenarioHash = fnv1aHex(JSON.stringify(configuration))
  const rulesetHash = ruleset ? fnv1aHex(JSON.stringify(ruleset)) : 'none'
  return `${mapHash}-${scenarioHash}-${rulesetHash}`
}

function buildSuccess(
  bundle: CourseBundle,
  options: NormalizedGenerationOptions,
  attempts: number,
  history: readonly GenerationAttempt[],
  usedFallback: boolean,
  fallbackReason: string | null,
): GeneratedCourseSuccess {
  const value = generatedCourseValue(bundle)
  return {
    ...value,
    ok: true,
    seed: options.seed,
    templateId: options.templateId,
    attempts,
    usedFallback,
    fallbackReason,
    history,
    fingerprint: fingerprintGeneratedCourse(bundle.map, bundle.configuration, bundle.ruleset),
    value,
  }
}

export function generateSeededCourse(input?: GenerateCourseInput): GeneratedCourseResult {
  const normalized = normalizeOptions(input)
  if ('ok' in normalized) return normalized
  const options = normalized
  const history: GenerationAttempt[] = []
  const collectedErrors: ValidationIssue[] = []

  if (options.maxAttempts === 0) {
    const reason = `Retry budget of 0 attempts exhausted; using known valid fallback (${FALLBACK_SOURCE_LABEL}).`
    if (options.fallbackOnExhaustion) {
      const fallback = createKnownValidFallback(options.seed, options.participantCount)
      if (fallback.ok) {
        return buildSuccess(fallback.bundle, options, 0, history, true, reason)
      }
      return generationFailure(options.seed, options.templateId, fallback.errors, {
        attempts: 0,
        fallbackReason: reason,
        history,
      })
    }
    return generationFailure(options.seed, options.templateId, [{
      code: 'invalidProjection',
      path: [],
      message: 'Generation retry budget is 0 and fallback is disabled.',
      hint: 'Allow at least one attempt or enable fallbackOnExhaustion.',
      severity: 'error',
      origin: 'semantic',
    }], { attempts: 0, history })
  }

  for (let index = 0; index < options.maxAttempts; index += 1) {
    const attemptNumber = index + 1
    const layoutSeed = index === 0 ? options.seed : mixGenerationSeed(options.seed, index)
    const candidate = buildCandidate(options, layoutSeed)
    const validated = validateCandidate(candidate)
    if (validated.ok) {
      history.push({
        attempt: attemptNumber,
        attemptSeed: layoutSeed,
        ok: true,
        usedFallback: false,
        errors: [],
      })
      return buildSuccess(validated.bundle, options, attemptNumber, history, false, null)
    }
    const attemptErrors = validated.errors
    collectedErrors.push(...attemptErrors)
    history.push({
      attempt: attemptNumber,
      attemptSeed: layoutSeed,
      ok: false,
      usedFallback: false,
      errors: attemptErrors,
    })
  }

  const reason = `Generated layout failed after ${history.length} attempt(s); using known valid fallback (${FALLBACK_SOURCE_LABEL}).`
  if (options.fallbackOnExhaustion) {
    const fallback = createKnownValidFallback(options.seed, options.participantCount)
    if (fallback.ok) {
      return buildSuccess(fallback.bundle, options, history.length, history, true, reason)
    }
    const merged = finishValidation([...collectedErrors, ...fallback.errors], 48)
    return generationFailure(options.seed, options.templateId, merged.errors, {
      attempts: history.length,
      fallbackReason: reason,
      history,
    })
  }
  const merged = finishValidation(collectedErrors, 48)
  const errors: readonly ValidationIssue[] = merged.errors.length > 0
    ? merged.errors
    : [error(
        'invalidProjection',
        [],
        'Generation attempts produced no valid candidate.',
        'Increase maxAttempts or enable fallbackOnExhaustion.',
      )]
  return generationFailure(options.seed, options.templateId, errors, {
    attempts: history.length,
    fallbackReason: null,
    history,
  })
}

export const generateCourse = generateSeededCourse
