import { parsePlainJsonBoundary } from '@traitverse/content/catalog/inspect'
import { validateScenarioExtensions } from '@traitverse/content/catalog/extensions'
import type { ScenarioAuthoringExtensions } from '@traitverse/content/catalog/extensions'
import type {
  ActionDefinition,
  CharacterTemplate,
  CourseRulesetSpec,
  CourseTeamSpec,
  Objective,
  TraitDefinition,
  WorldObject,
} from '@traitverse/content/catalog/types'
import { validateConfigurationData } from '@traitverse/content/validation/index'
import type { ValidationIssue, ValidationOptions, ValidationResult } from '@traitverse/content/validation/index'
import { finishValidation, fromCatalogError } from '@traitverse/content/validation/types'
import {
  configurationFromEditorDraft,
  editorDraftFromConfiguration,
  ensureFinishObjective,
} from './draft'
import {
  EDITOR_DRAFT_KIND,
  type EditorDraft,
  type EditorDraftValidation,
  type EditorImportResult,
  type EditorStart,
  type EditorTestPlayPreparation,
} from './types'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function asRecordArray<T>(value: unknown): readonly T[] {
  return Array.isArray(value) ? value as readonly T[] : []
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' ? value : fallback
}

function stringOr(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback
}

function normalizeExtras(record: Record<string, unknown>): {
  readonly ruleset?: CourseRulesetSpec
  readonly teams?: readonly CourseTeamSpec[]
  readonly extensions?: ScenarioAuthoringExtensions
} {
  const extras: {
    ruleset?: CourseRulesetSpec
    teams?: readonly CourseTeamSpec[]
    extensions?: ScenarioAuthoringExtensions
  } = {}
  if (isRecord(record['ruleset'])) extras.ruleset = record['ruleset'] as unknown as CourseRulesetSpec
  if (Array.isArray(record['teams'])) extras.teams = record['teams'] as readonly CourseTeamSpec[]
  if (isRecord(record['extensions'])) extras.extensions = record['extensions'] as unknown as ScenarioAuthoringExtensions
  return extras
}

export function validateEditorDraft(
  draft: EditorDraft,
  options: ValidationOptions = {},
): EditorDraftValidation {
  const effectiveOptions: ValidationOptions = {
    ...options,
    ...(options.ruleset === undefined && draft.ruleset !== undefined ? { ruleset: draft.ruleset } : {}),
    ...(options.teams === undefined && draft.teams !== undefined ? { teams: draft.teams } : {}),
  }
  const baseResult = validateConfigurationData(draft, effectiveOptions)
  const extraIssues: ValidationIssue[] = []
  if (draft.extensions !== undefined) {
    const extRes = validateScenarioExtensions(draft.extensions, {
      knownObjectIds: new Set(draft.objects.map(obj => obj.id)),
      knownActionIds: new Set(draft.actions.map(action => action.id)),
      knownTeamIds: new Set((draft.teams ?? draft.ruleset?.teams ?? []).map(team => team.id)),
    })
    if (!extRes.ok) {
      for (const issue of extRes.errors) {
        const mapped = fromCatalogError(issue)
        extraIssues.push({ ...mapped, path: ['extensions', ...mapped.path] })
      }
    }
  }
  const result = extraIssues.length > 0
    ? finishValidation([...baseResult.errors, ...baseResult.warnings, ...extraIssues], options.maxErrors)
    : baseResult
  const blockers = result.blockers.length > 0 ? result.blockers : result.errors
  const playable = result.ok && blockers.length === 0
  const config = playable ? configurationFromEditorDraft(draft) : null
  return {
    ...result,
    blockers,
    playable,
    config,
    result,
  }
}

export const validateDraft = validateEditorDraft
export const validateEditorConfiguration = validateEditorDraft

export function prepareEditorTestPlay(
  draft: EditorDraft,
  options: ValidationOptions = {},
): EditorTestPlayPreparation {
  const validation = validateEditorDraft(draft, options)
  const blockers = validation.blockers
  const ok = validation.playable && validation.config !== null && blockers.length === 0
  return {
    ok,
    config: ok ? validation.config : null,
    validation,
    blockers,
  }
}

export const prepareTestPlay = prepareEditorTestPlay
export const canTestPlayEditorDraft = (draft: EditorDraft, options: ValidationOptions = {}): boolean =>
  prepareEditorTestPlay(draft, options).ok

export function explainEditorBlockers(validation: EditorDraftValidation | ValidationResult): readonly string[] {
  return validation.blockers.map(issue => issue.hint ? `${issue.message} (${issue.hint})` : issue.message)
}

export const explainDraftBlockers = explainEditorBlockers

