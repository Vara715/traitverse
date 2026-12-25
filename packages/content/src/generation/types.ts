import type {
  Configuration,
  CourseBundle,
  CourseRulesetSpec,
  ObstacleMapDefinition,
} from '../catalog/types'
import type { ValidationIssue } from '../validation/types'

export type GenerationTemplateId = 'lanes' | 'gauntlet' | 'courtyard'

export interface GenerationTemplateDescriptor {
  readonly id: GenerationTemplateId
  readonly name: string
  readonly description: string
}

export interface GenerateCourseOptions {
  readonly seed?: number
  readonly participantCount?: number
  readonly template?: GenerationTemplateId
  readonly width?: number
  readonly height?: number
  readonly tickLimit?: number | null
  readonly maxAttempts?: number
  readonly maxRetries?: number
  readonly fallbackOnExhaustion?: boolean
}

export interface GenerationAttempt {
  readonly attempt: number
  readonly attemptSeed: number
  readonly ok: boolean
  readonly usedFallback: boolean
  readonly errors: readonly ValidationIssue[]
}

export interface GeneratedCourseValue {
  readonly map: ObstacleMapDefinition
  readonly configuration: Configuration
  readonly config: Configuration
  readonly ruleset: CourseRulesetSpec
  readonly bundle: CourseBundle
}

export interface GeneratedCourseSuccess extends GeneratedCourseValue {
  readonly ok: true
  readonly seed: number
  readonly templateId: GenerationTemplateId
  readonly attempts: number
  readonly usedFallback: boolean
  readonly fallbackReason: string | null
  readonly history: readonly GenerationAttempt[]
  readonly fingerprint: string
  readonly value: GeneratedCourseValue
}

export interface GeneratedCourseFailure {
  readonly ok: false
  readonly seed: number | null
  readonly templateId: GenerationTemplateId | null
  readonly attempts: number
  readonly usedFallback: false
  readonly fallbackReason: string | null
  readonly history: readonly GenerationAttempt[]
  readonly errors: readonly ValidationIssue[]
  readonly value: null
}

export type GeneratedCourseResult = GeneratedCourseSuccess | GeneratedCourseFailure
