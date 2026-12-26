import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { validateConfigurationData } from '@traitverse/content/validation/index'
import {
  CUSTOM_SANDBOX_CONFIGURATION,
  CUSTOM_SANDBOX_RULESET,
  SCENARIO_EXTENSIONS_BY_ID,
} from '@traitverse/content/catalog/index'
import {
  addGoal,
  addObjectFromPalette,
  addParticipant,
  applyEditorPaletteItem,
  createBlankEditorDraft,
  createDefaultEditorDraft,
  createEditorStore,
  editorDraftFromConfiguration,
  EditorWorkspace,
  editorReducer,
  getLinkedGateId,
  importEditorDraft,
  moveObjectSnapped,
  prepareEditorTestPlay,
  prepareTestPlay,
  removeParticipant,
  serializeEditorConfiguration,
  serializeEditorDraft,
  snapPoint,
  updateObject,
  validateEditorDraft,
} from './index'

describe('editor draft model', () => {
  it('validates the default curated draft and prepared configuration', () => {
    const draft = createDefaultEditorDraft()
    const validation = validateEditorDraft(draft)
    expect(validation.errors).toEqual([])
    expect(validation.ok).toBe(true)
    expect(validation.playable).toBe(true)
    expect(validation.config).not.toBeNull()
    const prepared = prepareEditorTestPlay(draft)
    expect(prepared.ok).toBe(true)
    expect(prepared.config).not.toBeNull()
    expect(validateConfigurationData(prepared.config!).ok).toBe(true)
  })

  it('snaps and clamps dragged objects and starts', () => {
    expect(snapPoint({ x: 3.4, y: 7.6 }, 1)).toEqual({ x: 3, y: 8 })
    expect(snapPoint({ x: 3.4, y: 7.6 }, 2)).toEqual({ x: 4, y: 8 })
    const draft = createBlankEditorDraft()
    const withWall = addObjectFromPalette(draft, 'wall', { x: 5.2, y: 6.8 }, 2)
    const wall = withWall.objects[0]!
    expect(wall.position).toEqual({ x: 6, y: 6 })
    const moved = moveObjectSnapped(withWall, wall.id, { x: 999, y: 999 }, 2)
    const movedWall = moved.objects[0]!
    expect(movedWall.position.x + movedWall.width).toBeLessThanOrEqual(draft.width)
    expect(movedWall.position.y + movedWall.height).toBeLessThanOrEqual(draft.height)
    expect(movedWall.position.x % 2).toBe(0)
  })

  it('adds goals with a finish objective and interactive resources with actions', () => {
    const blank = createBlankEditorDraft()
    const withGoal = addGoal(blank, { x: 30, y: 10 }, 1)
    const goal = withGoal.objects.find(object => object.kind === 'goal')!
    expect(goal).toBeDefined()
    expect(withGoal.objectives.some(objective => objective.id === 'finish' && objective.completeWhen.op === 'atObject' && objective.completeWhen.objectId === goal.id)).toBe(true)
    const withResource = addObjectFromPalette(withGoal, 'resource', { x: 12, y: 12 }, 1)
    const resource = withResource.objects.find(object => object.kind === 'resource')!
    expect(resource.actionIds.length).toBeGreaterThan(0)
    expect(withResource.actions.some(action => resource.actionIds.includes(action.id))).toBe(true)
    const validation = validateEditorDraft(withResource)
    expect(validation.ok).toBe(true)
  })

  it('links generated switches and gates in either placement order', () => {
    const blank = createBlankEditorDraft()
    const withSwitch = addObjectFromPalette(blank, 'switch', { x: 10, y: 10 }, 1)
    const switchObject = withSwitch.objects.find(object => object.kind === 'switch')!
    const withGate = addObjectFromPalette(withSwitch, 'gate', { x: 20, y: 10 }, 1)
    const gate = withGate.objects.find(object => object.kind === 'gate')!
    expect(getLinkedGateId(withGate, switchObject.id)).toBe(gate.id)

    const withGateFirst = addObjectFromPalette(blank, 'gate', { x: 20, y: 10 }, 1)
    const gateFirst = withGateFirst.objects.find(object => object.kind === 'gate')!
    const withSwitchSecond = addObjectFromPalette(withGateFirst, 'switch', { x: 10, y: 10 }, 1)
    const switchSecond = withSwitchSecond.objects.find(object => object.kind === 'switch')!
    expect(getLinkedGateId(withSwitchSecond, switchSecond.id)).toBe(gateFirst.id)
  })

  it('edits properties, renames references, adds participants and preserves invalid drafts', () => {
    const blank = createBlankEditorDraft()
    const withGoal = addGoal(blank, { x: 32, y: 10 }, 1)
    const goal = withGoal.objects.find(object => object.kind === 'goal')!
    const renamed = updateObject(withGoal, goal.id, { id: 'goal_renamed', width: 6 })
    expect(renamed.objectives.some(objective => objective.completeWhen.op === 'atObject' && objective.completeWhen.objectId === 'goal_renamed')).toBe(true)
    const withParticipant = addParticipant(renamed, undefined, { x: 8, y: 30 }, 1)
    expect(withParticipant.characters.some(character => character.id === withParticipant.starts[2]?.templateId)).toBe(true)
    const removed = removeParticipant(withParticipant, withParticipant.starts[2]!.templateId)
    expect(removed.starts).toHaveLength(2)
    const removedToInvalid = removeParticipant(removed, removed.starts[0]!.templateId)
    expect(removedToInvalid.starts).toHaveLength(1)
    expect(removedToInvalid.characters).toHaveLength(1)
    const validation = validateEditorDraft(removedToInvalid)
    expect(validation.ok).toBe(false)
    expect(validation.errors.some(issue => issue.code === 'invalidParticipantCount')).toBe(true)
  })
})

