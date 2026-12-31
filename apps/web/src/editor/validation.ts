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
import { validateShowdownV3Options } from '@traitverse/content/scenarios/showdown/index'
import type { V3Options } from '@traitverse/schema/index'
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
  const knownObjectIds = new Set(draft.objects.map(obj => obj.id))
  const knownActionIds = new Set(draft.actions.map(action => action.id))
  const knownCharacterIds = new Set(draft.characters.map(character => character.id))
  const knownTraitIds = new Set(draft.traits.map(trait => trait.id))
  if (draft.extensions !== undefined) {
    const extRes = validateScenarioExtensions(draft.extensions, {
      knownObjectIds,
      knownActionIds,
      knownTeamIds: new Set((draft.teams ?? draft.ruleset?.teams ?? []).map(team => team.id)),
    })
    if (!extRes.ok) {
      for (const issue of extRes.errors) {
        const mapped = fromCatalogError(issue)
        extraIssues.push({ ...mapped, path: ['extensions', ...mapped.path] })
      }
    }
  }
  if (draft.v3 !== undefined) {
    try {
      const validated = validateShowdownV3Options(draft.v3)
      const world = validated.uncertainty?.world
      if (world && world.mode !== 'disabled') {
        world.eligibleObjectIds?.forEach((id, index) => {
          if (!knownObjectIds.has(id)) {
            extraIssues.push({
              code: 'unknownReference',
              path: ['v3', 'uncertainty', 'world', 'eligibleObjectIds', index],
              message: `V3 eligible object '${id}' does not exist in the scenario.`,
              hint: 'Select an existing object or clear it from V3 luck eligibility.',
              severity: 'error',
              origin: 'semantic',
            })
          }
        })
        world.individualModifiers?.entries.forEach((entry, index) => {
          const characterId = entry.agentId.slice('agent:'.length)
          if (!knownCharacterIds.has(characterId)) {
            extraIssues.push({
              code: 'unknownReference',
              path: ['v3', 'uncertainty', 'world', 'individualModifiers', 'entries', index, 'agentId'],
              message: `V3 luck modifier references missing character '${characterId}'.`,
              hint: 'Remove the stale modifier or restore the character.',
              severity: 'error',
              origin: 'semantic',
            })
          }
        })
      }
      validated.traits?.forEach((row, index) => {
        if (!knownTraitIds.has(row.traitId)) {
          extraIssues.push({
            code: 'unknownReference',
            path: ['v3', 'traits', index, 'traitId'],
            message: `V3 trait override references missing trait '${row.traitId}'.`,
            hint: 'Add the trait definition or remove the override.',
            severity: 'error',
            origin: 'semantic',
          })
        }
      })
      validated.worldActions?.forEach((row, index) => {
        if (!knownActionIds.has(row.actionId)) {
          extraIssues.push({
            code: 'unknownReference',
            path: ['v3', 'worldActions', index, 'actionId'],
            message: `V3 world action references missing action '${row.actionId}'.`,
            hint: 'Choose an action present in the scenario.',
            severity: 'error',
            origin: 'semantic',
          })
        }
        const target = draft.objects.find(object => object.id === row.targetObjectId)
        if (!target) {
          extraIssues.push({
            code: 'unknownReference',
            path: ['v3', 'worldActions', index, 'targetObjectId'],
            message: `V3 world action references missing target object '${row.targetObjectId}'.`,
            hint: 'Choose an existing object or remove the world action override.',
            severity: 'error',
            origin: 'semantic',
          })
        } else if (!target.actionIds.includes(row.actionId)) {
          extraIssues.push({
            code: 'unknownReference',
            path: ['v3', 'worldActions', index],
            message: `V3 world action target '${row.targetObjectId}' does not expose action '${row.actionId}'.`,
            hint: 'Attach the action to the object or update the target.',
            severity: 'error',
            origin: 'semantic',
          })
        }
      })
    } catch (error) {
      extraIssues.push({
        code: 'invalidSchema',
        path: ['v3'],
        message: error instanceof Error ? error.message : 'Invalid V3 options.',
        hint: 'Check V3 uncertainty, learning, evolution and world-action values.',
        severity: 'error',
        origin: 'draft',
      })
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

function draftFromRecord(record: Record<string, unknown>): {
  readonly draft: EditorDraft
  readonly v3Error: string | null
} | null {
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
  const v3Candidate = isConfiguration
    ? (isRecord(record['runtime']) ? record['runtime']['v3'] : undefined)
    : record['v3']
  let v3: V3Options | undefined
  let v3Error: string | null = null
  if (v3Candidate !== undefined) {
    try {
      v3 = validateShowdownV3Options(v3Candidate)
    } catch (error) {
      v3Error = error instanceof Error ? error.message : 'Invalid V3 options in imported draft.'
    }
  }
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
    ...(v3 !== undefined ? { v3 } : {}),
  }
  return { draft, v3Error }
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
  const parsed = draftFromRecord(record)
  if (parsed === null) {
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
  const { draft, v3Error } = parsed
  const baseValidation = validateEditorDraft(draft, options)
  if (v3Error === null) {
    return {
      loaded: true,
      ok: baseValidation.ok,
      draft,
      validation: baseValidation,
      errors: baseValidation.errors,
    }
  }
  const v3Issue: ValidationIssue = {
    code: 'invalidSchema',
    path: ['v3'],
    message: v3Error,
    hint: 'Fix or remove the invalid V3 settings object.',
    severity: 'error',
    origin: 'import',
  }
  const merged = finishValidation([...baseValidation.errors, ...baseValidation.warnings, v3Issue], options.maxErrors)
  const validation: EditorDraftValidation = {
    ...merged,
    blockers: merged.blockers.length > 0 ? merged.blockers : merged.errors,
    playable: false,
    config: null,
    result: merged,
  }
  return {
    loaded: true,
    ok: false,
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
