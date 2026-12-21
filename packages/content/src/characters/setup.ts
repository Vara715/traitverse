import { CharacterTemplateSchema, LIMITS } from '@traitverse/schema/index'
import { SeedSchema } from '@traitverse/schema/shared'
import type { CharacterTemplate, TraitDefinition } from '@traitverse/schema/index'
import { DEFAULT_TRAIT_BUDGET, PRESET_CHARACTERS } from './presets'
import { BUILTIN_TRAITS, createTraitCatalog, indexTraits } from './traits'

export const BUDGET_EPSILON = 1e-9
export const DEFAULT_CAPABILITY_VALUE = 0.5

export const CAPABILITY_KEYS = [
  'moveSpeed',
  'maxEnergy',
  'perceptionRange',
  'puzzleProficiency',
  'interactionSkill',
  'planningCapacity',
  'learningCapacity',
  'memoryCapacity',
] as const

export type CapabilityKey = (typeof CAPABILITY_KEYS)[number]
export type CapabilityValues = Readonly<Record<CapabilityKey, number>>

export type TraitBudgetMode =
  | { readonly mode: 'equal'; readonly budget: number }
  | { readonly mode: 'unrestricted' }

export const DEFAULT_BUDGET_MODE: TraitBudgetMode = Object.freeze({
  mode: 'equal',
  budget: DEFAULT_TRAIT_BUDGET,
})

export type CapabilityConfig =
  | { readonly mode: 'equal'; readonly shared?: Readonly<Partial<CapabilityValues>> }
  | {
      readonly mode: 'configured'
      readonly shared?: Readonly<Partial<CapabilityValues>>
      readonly perCharacter?: Readonly<Record<string, Readonly<Partial<CapabilityValues>>>>
    }

export const DEFAULT_CAPABILITY_CONFIG: CapabilityConfig = Object.freeze({ mode: 'equal' })

export interface StartPoint {
  readonly x: number
  readonly y: number
}

export interface StartingSlot {
  readonly templateId: string
  readonly slotIndex: number
  readonly position?: StartPoint
}

export interface ConfiguredLineup {
  readonly kind: 'configuredLineup'
  readonly traits: readonly TraitDefinition[]
  readonly characters: readonly CharacterTemplate[]
  readonly budgetMode: TraitBudgetMode
  readonly capabilitiesByCharacterId: Readonly<Record<string, CapabilityValues>>
}

export interface SeededStartingArrangement {
  readonly kind: 'startingArrangement'
  readonly seed: number
  readonly traits: readonly TraitDefinition[]
  readonly characters: readonly CharacterTemplate[]
  readonly budgetMode: TraitBudgetMode
  readonly capabilitiesByCharacterId: Readonly<Record<string, CapabilityValues>>
  readonly order: readonly string[]
  readonly startSlots: readonly StartingSlot[]
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value
}

function assertUnit(value: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new RangeError(`${label} must be a finite number within [0, 1]`)
  }
  return normalizeZero(value)
}

function validateBudgetMode(budgetMode?: TraitBudgetMode): TraitBudgetMode {
  if (!budgetMode) return DEFAULT_BUDGET_MODE
  if (budgetMode.mode === 'unrestricted') {
    return Object.freeze({ mode: 'unrestricted' })
  }
  if (
    typeof budgetMode.budget !== 'number' ||
    !Number.isFinite(budgetMode.budget) ||
    budgetMode.budget < 0 ||
    budgetMode.budget > LIMITS.traits
  ) {
    throw new RangeError(`budgetMode.budget must be within [0, ${LIMITS.traits}]`)
  }
  return Object.freeze({ mode: 'equal', budget: normalizeZero(budgetMode.budget) })
}

function buildCapabilityValues(
  base?: Readonly<Partial<CapabilityValues>>,
  override?: Readonly<Partial<CapabilityValues>>,
  labelPrefix = 'capabilities',
): CapabilityValues {
  const values = {} as Record<CapabilityKey, number>
  for (const key of CAPABILITY_KEYS) {
    const raw = override?.[key] ?? base?.[key] ?? DEFAULT_CAPABILITY_VALUE
    values[key] = assertUnit(raw, `${labelPrefix}.${key}`)
  }
  return Object.freeze(values)
}