describe('editor store and test-play gating', () => {
  it('supports undo/redo and announces invalid drafts without discarding them', () => {
    const store = createEditorStore({ initialDraft: createBlankEditorDraft(), gridSize: 1 })
    expect(store.getState().present.objects).toHaveLength(0)
    store.dispatch({ type: 'add-object', paletteId: 'goal', position: { x: 30, y: 10 } })
    expect(store.getState().present.objects).toHaveLength(1)
    expect(store.getState().present.objectives.length).toBe(1)
    const invalidResult = store.dispatch({ type: 'update-settings', patch: { width: 1, height: 1 } })
    expect(invalidResult.present.objects).toHaveLength(1)
    expect(invalidResult.past).toHaveLength(2)
    const failedPlay = store.startTestPlay()
    expect(failedPlay.active).toBe(false)
    expect(failedPlay.attempted).toBe(true)
    expect(failedPlay.blockers.length).toBeGreaterThan(0)
    expect(store.getState().present.objects).toHaveLength(1)
    store.undo()
    expect(store.getState().present.width).toBe(40)
    store.undo()
    expect(store.getState().present.objects).toHaveLength(0)
    store.redo()
    expect(store.getState().present.objects).toHaveLength(1)
  })

  it('launches test play only after validation passes', () => {
    const store = createEditorStore(createBlankEditorDraft())
    const failed = store.startTestPlay()
    expect(failed.active).toBe(false)
    expect(failed.blockers.some(issue => issue.code === 'missingGoal')).toBe(true)
    const draft = store.getState().present
    const added = applyEditorPaletteItem(draft, 'goal', { x: 32, y: 10 })
    store.dispatch({ type: 'add-object', paletteId: 'goal', position: { x: 32, y: 10 } })
    expect(store.getState().present.objects.length).toBe(added.draft.objects.length)
    const played = store.startTestPlay()
    expect(played.active).toBe(true)
    expect(played.config).not.toBeNull()
    store.stopTestPlay()
    expect(store.getState().testPlay.active).toBe(false)
  })

  it('loads invalid drafts from JSON while reporting blockers', () => {
    const blank = createBlankEditorDraft()
    const json = serializeEditorDraft(blank)
    const imported = importEditorDraft(json)
    expect(imported.loaded).toBe(true)
    expect(imported.draft).not.toBeNull()
    expect(imported.ok).toBe(false)
    expect(imported.errors.some(issue => issue.code === 'missingGoal')).toBe(true)
    expect(imported.draft?.objects).toEqual([])
  })

  it('keeps reducer pure and handles selection sanitization', () => {
    const state = createEditorStore(createBlankEditorDraft()).getState()
    const selected = editorReducer(state, { type: 'select', selection: { kind: 'object', id: 'missing' } })
    expect(selected.selected).toBeNull()
  })
})

