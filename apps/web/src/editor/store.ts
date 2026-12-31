import {
  applyAddParticipant,
  applyEditorPaletteItem,
  createDefaultEditorDraft,
  deleteObject,
  linkSwitchToGate,
  moveObjectSnapped,
  moveStartSnapped,
  normalizeGridSize,
  removeDraftEmergenceRule,
  removeDraftTeamStrategy,
  removeDraftTimedObject,
  removeDraftZoneRule,
  removeParticipant,
  setDraftExtensions,
  setDraftV3,
  setDraftPrimaryMode,
  setDraftRuleset,
  setDraftTeams,
  setFinishGoal,
  updateDraftEndConditions,
  updateDraftLongDuration,
  updateDraftRecoveryPolicy,
  updateEditorSettings,
  updateObject,
  updateStart,
  upsertDraftEmergenceRule,
  upsertDraftTeamStrategy,
  upsertDraftTimedObject,
  upsertDraftZoneRule,
} from './draft'
import { prepareEditorTestPlay, validateEditorDraft } from './validation'
import {
  DEFAULT_EDITOR_GRID_SIZE,
  EDITOR_DRAFT_KIND,
  MAX_EDITOR_HISTORY,
  type EditorAction,
  type EditorDraft,
  type EditorSelection,
  type EditorStore,
  type EditorStoreOptions,
  type EditorStoreState,
  type EditorTestPlayState,
} from './types'
import type { ValidationOptions } from '@traitverse/content/validation/index'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function emptyTestPlay(): EditorTestPlayState {
  return { active: false, attempted: false, config: null, blockers: [] }
}

export function createEditorState(
  initialDraft?: EditorDraft,
  gridSize: number = DEFAULT_EDITOR_GRID_SIZE,
): EditorStoreState {
  return {
    past: [],
    present: initialDraft ?? createDefaultEditorDraft(),
    future: [],
    selected: null,
    gridSize: normalizeGridSize(gridSize),
    testPlay: emptyTestPlay(),
  }
}

export const createInitialEditorState = createEditorState

export function sanitizeEditorSelection(
  draft: EditorDraft,
  selection: EditorSelection | null,
): EditorSelection | null {
  if (selection === null) return null
  if (selection.kind === 'object') {
    return draft.objects.some(object => object.id === selection.id) ? selection : null
  }
  return draft.starts.some(start => start.templateId === selection.templateId) ? selection : null
}

function sameSelection(a: EditorSelection | null, b: EditorSelection | null): boolean {
  if (a === b) return true
  if (a === null || b === null || a.kind !== b.kind) return false
  if (a.kind === 'object' && b.kind === 'object') return a.id === b.id
  if (a.kind === 'start' && b.kind === 'start') return a.templateId === b.templateId
  return false
}

function commitDraft(
  state: EditorStoreState,
  draft: EditorDraft,
  selection?: EditorSelection | null,
): EditorStoreState {
  if (draft === state.present) {
    if (selection === undefined) return state
    const nextSelection = sanitizeEditorSelection(draft, selection)
    if (sameSelection(nextSelection, state.selected)) return state
    return { ...state, selected: nextSelection }
  }
  const requestedSelection = selection === undefined ? state.selected : selection
  return {
    past: [...state.past, state.present].slice(-MAX_EDITOR_HISTORY),
    present: draft,
    future: [],
    selected: sanitizeEditorSelection(draft, requestedSelection),
    gridSize: state.gridSize,
    testPlay: emptyTestPlay(),
  }
}

function replaceDraftState(
  state: EditorStoreState,
  draft: EditorDraft,
  resetHistory: boolean,
  selection: EditorSelection | null | undefined,
): EditorStoreState {
  if (resetHistory) {
    return {
      ...state,
      past: [],
      present: draft,
      future: [],
      selected: sanitizeEditorSelection(draft, selection === undefined ? null : selection),
      testPlay: emptyTestPlay(),
    }
  }
  return commitDraft(state, draft, selection === undefined ? state.selected : selection)
}

