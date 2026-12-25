import type {
  Configuration,
  CourseBundle,
  CourseRulesetSpec,
  ObstacleMapDefinition,
} from '../catalog/types'
import { OBSTACLE_COURSE_MAP, createObstacleCourseRulesetSpec } from '../catalog/obstacleCourse'
import { buildObstacleCourseConfiguration, loadObstacleCourseBundle } from '../catalog/loader'
import { validateConfigurationData, validateMapDefinitionData } from '../validation/index'
import { finishValidation, fromCatalogError, type ValidationIssue } from '../validation/types'

export interface KnownValidFallback {
  readonly ok: true
  readonly seed: number
  readonly participantCount: number
  readonly map: ObstacleMapDefinition
  readonly configuration: Configuration
  readonly ruleset: CourseRulesetSpec
  readonly bundle: CourseBundle
  readonly errors: readonly ValidationIssue[]
}

export interface KnownValidFallbackFailure {
  readonly ok: false
  readonly errors: readonly ValidationIssue[]
}

export const FALLBACK_SOURCE_LABEL = 'content/catalog known valid obstacle course'

export function createKnownValidFallback(seed: number, participantCount = 6): KnownValidFallback | KnownValidFallbackFailure {
  const count = Number.isInteger(participantCount) && participantCount >= 2 && participantCount <= 10
    ? participantCount
    : 6
  const built = buildObstacleCourseConfiguration({ seed, participantCount: count })
  if (!built.ok) {
    return { ok: false, errors: built.errors.map(fromCatalogError) }
  }
  const ruleset = createObstacleCourseRulesetSpec({
    tickLimit: built.value.scenario.tickLimit,
    participantTemplateIds: built.value.characters.map(character => character.id),
  })
  const bundle = loadObstacleCourseBundle(OBSTACLE_COURSE_MAP, built.value, ruleset)
  if (!bundle.ok) {
    return { ok: false, errors: bundle.errors.map(fromCatalogError) }
  }
  const semantic = validateConfigurationData(bundle.value.configuration, {
    ruleset: bundle.value.ruleset,
    minParticipants: 2,
    maxParticipants: 10,
  })
  const mapSemantic = validateMapDefinitionData(bundle.value.map)
  const merged = finishValidation([
    ...semantic.errors,
    ...semantic.warnings,
    ...mapSemantic.errors,
    ...mapSemantic.warnings,
  ])
  if (!merged.ok) {
    return { ok: false, errors: merged.errors }
  }
  return {
    ok: true,
    seed,
    participantCount: count,
    map: bundle.value.map,
    configuration: bundle.value.configuration,
    ruleset: bundle.value.ruleset,
    bundle: bundle.value,
    errors: [],
  }
}
