import type {
  ActionDefinition,
  CharacterTemplate,
  Configuration,
  ObstacleMapDefinition,
  TraitDefinition,
} from '@traitverse/content/catalog/index'
import {
  DEFAULT_ACTIONS,
  DEFAULT_CHARACTERS,
  DEFAULT_TRAITS,
  RESERVE_CHARACTERS,
  loadConfiguration,
  loadObstacleMap,
} from '@traitverse/content/catalog/index'
import { BUILTIN_TRAITS, createTraitCatalog, generateSeededTraitMix, validateCharacterLineup, type TraitBudgetMode } from '@traitverse/content/characters/index'
import { createKnownValidFallback, generateSeededCourse } from '@traitverse/content/generation/index'
import {
  validateConfigurationData,
  validateMapDefinitionData,
  type ValidationIssue as ContentValidationIssue,
} from '@traitverse/content/validation/index'
import { CharacterTemplateSchema, TraitDefinitionSchema } from '@traitverse/schema/index'
import {
  assertNoSecrets,
  createLocalTraitsArtifact,
  deepFreeze,
  issue,
  validateDialogueParaphraseArtifact,
  validateMapArtifact,
  validateScenarioArtifact,
  validateTraitsArtifact,
  type DialogueParaphraseArtifact,
  type GenerationTask,
  type MapArtifact,
  type ScenarioArtifact,
  type TraitsArtifact,
  type ValidationIssue,
} from '../../../../packages/ai-providers/src/index'

export type TraitValidationMode = 'catalog' | 'addon'

export interface AcceptanceValidationOptions {
  readonly traitMode?: TraitValidationMode | undefined
  readonly budgetMode?: TraitBudgetMode | undefined
  readonly baseTraits?: readonly TraitDefinition[] | undefined
  readonly baseActions?: readonly ActionDefinition[] | undefined
  readonly baseCharacters?: readonly CharacterTemplate[] | undefined
  readonly seed?: number | undefined
}

export interface ValidatedTraitsBundle {
  readonly kind: 'traits'
  readonly traits: readonly TraitDefinition[]
  readonly characters: readonly CharacterTemplate[]
  readonly catalog: readonly TraitDefinition[]
}

export interface ValidatedMapBundle {
  readonly kind: 'map'
  readonly map: ObstacleMapDefinition
}

export interface ValidatedScenarioBundle {
  readonly kind: 'scenario'
  readonly configuration: Configuration
  readonly scenarioArtifact: ScenarioArtifact
}

export interface ValidatedDialogueBundle {
  readonly kind: 'dialogue-paraphrase'
  readonly text: string
}

export type AcceptedGeneratedBundle =
  | ValidatedTraitsBundle
  | ValidatedMapBundle
  | ValidatedScenarioBundle
  | ValidatedDialogueBundle

export type AcceptanceValidationResult<T> =
  | { readonly ok: true; readonly value: T; readonly issues: readonly ValidationIssue[] }
  | { readonly ok: false; readonly issues: readonly ValidationIssue[] }

function fromContentIssues(items: readonly ContentValidationIssue[]): ValidationIssue[] {
  return items.map((item) =>
    issue(
      item.path,
      item.hint ? `${item.message} (${item.hint})` : item.message,
    ),
  )
}

function fromZodIssues(
  prefix: readonly (string | number)[],
  items: readonly { readonly path: readonly (string | number)[]; readonly message: string }[],
): ValidationIssue[] {
  return items.map((item) => issue([...prefix, ...item.path], item.message))
}

/**
 * Validate generated traits and characters using the exact same schema and
 * catalog checks as hand-authored traits (`TraitDefinitionSchema`,
 * `CharacterTemplateSchema`, and `createTraitCatalog`).
 */
export function validateGeneratedTraitsBundle(
  value: unknown,
  options: AcceptanceValidationOptions = {},
): AcceptanceValidationResult<ValidatedTraitsBundle> {
  if (!assertNoSecrets(value)) {
    return {
      ok: false,
      issues: [issue(['traits'], 'Generated traits payload contains a credential pattern')],
    }
  }
  const structural = validateTraitsArtifact(value)
  if (!structural.ok) return { ok: false, issues: structural.issues }

  const issues: ValidationIssue[] = []
  const traits: TraitDefinition[] = []
  const characters: CharacterTemplate[] = []

  structural.value.traits.forEach((rawTrait, index) => {
    const parsed = TraitDefinitionSchema.safeParse(rawTrait)
    if (!parsed.success) {
      issues.push(...fromZodIssues(['traits', index], parsed.error.issues))
    } else {
      traits.push(parsed.data)
    }
  })

  structural.value.characters.forEach((rawCharacter, index) => {
    const parsed = CharacterTemplateSchema.safeParse(rawCharacter)
    if (!parsed.success) {
      issues.push(...fromZodIssues(['characters', index], parsed.error.issues))
    } else {
      characters.push(parsed.data)
    }
  })

  if (issues.length > 0) return { ok: false, issues }

  const baseTraits = options.baseTraits ?? (options.traitMode === 'addon' ? BUILTIN_TRAITS : [])
  let catalog: readonly TraitDefinition[]
  try {
    catalog = createTraitCatalog(traits, baseTraits)
    if (!assertNoSecrets(catalog)) {
      return { ok: false, issues: [issue(['catalog'], 'The combined catalog contains restricted content')] }
    }
    validateCharacterLineup(characters, catalog, options.budgetMode ?? { mode: 'unrestricted' })
  } catch (error) {
    return {
      ok: false,
      issues: [issue(['traits'], error instanceof Error ? error.message : 'Trait catalog validation failed')],
    }
  }

  return {
    ok: true,
    value: deepFreeze<ValidatedTraitsBundle>({
      kind: 'traits',
      traits,
      characters,
      catalog,
    }),
    issues: [],
  }
}