export function editorReducer(state: EditorStoreState, action: EditorAction): EditorStoreState {
  switch (action.type) {
    case 'replace-draft':
      return replaceDraftState(state, action.draft, action.resetHistory === true, action.selection)
    case 'select': {
      const nextSelection = sanitizeEditorSelection(state.present, action.selection)
      if (sameSelection(nextSelection, state.selected)) return state
      return { ...state, selected: nextSelection }
    }
    case 'set-grid-size': {
      const nextGridSize = normalizeGridSize(action.gridSize)
      if (nextGridSize === state.gridSize) return state
      return { ...state, gridSize: nextGridSize }
    }
    case 'add-object': {
      const added = applyEditorPaletteItem(state.present, action.paletteId, action.position, state.gridSize)
      if (added.draft === state.present && added.selection === null) return state
      return commitDraft(state, added.draft, added.selection)
    }
    case 'add-goal': {
      const added = applyEditorPaletteItem(state.present, 'goal', action.position, state.gridSize)
      if (added.draft === state.present && added.selection === null) return state
      return commitDraft(state, added.draft, added.selection)
    }
    case 'add-start':
    case 'add-participant': {
      const characterId = action.type === 'add-participant' ? action.characterId : action.templateId
      const added = applyAddParticipant(state.present, characterId, action.position, state.gridSize)
      if (added.templateId === null) return state
      return commitDraft(state, added.draft, added.selection)
    }
    case 'remove-object': {
      const nextDraft = deleteObject(state.present, action.id)
      if (nextDraft === state.present) return state
      const selection = state.selected?.kind === 'object' && state.selected.id === action.id ? null : state.selected
      return commitDraft(state, nextDraft, selection)
    }
    case 'remove-participant':
    case 'remove-start': {
      const nextDraft = removeParticipant(state.present, action.templateId)
      if (nextDraft === state.present) return state
      const selection = state.selected?.kind === 'start' && state.selected.templateId === action.templateId
        ? null
        : state.selected
      return commitDraft(state, nextDraft, selection)
    }
    case 'move-object': {
      const nextDraft = moveObjectSnapped(state.present, action.id, action.position, state.gridSize)
      return commitDraft(state, nextDraft)
    }
    case 'move-start': {
      const nextDraft = moveStartSnapped(state.present, action.templateId, action.position, state.gridSize)
      return commitDraft(state, nextDraft)
    }
    case 'update-object': {
      const nextDraft = updateObject(state.present, action.id, action.patch)
      if (nextDraft === state.present) return state
      let selection = state.selected
      if (selection?.kind === 'object' && selection.id === action.id) {
        const nextId = action.patch.id !== undefined ? action.patch.id : action.id
        selection = { kind: 'object', id: nextId }
      }
      return commitDraft(state, nextDraft, selection)
    }
    case 'update-start': {
      const nextDraft = updateStart(state.present, action.templateId, action.patch, state.gridSize)
      return commitDraft(state, nextDraft)
    }
    case 'update-settings': {
      const nextDraft = updateEditorSettings(state.present, action.patch)
      return commitDraft(state, nextDraft)
    }
    case 'link-switch': {
      const nextDraft = linkSwitchToGate(state.present, action.switchId, action.gateId)
      return commitDraft(state, nextDraft)
    }
    case 'set-finish-goal': {
      const nextDraft = setFinishGoal(state.present, action.goalId)
      return commitDraft(state, nextDraft)
    }
    case 'update-ruleset':
      return commitDraft(state, setDraftRuleset(state.present, action.ruleset))
    case 'update-teams':
      return commitDraft(state, setDraftTeams(state.present, action.teams))
    case 'update-extensions':
      return commitDraft(state, setDraftExtensions(state.present, action.extensions))
    case 'update-v3':
      return commitDraft(state, setDraftV3(state.present, action.v3))
    case 'set-primary-mode':
      return commitDraft(state, setDraftPrimaryMode(state.present, action.mode))
    case 'update-end-conditions':
      return commitDraft(state, updateDraftEndConditions(state.present, action.patch))
    case 'update-recovery-policy':
      return commitDraft(state, updateDraftRecoveryPolicy(state.present, action.patch))
    case 'upsert-timed-object':
      return commitDraft(state, upsertDraftTimedObject(state.present, action.item))
    case 'remove-timed-object':
      return commitDraft(state, removeDraftTimedObject(state.present, action.objectId))
    case 'upsert-zone-rule':
      return commitDraft(state, upsertDraftZoneRule(state.present, action.rule))
    case 'remove-zone-rule':
      return commitDraft(state, removeDraftZoneRule(state.present, action.ruleId))
    case 'upsert-team-strategy':
      return commitDraft(state, upsertDraftTeamStrategy(state.present, action.strategy))
    case 'remove-team-strategy':
      return commitDraft(state, removeDraftTeamStrategy(state.present, action.strategyId))
    case 'upsert-emergence-rule':
      return commitDraft(state, upsertDraftEmergenceRule(state.present, action.rule))
    case 'remove-emergence-rule':
      return commitDraft(state, removeDraftEmergenceRule(state.present, action.ruleId))
    case 'update-long-duration':
      return commitDraft(state, updateDraftLongDuration(state.present, action.patch))
    case 'undo': {
      if (state.past.length === 0) return state
      const previous = state.past[state.past.length - 1]!
      return {
        past: state.past.slice(0, -1),
        present: previous,
        future: [state.present, ...state.future],
        selected: sanitizeEditorSelection(previous, state.selected),
        gridSize: state.gridSize,
        testPlay: emptyTestPlay(),
      }
    }
    case 'redo': {
      if (state.future.length === 0) return state
      const nextDraft = state.future[0]!
      return {
        past: [...state.past, state.present].slice(-MAX_EDITOR_HISTORY),
        present: nextDraft,
        future: state.future.slice(1),
        selected: sanitizeEditorSelection(nextDraft, state.selected),
        gridSize: state.gridSize,
        testPlay: emptyTestPlay(),
      }
    }
    case 'start-test-play': {
      const prepared = prepareEditorTestPlay(state.present, action.options)
      const testPlay: EditorTestPlayState = prepared.ok && prepared.config !== null
        ? { active: true, attempted: true, config: prepared.config, blockers: [] }
        : { active: false, attempted: true, config: null, blockers: prepared.blockers }
      return { ...state, testPlay }
    }
    case 'stop-test-play': {
      if (!state.testPlay.active && !state.testPlay.attempted && state.testPlay.config === null &&
        state.testPlay.blockers.length === 0) {
        return state
      }
      return { ...state, testPlay: emptyTestPlay() }
    }
  }
}

