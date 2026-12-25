import type { CatalogLoadError } from '../catalog/types'

export type ValidationErrorCode =
  | CatalogLoadError['code']
  | 'invalidParticipantCount'
  | 'duplicateParticipant'
  | 'startMismatch'
  | 'startOutOfBounds'
  | 'startClearance'
  | 'startOverlap'
  | 'outOfBounds'
  | 'invalidGeometry'
  | 'objectOverlap'
  | 'missingGoal'
  | 'unreachableGoal'
  | 'unreachableRequiredGoal'
  | 'unreachableResource'
  | 'unreachableCheckpoint'
  | 'invalidPrerequisite'
  | 'cyclicPrerequisite'
  | 'unsatisfiedPrerequisite'
  | 'insufficientTeamMembers'
  | 'unknownTeamMember'
  | 'duplicateTeamMember'
  | 'invalidTeam'
  | 'invalidResource'
  | 'missingResource'
  | 'resourceUnavailable'
  | 'unknownReference'
  | 'duplicateId'
  | 'invalidSchema'
  | 'blockedPath'
  | 'noObjectives'
  | 'invalidRule'
  | 'invalidProjection'

export type ValidationSeverity = 'error' | 'warning'

export type ValidationOrigin = 'import' | 'semantic' | 'draft'

export interface ValidationIssue {
  readonly code: ValidationErrorCode
  readonly path: readonly (string | number)[]
  readonly message: string
  readonly hint: string | null
  readonly severity: ValidationSeverity
  readonly origin?: ValidationOrigin
}

export interface ValidationResult {
  readonly ok: boolean
  readonly errors: readonly ValidationIssue[]
  readonly blockers: readonly ValidationIssue[]
  readonly warnings: readonly ValidationIssue[]
}

export interface ValidationOptions {
  readonly minParticipants?: number
  readonly maxParticipants?: number
  readonly minTeamSize?: number
  readonly requireTeamCoverage?: boolean
  readonly requireGoal?: boolean
  readonly requireResourceActions?: boolean
  readonly minResources?: number
  readonly maxResources?: number
  readonly clearance?: number
  readonly gridStep?: number
  readonly maxUnlockIterations?: number
  readonly checkConnectivity?: boolean
  readonly checkPrerequisites?: boolean
  readonly requireStartsClearOfEachOther?: boolean
  readonly requireObjectClearance?: boolean
  readonly requiredGoalIds?: readonly string[]
  readonly requiredResourceIds?: readonly string[]
  readonly requireObjectives?: boolean
  readonly maxErrors?: number
  readonly ruleset?: unknown
  readonly teams?: readonly unknown[]
}

export function error(
  code: ValidationErrorCode,
  path: readonly (string | number)[],
  message: string,
  hint: string | null = null,
  origin: ValidationOrigin = 'semantic',
): ValidationIssue {
  return { code, path, message, hint, severity: 'error', origin }
}

export function warning(
  code: ValidationErrorCode,
  path: readonly (string | number)[],
  message: string,
  hint: string | null = null,
  origin: ValidationOrigin = 'semantic',
): ValidationIssue {
  return { code, path, message, hint, severity: 'warning', origin }
}

export function fromCatalogError(issue: CatalogLoadError): ValidationIssue {
  return {
    code: issue.code,
    path: issue.path,
    message: issue.message,
    hint: issue.hint,
    severity: 'error',
    origin: 'import',
  }
}

export function finishValidation(
  issues: readonly ValidationIssue[],
  maxErrors?: number,
): ValidationResult {
  const deduped: ValidationIssue[] = []
  const seen = new Set<string>()
  for (const issue of issues) {
    const key = `${issue.severity}|${issue.code}|${issue.path.join('.')}|${issue.message}`
    if (seen.has(key)) continue
    seen.add(key)
    deduped.push(issue)
  }
  const limit = maxErrors !== undefined && maxErrors >= 0 ? maxErrors : Number.POSITIVE_INFINITY
  const errors: ValidationIssue[] = []
  const warnings: ValidationIssue[] = []
  let hasErrors = false
  for (const issue of deduped) {
    if (issue.severity === 'warning') warnings.push(issue)
    else {
      hasErrors = true
      if (errors.length < limit) errors.push(issue)
    }
  }
  return {
    ok: !hasErrors,
    errors,
    blockers: errors,
    warnings,
  }
}

export function formatValidationIssues(issues: readonly ValidationIssue[]): string {
  return issues.map(issue => {
    const where = issue.path.length > 0 ? ` at ${issue.path.join('.')}` : ''
    return `${issue.message}${where}${issue.hint ? ` (${issue.hint})` : ''}`
  }).join('\n')
}

export function mergeValidationResults(results: readonly ValidationResult[]): ValidationResult {
  return finishValidation(results.flatMap(result => [...result.errors, ...result.warnings]))
}
