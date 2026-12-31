import {
  DEFAULT_OBSTACLE_SEED,
  OBSTACLE_COURSE_CONFIGURATION,
  OBSTACLE_COURSE_MAP,
  buildObstacleCourseConfiguration,
} from '@traitverse/content/catalog/index'
import { BUILTIN_TRAITS, PRESET_CHARACTERS } from '@traitverse/content/characters/index'
import type { RendererMetadata } from '@traitverse/renderer/index'
import { TICKS_PER_SECOND, parseConfiguration } from '@traitverse/schema/index'
import { SeedSchema } from '@traitverse/schema/shared'
import {
  SHOWDOWN_CHARACTERS,
  buildShowdownConfiguration,
  getShowdownChallenge,
} from '@traitverse/content/scenarios/showdown/index'
import type { ShowdownChallengeId } from '@traitverse/content/scenarios/showdown/index'
import type { CharacterTemplate, Configuration } from '@traitverse/schema/index'

export type CourseTemplateSetId = 'course' | 'presets'
export type TemplateSetId = CourseTemplateSetId | 'showdown'

export interface TemplateSetDescriptor {
  readonly id: TemplateSetId
  readonly label: string
  readonly description: string
  readonly characters: readonly CharacterTemplate[]
}

export interface CourseTemplateSetDescriptor extends TemplateSetDescriptor {
  readonly id: CourseTemplateSetId
}

export const COURSE_TEMPLATE_SETS: readonly CourseTemplateSetDescriptor[] = [
  {
    id: 'course',
    label: 'Course templates (6)',
    description: 'A mixed crew from the Tri-Lane Obstacle Course.',
    characters: OBSTACLE_COURSE_CONFIGURATION.characters,
  },
  {
    id: 'presets',
    label: 'Balanced trait presets (6)',
    description: 'Six personalities with equal starting points. Compare their choices on the same course.',
    characters: PRESET_CHARACTERS,
  },
] as const

export interface QuickStartConfigResult {
  readonly ok: true
  readonly config: Configuration
  readonly templateSet: TemplateSetDescriptor
}

export interface QuickStartConfigError {
  readonly ok: false
  readonly message: string
}

export const SHOWDOWN_TEMPLATE_SET: TemplateSetDescriptor = {
  id: 'showdown',
  label: 'Classic Trait Showdown (6)',
  description: 'Six pure personalities with equal budgets and capabilities.',
  characters: SHOWDOWN_CHARACTERS,
}

export function getTemplateSet(id: CourseTemplateSetId): CourseTemplateSetDescriptor {
  return id === 'presets' ? COURSE_TEMPLATE_SETS[1]! : COURSE_TEMPLATE_SETS[0]!
}

export function getShowdownQuickStartConfiguration(
  challengeId: ShowdownChallengeId = 'tri-lane-gauntlet',
  seed: number = getShowdownChallenge('tri-lane-gauntlet').defaultSeed,
): QuickStartConfigResult | QuickStartConfigError {
  const parsedSeed = SeedSchema.safeParse(seed)
  if (!parsedSeed.success) {
    return { ok: false, message: 'Seed must be a whole number from 0 to 4294967295.' }
  }
  const built = buildShowdownConfiguration({ challengeId, seed: parsedSeed.data })
  if (!built.ok) {
    return { ok: false, message: built.errors[0] ?? 'Unable to build showdown configuration.' }
  }
  return {
    ok: true,
    config: built.config,
    templateSet: {
      ...SHOWDOWN_TEMPLATE_SET,
      label: `Classic Trait Showdown · ${built.challenge.name}`,
    },
  }
}

export function parseSeedInput(raw: string): number | null {
  const trimmed = raw.trim()
  if (!trimmed || !/^\d+$/.test(trimmed)) return null
  const value = Number(trimmed)
  const parsed = SeedSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

export function getQuickStartConfiguration(
  templateSetId: CourseTemplateSetId = 'course',
  seed: number = DEFAULT_OBSTACLE_SEED,
): QuickStartConfigResult | QuickStartConfigError {
  const templateSet = getTemplateSet(templateSetId)
  const parsedSeed = SeedSchema.safeParse(seed)
  if (!parsedSeed.success) {
    return {
      ok: false,
      message: 'Seed must be a whole number from 0 to 4294967295.',
    }
  }

  try {
    if (templateSetId === 'course') {
      if (parsedSeed.data === OBSTACLE_COURSE_CONFIGURATION.seed) {
        return {
          ok: true,
          config: parseConfiguration(OBSTACLE_COURSE_CONFIGURATION),
          templateSet,
        }
      }
      const built = buildObstacleCourseConfiguration({ seed: parsedSeed.data })
      if (!built.ok) {
        return {
          ok: false,
          message: built.errors[0]?.message ?? 'Unable to build course configuration.',
        }
      }
      return {
        ok: true,
        config: parseConfiguration(built.value),
        templateSet,
      }
    }

    const built = buildObstacleCourseConfiguration({
      seed: parsedSeed.data,
      characters: PRESET_CHARACTERS,
      traits: BUILTIN_TRAITS,
    })
    if (!built.ok) {
      return {
        ok: false,
        message: built.errors[0]?.message ?? 'Unable to build preset configuration.',
      }
    }
    return {
      ok: true,
      config: parseConfiguration(built.value),
      templateSet,
    }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'Unable to validate course configuration.',
    }
  }
}

export function buildRendererMetadata(config: Configuration): RendererMetadata {
  const profiles = config.runtime?.capabilitiesByCharacterId
  return {
    worldWidth: config.scenario.width,
    worldHeight: config.scenario.height,
    scenarioName: config.scenario.name,
    characters: config.characters.map((character) => {
      const perceptionRange = profiles && Object.hasOwn(profiles, character.id)
        ? profiles[character.id]?.perceptionRange
        : undefined
      return perceptionRange === undefined
        ? { id: character.id, name: character.name, color: character.color }
        : { id: character.id, name: character.name, color: character.color, perceptionRange }
    }),
  }
}

export function formatSimTime(tick: number): string {
  const safeTick = Math.max(0, Math.floor(tick))
  const totalSeconds = safeTick / TICKS_PER_SECOND
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = Math.floor(totalSeconds % 60)
  const tenths = Math.floor((totalSeconds * 10) % 10)
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${tenths}`
}

export function formatTickProgress(tick: number, tickLimit: number | null): string {
  return tickLimit === null ? `${tick} / ∞` : `${tick} / ${tickLimit}`
}

export { DEFAULT_OBSTACLE_SEED, OBSTACLE_COURSE_MAP }