/**
 * Validate a generated map through the exact same hand-authored map catalog
 * and geometry/clearance/reachability validators (`loadObstacleMap` +
 * `validateMapDefinitionData`).
 */
export function validateGeneratedMapBundle(
  value: unknown,
  _options: AcceptanceValidationOptions = {},
): AcceptanceValidationResult<ValidatedMapBundle> {
  if (!assertNoSecrets(value)) {
    return {
      ok: false,
      issues: [issue(['map'], 'Generated map payload contains a credential pattern')],
    }
  }
  const structural = validateMapArtifact(value)
  if (!structural.ok) return { ok: false, issues: structural.issues }

  const loaded = loadObstacleMap(structural.value.map)
  if (!loaded.ok) {
    return {
      ok: false,
      issues: loaded.errors.map((err) =>
        issue(['map', ...err.path], err.hint ? `${err.message} (${err.hint})` : err.message),
      ),
    }
  }

  const semantic = validateMapDefinitionData(loaded.value, {
    checkConnectivity: true,
  })
  if (!semantic.ok) {
    return { ok: false, issues: fromContentIssues(semantic.errors) }
  }

  return {
    ok: true,
    value: deepFreeze<ValidatedMapBundle>({
      kind: 'map',
      map: loaded.value,
    }),
    issues: [],
  }
}

const BASE_MOVEMENT_ACTIONS: readonly ActionDefinition[] = DEFAULT_ACTIONS.filter(
  (action) => action.id === 'walk' || action.id === 'wait',
)

/**
 * Validate a generated scenario by assembling a full `Configuration` and
 * passing it through the exact same validators as hand-authored scenarios
 * (`loadConfiguration` + `validateConfigurationData`).
 */
export function validateGeneratedScenarioBundle(
  value: unknown,
  options: AcceptanceValidationOptions = {},
): AcceptanceValidationResult<ValidatedScenarioBundle> {
  if (!assertNoSecrets(value)) {
    return {
      ok: false,
      issues: [issue(['scenario'], 'Generated scenario payload contains a credential pattern')],
    }
  }
  const structural = validateScenarioArtifact(value)
  if (!structural.ok) return { ok: false, issues: structural.issues }

  const artifact = structural.value
  const roster = [...DEFAULT_CHARACTERS, ...RESERVE_CHARACTERS]
  const characters = artifact.characters ?? options.baseCharacters ??
    artifact.scenario.starts.map(start => roster.find(character => character.id === start.templateId))
  const traits = artifact.traits ?? options.baseTraits ?? DEFAULT_TRAITS
  const actions = options.baseActions ?? BASE_MOVEMENT_ACTIONS
  const rawSeed = options.seed ?? 20261220
  const seed = Number.isInteger(rawSeed) && rawSeed >= 0 && rawSeed <= 0xffff_ffff ? rawSeed : 20261220

  const candidateConfig = {
    kind: 'configuration' as const,
    configVersion: 1 as const,
    seed,
    traits,
    characters,
    actions,
    scenario: artifact.scenario,
  }

  const loaded = loadConfiguration(candidateConfig)
  if (!loaded.ok) {
    return {
      ok: false,
      issues: loaded.errors.map((err) =>
        issue(err.path, err.hint ? `${err.message} (${err.hint})` : err.message),
      ),
    }
  }

  if (!assertNoSecrets(loaded.value)) {
    return { ok: false, issues: [issue(['configuration'], 'The assembled configuration contains restricted content')] }
  }
  try {
    const catalog = createTraitCatalog(loaded.value.traits, [])
    validateCharacterLineup(loaded.value.characters, catalog, options.budgetMode ?? { mode: 'unrestricted' })
  } catch {
    return { ok: false, issues: [issue(['characters'], 'Scenario lineup does not satisfy the selected trait budget or catalog')] }
  }

  const semantic = validateConfigurationData(loaded.value, {
    minParticipants: 2,
    maxParticipants: 10,
    checkConnectivity: true,
  })
  if (!semantic.ok) {
    return { ok: false, issues: fromContentIssues(semantic.errors) }
  }

  return {
    ok: true,
    value: deepFreeze<ValidatedScenarioBundle>({
      kind: 'scenario',
      configuration: loaded.value,
      scenarioArtifact: artifact,
    }),
    issues: [],
  }
}

