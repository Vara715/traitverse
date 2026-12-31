import type {
  ActionDefinition,
  CatalogCompletionCondition,
  CatalogObjectiveMode,
  CatalogTiePolicy,
  CharacterTemplate,
  Configuration,
  CourseRecoverySpec,
  CourseRulesetSpec,
  CourseTeamSpec,
  Objective,
  TraitDefinition,
  WorldObject,
} from '@traitverse/content/catalog/types'
import type {
  CustomEmergenceRuleSpec,
  LongDurationSpec,
  ScenarioAuthoringExtensions,
  TeamStrategySpec,
  TimedObjectSpec,
  ZoneRuleSpec,
} from '@traitverse/content/catalog/extensions'
import type { V3Options } from '@traitverse/schema/index'
import type { ValidationIssue, ValidationOptions, ValidationResult } from '@traitverse/content/validation/index'
import type { Point } from '@traitverse/content/validation/index'

export const EDITOR_DRAFT_KIND = 'editor-draft' as const
export const DEFAULT_EDITOR_GRID_SIZE = 1
export const MAX_EDITOR_HISTORY = 100

export type EditorObjectKind =
  | 'wall'
  | 'gate'
  | 'switch'
  | 'resource'
  | 'goal'
  | 'checkpoint'
  | 'rest'
  | 'puzzle'

export type EditorPaletteKind = EditorObjectKind | 'start'

export interface EditorPaletteItem {
  readonly id: EditorPaletteKind
  readonly kind: EditorPaletteKind
  readonly label: string
  readonly description: string
  readonly width: number
  readonly height: number
  readonly defaultActive: boolean
  readonly color: string
}

export interface EditorStart {
  readonly templateId: string
  readonly position: Point
}

export interface EditorDraft {
  readonly kind: typeof EDITOR_DRAFT_KIND
  readonly id: string
  readonly name: string
  readonly width: number
  readonly height: number
  readonly tickLimit: number | null
  readonly seed: number
  readonly characters: readonly CharacterTemplate[]
  readonly traits: readonly TraitDefinition[]
  readonly actions: readonly ActionDefinition[]
  readonly starts: readonly EditorStart[]
  readonly objects: readonly WorldObject[]
  readonly objectives: readonly Objective[]
  readonly ruleset?: CourseRulesetSpec
  readonly teams?: readonly CourseTeamSpec[]
  readonly extensions?: ScenarioAuthoringExtensions
  readonly v3?: V3Options | undefined
}

export type EditorSelection =
  | { readonly kind: 'object'; readonly id: string }
  | { readonly kind: 'start'; readonly templateId: string }

export interface EditorObjectPatch {
  readonly id?: string
  readonly kind?: EditorObjectKind
  readonly position?: Point
  readonly width?: number
  readonly height?: number
  readonly active?: boolean
  readonly actionIds?: readonly string[]
}

export interface EditorStartPatch {
  readonly position?: Point
}

export interface EditorDraftSettingsPatch {
  readonly id?: string
  readonly name?: string
  readonly width?: number
  readonly height?: number
  readonly tickLimit?: number | null
  readonly seed?: number
}

export interface EditorDraftValidation extends ValidationResult {
  readonly playable: boolean
  readonly config: Configuration | null
  readonly result: ValidationResult
}

export interface EditorTestPlayState {
  readonly active: boolean
  readonly attempted: boolean
  readonly config: Configuration | null
  readonly blockers: readonly ValidationIssue[]
}

export interface EditorTestPlayPreparation {
  readonly ok: boolean
  readonly config: Configuration | null
  readonly validation: EditorDraftValidation
  readonly blockers: readonly ValidationIssue[]
}

export interface EditorStoreState {
  readonly past: readonly EditorDraft[]
  readonly present: EditorDraft
  readonly future: readonly EditorDraft[]
  readonly selected: EditorSelection | null
  readonly gridSize: number
  readonly testPlay: EditorTestPlayState
}