describe('editor workspace rendering', () => {
  it('server-renders palette, canvas, properties and validation panels without browser globals', () => {
    const html = renderToString(createElement(EditorWorkspace))
    expect(html).toContain('Palette')
    expect(html).toContain('Course canvas')
    expect(html).toContain('Properties')
    expect(html).toContain('Validation')
    expect(html).toContain('Ready to test play.')
    expect(html).toContain('data-object-id="goal_finish"')
  })

  it('prepares test play through both named validation helpers', () => {
    const draft = createDefaultEditorDraft()
    expect(prepareEditorTestPlay(draft).ok).toBe(true)
    expect(prepareTestPlay(draft).ok).toBe(true)
  })

  it('authors, validates, undoes, and round-trips expanded rules while preserving legacy V1 config export', () => {
    const draft = editorDraftFromConfiguration(CUSTOM_SANDBOX_CONFIGURATION, {
      ruleset: CUSTOM_SANDBOX_RULESET,
      teams: CUSTOM_SANDBOX_RULESET.teams,
      extensions: SCENARIO_EXTENSIONS_BY_ID['custom-sandbox'],
    })
    const store = createEditorStore(draft)
    expect(store.getValidation().ok).toBe(true)

    // Update mode, tie policy, recovery, timed schedule, and long-duration bounds.
    store.dispatch({ type: 'set-primary-mode', mode: 'score' })
    store.dispatch({
      type: 'update-end-conditions',
      patch: { tiePolicy: 'dense', allowManualStop: true, tickLimit: null, completionCondition: 'never' },
    })
    store.dispatch({
      type: 'update-recovery-policy',
      patch: { enabled: true, maxRecoveriesPerParticipant: 2, windowTicks: 150 },
    })
    store.dispatch({
      type: 'update-long-duration',
      patch: { enabled: true, unlimited: true, checkpointIntervalTicks: 900, maxRecordedEvents: 8192 },
    })

    const edited = store.getState().present
    expect(edited.ruleset?.endConditions.tiePolicy).toBe('dense')
    expect(edited.extensions?.longDuration.checkpointIntervalTicks).toBe(900)
    expect(store.getValidation().ok).toBe(true)

    // Draft JSON round-trip preserves ruleset, teams, and extensions.
    const roundTripped = importEditorDraft(serializeEditorDraft(edited))
    expect(roundTripped.ok).toBe(true)
    expect(roundTripped.draft?.ruleset?.endConditions.tiePolicy).toBe('dense')
    expect(roundTripped.draft?.extensions?.longDuration.maxRecordedEvents).toBe(8192)

    // Exported V1 Configuration omits draft-only extension fields for schema compatibility.
    const exportedConfig = JSON.parse(serializeEditorConfiguration(edited)) as Record<string, unknown>
    expect(exportedConfig['kind']).toBe('configuration')
    expect(exportedConfig['ruleset']).toBeUndefined()
    expect(exportedConfig['extensions']).toBeUndefined()

    // Invalid timed window surfaces a validation blocker without discarding the draft.
    store.dispatch({
      type: 'upsert-timed-object',
      item: {
        objectId: 'timed_window',
        actionId: 'timed-passage--90--45--sandbox_window',
        kind: 'passage',
        periodTicks: 60,
        openTicks: 90,
        phaseOffsetTicks: 0,
        respawnCooldownTicks: 0,
      },
    })
    expect(store.getValidation().ok).toBe(false)
    expect(store.getState().present.extensions?.timedObjects).toHaveLength(1)
    store.undo()
    expect(store.getValidation().ok).toBe(true)

    const html = renderToString(createElement(EditorWorkspace, { initialDraft: edited }))
    expect(html).toContain('Advanced rules')
    expect(html).toContain('editor-rules-panel')
  })
})