export function validateGeneratedDialogueBundle(
  value: unknown,
): AcceptanceValidationResult<ValidatedDialogueBundle> {
  if (!assertNoSecrets(value)) {
    return {
      ok: false,
      issues: [issue(['text'], 'Paraphrase contains a credential pattern')],
    }
  }
  const parsed = validateDialogueParaphraseArtifact(value)
  if (!parsed.ok) return { ok: false, issues: parsed.issues }
  return {
    ok: true,
    value: deepFreeze<ValidatedDialogueBundle>({
      kind: 'dialogue-paraphrase',
      text: parsed.value.text,
    }),
    issues: [],
  }
}

export function validateGeneratedArtifactForAcceptance(
  task: GenerationTask,
  artifact: TraitsArtifact | ScenarioArtifact | MapArtifact | DialogueParaphraseArtifact | unknown,
  options: AcceptanceValidationOptions = {},
): AcceptanceValidationResult<AcceptedGeneratedBundle> {
  switch (task) {
    case 'traits':
      return validateGeneratedTraitsBundle(artifact, options)
    case 'map':
      return validateGeneratedMapBundle(artifact, options)
    case 'scenario':
      return validateGeneratedScenarioBundle(artifact, options)
    case 'dialogue-paraphrase':
      return validateGeneratedDialogueBundle(artifact)
  }
}

/**
 * Deterministic, offline-only local template generator backed by the canonical
 * `@traitverse/content/generation` course generator and validated through the
 * exact same acceptance pipeline as provider-generated artifacts.
 */
export function createLocalValidatedFallback(
  task: GenerationTask,
  options: AcceptanceValidationOptions & {
    readonly participantCount?: number | undefined
    readonly originalText?: string | undefined
  } = {},
): AcceptanceValidationResult<AcceptedGeneratedBundle> {
  const rawSeed = options.seed ?? 20261220
  const seed = Number.isInteger(rawSeed) && rawSeed >= 0 && rawSeed <= 0xffff_ffff ? rawSeed : 20261220
  const participantCount = options.participantCount ?? 6

  if (task === 'traits') {
    const local = createLocalTraitsArtifact({ seed, participantCount })
    // Local templates use the default trait IDs. Give add-ons their own IDs
    // and rewrite assignments together before merging with the base catalog.
    const artifact = options.traitMode === 'addon' ? {
      traits: local.traits.map(trait => ({ ...trait, id: 'local_' + trait.id })),
      characters: local.characters.map(character => ({
        ...character,
        traits: character.traits.map(item => ({ ...item, traitId: 'local_' + item.traitId })),
      })),
    } : local
    if (options.budgetMode?.mode === 'equal') {
      try {
        const catalog = createTraitCatalog(artifact.traits.map(trait => TraitDefinitionSchema.parse(trait)), [])
        const characters = artifact.characters.map((character, index) => ({
          ...character, traits: generateSeededTraitMix(catalog, (seed + index) >>> 0, options.budgetMode),
        }))
        return validateGeneratedTraitsBundle({ ...artifact, characters }, options)
      } catch {
        return { ok: false, issues: [issue(['budgetMode'], 'This budget cannot be allocated to the local traits')] }
      }
    }
    return validateGeneratedTraitsBundle(artifact, options)
  }

  if (task === 'dialogue-paraphrase') {
    const text = options.originalText ?? ''
    return validateGeneratedDialogueBundle({ text })
  }

  const generated = generateSeededCourse({ seed, participantCount })
  const course = generated.ok ? generated : createKnownValidFallback(seed, participantCount)
  if (!course.ok) return { ok: false, issues: fromContentIssues(course.errors) }
  if (task === 'map') {
    // The catalog fallback always defaults to six slots, even for a different lineup.
    const slots = [...course.map.defaultSpawnSlots, ...course.map.extraSpawnSlots]
    const count = course.configuration.characters.length
    return validateGeneratedMapBundle({ map: {
      ...course.map, defaultParticipantCount: count,
      defaultSpawnSlots: slots.slice(0, count), extraSpawnSlots: slots.slice(count),
    } })
  }
  const { scenario, traits, actions } = course.configuration
  let characters = course.configuration.characters
  if (options.budgetMode?.mode === 'equal') {
    try {
      characters = characters.map((character, index) => ({
        ...character, traits: generateSeededTraitMix(traits, (seed + index) >>> 0, options.budgetMode),
      }))
    } catch {
      return { ok: false, issues: [issue(['budgetMode'], 'This budget cannot be allocated to the local traits')] }
    }
  }
  return validateGeneratedScenarioBundle(
    { scenario, traits, characters },
    { seed: course.configuration.seed, baseActions: actions, budgetMode: options.budgetMode },
  )
}