export type EditorAction =
  | { readonly type: 'replace-draft'; readonly draft: EditorDraft; readonly resetHistory?: boolean; readonly selection?: EditorSelection | null }
  | { readonly type: 'select'; readonly selection: EditorSelection | null }
  | { readonly type: 'set-grid-size'; readonly gridSize: number }
  | { readonly type: 'add-object'; readonly paletteId: EditorPaletteKind; readonly position?: Point }
  | { readonly type: 'add-goal'; readonly position?: Point }
  | { readonly type: 'add-start'; readonly templateId?: string; readonly position?: Point }
  | { readonly type: 'add-participant'; readonly characterId?: string; readonly position?: Point }
  | { readonly type: 'remove-object'; readonly id: string }
  | { readonly type: 'remove-participant'; readonly templateId: string }
  | { readonly type: 'remove-start'; readonly templateId: string }
  | { readonly type: 'move-object'; readonly id: string; readonly position: Point }
  | { readonly type: 'move-start'; readonly templateId: string; readonly position: Point }
  | { readonly type: 'update-object'; readonly id: string; readonly patch: EditorObjectPatch }
  | { readonly type: 'update-start'; readonly templateId: string; readonly patch: EditorStartPatch }
  | { readonly type: 'update-settings'; readonly patch: EditorDraftSettingsPatch }
  | { readonly type: 'link-switch'; readonly switchId: string; readonly gateId: string | null }
  | { readonly type: 'set-finish-goal'; readonly goalId: string }
  | { readonly type: 'update-ruleset'; readonly ruleset: CourseRulesetSpec | undefined }
  | { readonly type: 'update-teams'; readonly teams: readonly CourseTeamSpec[] }
  | { readonly type: 'update-extensions'; readonly extensions: ScenarioAuthoringExtensions | undefined }
  | { readonly type: 'update-v3'; readonly v3: V3Options | undefined }
  | { readonly type: 'set-primary-mode'; readonly mode: CatalogObjectiveMode }
  | { readonly type: 'update-end-conditions'; readonly patch: Partial<{
      readonly tickLimit: number | null
      readonly allowManualStop: boolean
      readonly completionCondition: CatalogCompletionCondition
      readonly tiePolicy: CatalogTiePolicy
      readonly scoreTieBreaker: 'tie' | 'earlierLastScoreTick' | 'higherProgress'
      readonly progressTieBreaker: 'tie' | 'earlierTick'
    }> }
  | { readonly type: 'update-recovery-policy'; readonly patch: Partial<CourseRecoverySpec> }
  | { readonly type: 'upsert-timed-object'; readonly item: TimedObjectSpec }
  | { readonly type: 'remove-timed-object'; readonly objectId: string }
  | { readonly type: 'upsert-zone-rule'; readonly rule: ZoneRuleSpec }
  | { readonly type: 'remove-zone-rule'; readonly ruleId: string }
  | { readonly type: 'upsert-team-strategy'; readonly strategy: TeamStrategySpec }
  | { readonly type: 'remove-team-strategy'; readonly strategyId: string }
  | { readonly type: 'upsert-emergence-rule'; readonly rule: CustomEmergenceRuleSpec }
  | { readonly type: 'remove-emergence-rule'; readonly ruleId: string }
  | { readonly type: 'update-long-duration'; readonly patch: Partial<LongDurationSpec> }
  | { readonly type: 'undo' }
  | { readonly type: 'redo' }
  | { readonly type: 'start-test-play'; readonly options?: ValidationOptions }
  | { readonly type: 'stop-test-play' }

export interface EditorDragPreview {
  readonly kind: 'object' | 'start'
  readonly id: string
  readonly position: Point
}

export interface EditorImportResult {
  readonly loaded: boolean
  readonly ok: boolean
  readonly draft: EditorDraft | null
  readonly validation: EditorDraftValidation | null
  readonly errors: readonly ValidationIssue[]
}

export interface EditorStoreOptions {
  readonly initialDraft?: EditorDraft | undefined
  readonly gridSize?: number | undefined
  readonly validationOptions?: ValidationOptions | undefined
}

export interface EditorStore {
  readonly getState: () => EditorStoreState
  readonly subscribe: (listener: () => void) => () => void
  readonly dispatch: (action: EditorAction) => EditorStoreState
  readonly undo: () => EditorStoreState
  readonly redo: () => EditorStoreState
  readonly getValidation: (options?: ValidationOptions) => EditorDraftValidation
  readonly startTestPlay: (options?: ValidationOptions) => EditorTestPlayState
  readonly stopTestPlay: () => void
}