export const EQUAL_DEFAULT_CAPABILITIES: CapabilityValues = buildCapabilityValues()

/**
 * Resolve per-character starting capabilities using either equal defaults (shared baseline,
 * defaulting to `0.5` across all fields) or configured per-character alternatives.
 */
export function resolveCharacterCapabilities(
  characterIds: readonly string[],
  config: CapabilityConfig = DEFAULT_CAPABILITY_CONFIG,
): Readonly<Record<string, CapabilityValues>> {
  const knownIds = new Set(characterIds)
  if (config.mode === 'configured' && config.perCharacter) {
    for (const id of Object.keys(config.perCharacter)) {
      if (!knownIds.has(id)) {
        throw new Error(`Unknown character reference in capability overrides: ${id}`)
      }
    }
  }
  const shared = buildCapabilityValues(config.shared, undefined, 'capabilities.shared')
  const byCharacter: Record<string, CapabilityValues> = {}
  for (const id of characterIds) {
    const override = config.mode === 'configured' && config.perCharacter && Object.hasOwn(config.perCharacter, id)
      ? config.perCharacter[id]
      : undefined
    byCharacter[id] = override
      ? buildCapabilityValues(shared, override, `capabilities.${id}`)
      : shared
  }
  return Object.freeze(byCharacter)
}

/** Validate a character lineup against catalog references, bounds, size limits, and budget mode. */
export function validateCharacterLineup(
  characters: readonly CharacterTemplate[],
  catalog: readonly TraitDefinition[],
  budgetMode: TraitBudgetMode = DEFAULT_BUDGET_MODE,
): readonly CharacterTemplate[] {
  const normalizedBudget = validateBudgetMode(budgetMode)
  if (characters.length < 2 || characters.length > LIMITS.agents) {
    throw new RangeError(`Character lineup must contain 2..${LIMITS.agents} characters`)
  }
  const traitIndex = indexTraits(catalog)
  const seenCharacters = new Set<string>()
  const parsedCharacters: CharacterTemplate[] = []

  for (const raw of characters) {
    const character = CharacterTemplateSchema.parse(raw)
    if (seenCharacters.has(character.id)) {
      throw new Error(`Duplicate character template ID: ${character.id}`)
    }
    seenCharacters.add(character.id)

    let totalIntensity = 0
    for (const entry of character.traits) {
      if (!traitIndex.has(entry.traitId)) {
        throw new Error(`Unknown trait reference ${entry.traitId} on character ${character.id}`)
      }
      totalIntensity += assertUnit(entry.intensity, `characters.${character.id}.${entry.traitId}`)
    }
    totalIntensity = normalizeZero(totalIntensity)

    if (normalizedBudget.mode === 'equal') {
      if (normalizedBudget.budget > character.traits.length) {
        throw new RangeError(
          `Character ${character.id} has only ${character.traits.length} traits for budget ${normalizedBudget.budget}`,
        )
      }
      if (Math.abs(totalIntensity - normalizedBudget.budget) > BUDGET_EPSILON) {
        throw new RangeError(
          `Character ${character.id} trait intensity total ${totalIntensity} does not equal budget ${normalizedBudget.budget}`,
        )
      }
    }

    parsedCharacters.push(character)
  }

  return Object.freeze(parsedCharacters)
}

/** Deterministic Mulberry32 PRNG keyed by an unsigned 32-bit seed (`SeedSchema`). */
export function createSeededRng(seed: number): () => number {
  const validSeed = SeedSchema.parse(seed)
  let state = validSeed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Deterministically shuffle an array copy using Fisher-Yates and an unsigned 32-bit seed. */
export function shuffleStartingOrder<T>(items: readonly T[], seed: number): readonly T[] {
  const rng = createSeededRng(seed)
  const copy = [...items]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    const current = copy[i]!
    const target = copy[j]!
    copy[i] = target
    copy[j] = current
  }
  return Object.freeze(copy)
}