function draftFromRecord(record: Record<string, unknown>): EditorDraft | null {
  const scenario = isRecord(record['scenario']) ? record['scenario'] : null
  const isConfiguration = scenario !== null && (record['kind'] === 'configuration' || record['kind'] === undefined)
  const source = isConfiguration ? scenario : record
  const hasDraftShape = isConfiguration || record['kind'] === EDITOR_DRAFT_KIND ||
    Array.isArray(record['objects']) || Array.isArray(record['starts'])
  if (!hasDraftShape) return null
  const characters = asRecordArray<CharacterTemplate>(record['characters'])
  const traits = asRecordArray<TraitDefinition>(record['traits'])
  const actions = asRecordArray<ActionDefinition>(record['actions'])
  const rawStarts = asRecordArray<EditorStart>(source['starts'])
  const starts = rawStarts.map((start, index) => {
    if (!isRecord(start)) return { templateId: `#${index}`, position: { x: 0, y: 0 } } as EditorStart
    const templateId = typeof start['templateId'] === 'string' ? start['templateId'] : `#${index}`
    const positionSource: Record<string, unknown> = isRecord(start['position']) ? start['position'] : {}
    return {
      templateId,
      position: {
        x: numberOr(positionSource['x'], 0),
        y: numberOr(positionSource['y'], 0),
      },
    }
  })
  const objects = asRecordArray<WorldObject>(source['objects'])
  const objectives = asRecordArray<Objective>(source['objectives'])
  const tickLimitRaw = source['tickLimit']
  const tickLimit = tickLimitRaw === null || typeof tickLimitRaw === 'number' ? tickLimitRaw : null
  const extras = isConfiguration ? {} : normalizeExtras(record)
  const draft: EditorDraft = {
    kind: EDITOR_DRAFT_KIND,
    id: stringOr(source['id'], 'imported-course'),
    name: stringOr(source['name'], 'Imported Course'),
    width: numberOr(source['width'], 0),
    height: numberOr(source['height'], 0),
    tickLimit,
    seed: numberOr(record['seed'], 1),
    characters,
    traits,
    actions,
    starts,
    objects,
    objectives,
    ...(extras.ruleset !== undefined ? { ruleset: extras.ruleset } : {}),
    ...(extras.teams !== undefined ? { teams: extras.teams } : {}),
    ...(extras.extensions !== undefined ? { extensions: extras.extensions } : {}),
  }
  return draft
}

export function importEditorDraft(
  input: unknown,
  options: ValidationOptions = {},
): EditorImportResult {
  const boundary = parsePlainJsonBoundary(input)
  if (!boundary.ok) {
    const errors = boundary.errors.map(fromCatalogError)
    return { loaded: false, ok: false, draft: null, validation: null, errors }
  }
  const record = isRecord(boundary.value) ? boundary.value : null
  if (record === null) {
    const errors: readonly ValidationIssue[] = [{
      code: 'invalidSchema',
      path: [],
      message: 'Editor input must be a JSON object draft or configuration.',
      hint: 'Provide an editor draft or a configuration object.',
      severity: 'error',
      origin: 'import',
    }]
    return { loaded: false, ok: false, draft: null, validation: null, errors }
  }
  const draft = draftFromRecord(record)
  if (draft === null) {
    const errors: readonly ValidationIssue[] = [{
      code: 'invalidSchema',
      path: [],
      message: 'Unrecognized editor draft or configuration shape.',
      hint: 'Provide an object with scenario fields, or an editor-draft object.',
      severity: 'error',
      origin: 'import',
    }]
    return { loaded: false, ok: false, draft: null, validation: null, errors }
  }
  const validation = validateEditorDraft(draft, options)
  return {
    loaded: true,
    ok: validation.ok,
    draft,
    validation,
    errors: validation.errors,
  }
}

export const parseEditorDraft = importEditorDraft
export const parseEditorDraftInput = importEditorDraft
export const loadEditorDraft = importEditorDraft

export function importConfigurationAsEditorDraft(
  configuration: EditorDraft | Parameters<typeof editorDraftFromConfiguration>[0],
  extras?: {
    readonly ruleset?: CourseRulesetSpec
    readonly teams?: readonly CourseTeamSpec[]
    readonly extensions?: ScenarioAuthoringExtensions
  },
): EditorDraft {
  const record = configuration as unknown as Record<string, unknown>
  if (record['kind'] === EDITOR_DRAFT_KIND) {
    return record as unknown as EditorDraft
  }
  return editorDraftFromConfiguration(
    configuration as Parameters<typeof editorDraftFromConfiguration>[0],
    extras,
  )
}

export function serializeEditorDraft(draft: EditorDraft): string {
  return JSON.stringify(draft, null, 2)
}

export function serializeEditorConfiguration(draft: EditorDraft): string {
  return JSON.stringify(configurationFromEditorDraft(draft), null, 2)
}

export function serializeEditorRuleset(draft: EditorDraft): string | null {
  return draft.ruleset ? JSON.stringify(draft.ruleset, null, 2) : null
}

export function serializeEditorExtensions(draft: EditorDraft): string | null {
  return draft.extensions ? JSON.stringify(draft.extensions, null, 2) : null
}

export function exportEditorDraftJson(draft: EditorDraft): string {
  return serializeEditorDraft(draft)
}

export function exportEditorConfigurationJson(draft: EditorDraft): string {
  return serializeEditorConfiguration(draft)
}

export function regenerateFinishObjective(draft: EditorDraft): EditorDraft {
  const goal = draft.objects.find(object => object.kind === 'goal')
  return goal ? ensureFinishObjective(draft, goal.id) : draft
}

export function editorDraftFromPlainJson(json: string): EditorDraft | null {
  return importEditorDraft(json).draft
}