function isEditorDraftInput(value: unknown): value is EditorDraft {
  return isRecord(value) && value['kind'] === EDITOR_DRAFT_KIND && Array.isArray(value['objects'])
}

export function createEditorStore(input?: EditorDraft | EditorStoreOptions): EditorStore {
  const options: EditorStoreOptions = input !== undefined && isEditorDraftInput(input)
    ? { initialDraft: input }
    : (input as EditorStoreOptions | undefined) ?? {}
  let state = createEditorState(options.initialDraft, options.gridSize)
  const listeners = new Set<() => void>()
  const validationOptions = options.validationOptions
  let validationCache: {
    readonly draft: EditorDraft
    readonly options: ValidationOptions | undefined
    readonly value: ReturnType<typeof validateEditorDraft>
  } | null = null

  const publish = (next: EditorStoreState): EditorStoreState => {
    if (next === state) return state
    state = next
    for (const listener of listeners) listener()
    return state
  }

  const dispatch = (action: EditorAction): EditorStoreState => {
    const effective = action.type === 'start-test-play' && action.options === undefined && validationOptions !== undefined
      ? { ...action, options: validationOptions }
      : action
    return publish(editorReducer(state, effective))
  }

  return {
    getState: () => state,
    subscribe: listener => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    dispatch,
    undo: () => dispatch({ type: 'undo' }),
    redo: () => dispatch({ type: 'redo' }),
    getValidation: (options?: ValidationOptions) => {
      const requestedOptions = options ?? validationOptions
      if (
        validationCache !== null &&
        validationCache.draft === state.present &&
        validationCache.options === requestedOptions
      ) {
        return validationCache.value
      }
      const value = validateEditorDraft(state.present, requestedOptions)
      validationCache = { draft: state.present, options: requestedOptions, value }
      return value
    },
    startTestPlay: (options?: ValidationOptions) =>
      dispatch({
        type: 'start-test-play',
        ...(options !== undefined ? { options } : {}),
      }).testPlay,
    stopTestPlay: () => {
      dispatch({ type: 'stop-test-play' })
    },
  }
}