function allocateCappedSimplex(
  count: number,
  budget: number,
  rng: () => number,
): number[] {
  if (count <= 0) {
    throw new RangeError('At least one trait is required to allocate intensities')
  }
  if (budget < 0 || budget > count || !Number.isFinite(budget)) {
    throw new RangeError(`Budget ${budget} cannot be allocated across ${count} traits in [0, 1]`)
  }
  if (budget === 0) return Array.from({ length: count }, () => 0)
  if (budget === count) return Array.from({ length: count }, () => 1)

  const weights = Array.from({ length: count }, () => -Math.log(Math.max(rng(), 1e-9)))
  const values = Array.from({ length: count }, () => 0)
  const free = new Set<number>(Array.from({ length: count }, (_, i) => i))
  let remaining = budget

  while (free.size > 0) {
    let weightSum = 0
    for (const i of free) weightSum += weights[i]!
    if (weightSum <= 0) {
      const equalShare = remaining / free.size
      for (const i of free) values[i] = Math.min(1, Math.max(0, equalShare))
      break
    }

    const saturated: number[] = []
    for (const i of free) {
      const tentative = remaining * (weights[i]! / weightSum)
      if (tentative >= 1) saturated.push(i)
    }
    if (saturated.length === 0) {
      for (const i of free) values[i] = remaining * (weights[i]! / weightSum)
      break
    }
    for (const i of saturated) {
      values[i] = 1
      free.delete(i)
      remaining -= 1
    }
  }

  let currentSum = 0
  for (const v of values) currentSum += v
  let residual = budget - currentSum
  if (residual !== 0) {
    const candidates = free.size > 0
      ? [...free]
      : Array.from({ length: count }, (_, i) => i)
    for (const i of candidates) {
      if (residual === 0) break
      const value = values[i]!
      if (residual > 0) {
        const room = 1 - value
        const step = Math.min(room, residual)
        values[i] = value + step
        residual -= step
      } else {
        const step = Math.min(value, -residual)
        values[i] = value - step
        residual += step
      }
    }
  }

  return values.map((v) => assertUnit(v, 'allocatedIntensity'))
}

/**
 * Generate deterministic trait assignments for a catalog using either equal-budget capped-simplex
 * sampling or unrestricted uniform `[0, 1]` sampling. Built-in and custom traits are treated alike.
 */
export function generateSeededTraitMix(
  traits: readonly TraitDefinition[],
  seed: number,
  budgetMode: TraitBudgetMode = DEFAULT_BUDGET_MODE,
): readonly { readonly traitId: string; readonly intensity: number }[] {
  const normalizedBudget = validateBudgetMode(budgetMode)
  if (traits.length === 0) {
    throw new RangeError('At least one trait definition is required')
  }
  const rng = createSeededRng(seed)
  const intensities = normalizedBudget.mode === 'equal'
    ? allocateCappedSimplex(traits.length, normalizedBudget.budget, rng)
    : traits.map(() => assertUnit(rng(), 'sampledIntensity'))

  return Object.freeze(
    traits.map((trait, index) => Object.freeze({
      traitId: trait.id,
      intensity: intensities[index]!,
    })),
  )
}

export interface CreateConfiguredLineupOptions {
  readonly characters?: readonly CharacterTemplate[]
  readonly baseTraits?: readonly TraitDefinition[]
  readonly customTraits?: readonly TraitDefinition[]
  readonly budgetMode?: TraitBudgetMode
  readonly capabilityConfig?: CapabilityConfig
}

/** Build a validated, immutable lineup supporting custom traits, budgets, and capability options. */
export function createConfiguredLineup(
  options: CreateConfiguredLineupOptions = {},
): ConfiguredLineup {
  const traits = createTraitCatalog(options.customTraits ?? [], options.baseTraits ?? BUILTIN_TRAITS)
  const budgetMode = validateBudgetMode(options.budgetMode)
  const characters = validateCharacterLineup(
    options.characters ?? PRESET_CHARACTERS,
    traits,
    budgetMode,
  )
  const capabilitiesByCharacterId = resolveCharacterCapabilities(
    characters.map((character) => character.id),
    options.capabilityConfig ?? DEFAULT_CAPABILITY_CONFIG,
  )

  return Object.freeze({
    kind: 'configuredLineup',
    traits,
    characters,
    budgetMode,
    capabilitiesByCharacterId,
  })
}

export interface CreateSeededStartingArrangementOptions extends CreateConfiguredLineupOptions {
  readonly seed: number
  readonly randomizeOrder?: boolean
  readonly randomizeTraits?: boolean
  readonly startPositions?: readonly StartPoint[]
}

function validateStartPositions(
  positions: readonly StartPoint[] | undefined,
  characterCount: number,
): readonly StartPoint[] | undefined {
  if (!positions) return undefined
  if (positions.length !== characterCount) {
    throw new RangeError(
      `Expected ${characterCount} start positions, received ${positions.length}`,
    )
  }
  return Object.freeze(positions.map((point, index) => {
    if (
      typeof point.x !== 'number' ||
      !Number.isFinite(point.x) ||
      point.x < 0 ||
      point.x > LIMITS.worldExtent ||
      typeof point.y !== 'number' ||
      !Number.isFinite(point.y) ||
      point.y < 0 ||
      point.y > LIMITS.worldExtent
    ) {
      throw new RangeError(`startPositions.${index} coordinates must be within [0, ${LIMITS.worldExtent}]`)
    }
    return Object.freeze({ x: normalizeZero(point.x), y: normalizeZero(point.y) })
  }))
}

/**
 * Produce a deterministic, immutable starting arrangement keyed by an unsigned 32-bit seed.
 * Supports optional starting-order shuffling, optional seeded trait generation (respecting
 * equal budget or unrestricted `[0, 1]` bounds), custom traits, and capability alternatives.
 */
export function createSeededStartingArrangement(
  options: CreateSeededStartingArrangementOptions,
): SeededStartingArrangement {
  const seed = SeedSchema.parse(options.seed)
  const traits = createTraitCatalog(options.customTraits ?? [], options.baseTraits ?? BUILTIN_TRAITS)
  const budgetMode = validateBudgetMode(options.budgetMode)
  const sourceCharacters = options.characters ?? PRESET_CHARACTERS
  const randomizeTraits = options.randomizeTraits ?? false
  const randomizeOrder = options.randomizeOrder ?? true
  const startPositions = validateStartPositions(options.startPositions, sourceCharacters.length)

  let characters: readonly CharacterTemplate[]
  if (randomizeTraits) {
    const rng = createSeededRng((seed ^ 0x9e3779b9) >>> 0)
    const sampled = sourceCharacters.map((character) => {
      const charSeed = Math.floor(rng() * 0x1_0000_0000) >>> 0
      return CharacterTemplateSchema.parse({
        id: character.id,
        name: character.name,
        color: character.color,
        traits: generateSeededTraitMix(traits, charSeed, budgetMode),
      })
    })
    characters = validateCharacterLineup(sampled, traits, budgetMode)
  } else {
    characters = validateCharacterLineup(sourceCharacters, traits, budgetMode)
  }

  const orderedIds = randomizeOrder
    ? shuffleStartingOrder(characters.map((character) => character.id), seed)
    : Object.freeze(characters.map((character) => character.id))

  const startSlots: StartingSlot[] = orderedIds.map((templateId, slotIndex) => {
    const position = startPositions?.[slotIndex]
    return position
      ? Object.freeze({ templateId, slotIndex, position })
      : Object.freeze({ templateId, slotIndex })
  })

  const capabilitiesByCharacterId = resolveCharacterCapabilities(
    characters.map((character) => character.id),
    options.capabilityConfig ?? DEFAULT_CAPABILITY_CONFIG,
  )

  return Object.freeze({
    kind: 'startingArrangement',
    seed,
    traits,
    characters,
    budgetMode,
    capabilitiesByCharacterId,
    order: orderedIds,
    startSlots: Object.freeze(startSlots),
  })
}
