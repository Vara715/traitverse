import {
  DEFAULT_ACTIONS,
  DEFAULT_CHARACTERS,
  DEFAULT_TRAITS,
  OBSTACLE_COURSE_CONFIGURATION,
  RESERVE_CHARACTERS,
} from '@traitverse/content/catalog/obstacleCourse'
import {
  SCENARIO_EXTENSIONS_BY_ID,
  createDefaultExtensionsForMode,
} from '@traitverse/content/catalog/extensions'
import type {
  CustomEmergenceRuleSpec,
  LongDurationSpec,
  ScenarioAuthoringExtensions,
  ScenarioModeId,
  TeamStrategySpec,
  TimedObjectSpec,
  ZoneRuleSpec,
} from '@traitverse/content/catalog/extensions'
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
  WorldObject,
} from '@traitverse/content/catalog/types'
import { collectPredicateObjectIds } from '@traitverse/content/validation/index'
import { V3OptionsSchema, type Effect, type Predicate, type V3Options } from '@traitverse/schema/index'
import {
  DEFAULT_EDITOR_GRID_SIZE,
  EDITOR_DRAFT_KIND,
  type EditorDraft,
  type EditorDraftSettingsPatch,
  type EditorObjectKind,
  type EditorObjectPatch,
  type EditorPaletteItem,
  type EditorPaletteKind,
  type EditorSelection,
  type EditorStart,
  type EditorStartPatch,
} from './types'

export const EDITOR_PALETTE_ITEMS: readonly EditorPaletteItem[] = [
  {
    id: 'start',
    kind: 'start',
    label: 'Start',
    description: 'Add a participant spawn with a matching roster template.',
    width: 1,
    height: 1,
    defaultActive: true,
    color: '#0f766e',
  },
  {
    id: 'goal',
    kind: 'goal',
    label: 'Goal',
    description: 'Finish line goal referenced by the finish objective.',
    width: 4,
    height: 8,
    defaultActive: true,
    color: '#10b981',
  },
  {
    id: 'wall',
    kind: 'wall',
    label: 'Wall',
    description: 'Solid barrier that blocks movement while active.',
    width: 4,
    height: 4,
    defaultActive: true,
    color: '#475569',
  },
  {
    id: 'gate',
    kind: 'gate',
    label: 'Gate',
    description: 'Closed barrier that an action can open.',
    width: 2,
    height: 8,
    defaultActive: true,
    color: '#d97706',
  },
  {
    id: 'switch',
    kind: 'switch',
    label: 'Switch',
    description: 'Interactable switch that opens a linked gate.',
    width: 3,
    height: 3,
    defaultActive: false,
    color: '#7c3aed',
  },
  {
    id: 'resource',
    kind: 'resource',
    label: 'Resource',
    description: 'Collectible resource with a generated collection action.',
    width: 3,
    height: 3,
    defaultActive: true,
    color: '#0d9488',
  },
  {
    id: 'checkpoint',
    kind: 'checkpoint',
    label: 'Checkpoint',
    description: 'Intermediate progress marker.',
    width: 3,
    height: 3,
    defaultActive: true,
    color: '#14b8a6',
  },
  {
    id: 'rest',
    kind: 'rest',
    label: 'Rest',
    description: 'Rest station with a generated recovery action.',
    width: 3,
    height: 3,
    defaultActive: true,
    color: '#0284c7',
  },
  {
    id: 'puzzle',
    kind: 'puzzle',
    label: 'Puzzle',
    description: 'Solveable obstacle with a generated puzzle action.',
    width: 3,
    height: 3,
    defaultActive: true,
    color: '#6366f1',
  },
]

export const EDITOR_PALETTE = EDITOR_PALETTE_ITEMS
export const PALETTE_ITEMS = EDITOR_PALETTE_ITEMS

const PALETTE_BY_ID = new Map<EditorPaletteKind, EditorPaletteItem>(
  EDITOR_PALETTE_ITEMS.map(item => [item.id, item]),
)

export function getEditorPaletteItem(id: string): EditorPaletteItem | undefined {
  return PALETTE_BY_ID.get(id as EditorPaletteKind)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function clamp(value: number, minimum: number, maximum: number): number {
  if (!Number.isFinite(value)) return minimum
  return Math.max(minimum, Math.min(maximum, value))
}

export function normalizeGridSize(gridSize: number): number {
  if (!Number.isFinite(gridSize) || gridSize <= 0) return DEFAULT_EDITOR_GRID_SIZE
  return gridSize
}

export function snapValue(value: number, gridSize = DEFAULT_EDITOR_GRID_SIZE): number {
  if (!Number.isFinite(value)) return 0
  const step = normalizeGridSize(gridSize)
  const snapped = Math.round(value / step) * step
  return snapped === 0 ? 0 : Number(snapped.toFixed(6))
}

export function snapToGrid(value: number, gridSize = DEFAULT_EDITOR_GRID_SIZE): number {
  return snapValue(value, gridSize)
}

export function snapPoint(point: { readonly x: number; readonly y: number }, gridSize = DEFAULT_EDITOR_GRID_SIZE): { readonly x: number; readonly y: number } {
  return {
    x: snapValue(point.x, gridSize),
    y: snapValue(point.y, gridSize),
  }
}

export const snapPosition = snapPoint

export function clampObjectPosition(
  position: { readonly x: number; readonly y: number },
  width: number,
  height: number,
  worldWidth: number,
  worldHeight: number,
  gridSize = DEFAULT_EDITOR_GRID_SIZE,
): { readonly x: number; readonly y: number } {
  const snapped = snapPoint(position, gridSize)
  const maxX = Number.isFinite(worldWidth) && worldWidth > 0
    ? Math.max(0, worldWidth - (Number.isFinite(width) ? Math.max(0, width) : 0))
    : 0
  const maxY = Number.isFinite(worldHeight) && worldHeight > 0
    ? Math.max(0, worldHeight - (Number.isFinite(height) ? Math.max(0, height) : 0))
    : 0
  return {
    x: clamp(snapped.x, 0, maxX),
    y: clamp(snapped.y, 0, maxY),
  }
}

export function clampStartPosition(
  point: { readonly x: number; readonly y: number },
  worldWidth: number,
  worldHeight: number,
  gridSize = DEFAULT_EDITOR_GRID_SIZE,
): { readonly x: number; readonly y: number } {
  const snapped = snapPoint(point, gridSize)
  return {
    x: clamp(snapped.x, 0, Number.isFinite(worldWidth) && worldWidth > 0 ? worldWidth : 0),
    y: clamp(snapped.y, 0, Number.isFinite(worldHeight) && worldHeight > 0 ? worldHeight : 0),
  }
}

function copyStart(start: EditorStart): EditorStart {
  return { templateId: start.templateId, position: { x: start.position.x, y: start.position.y } }
}

export function editorDraftFromConfiguration(
  configuration: Configuration,
  extras?: {
    readonly ruleset?: CourseRulesetSpec
    readonly teams?: readonly CourseTeamSpec[]
    readonly extensions?: ScenarioAuthoringExtensions
  },
): EditorDraft {
  const scenario = configuration.scenario
  return {
    kind: EDITOR_DRAFT_KIND,
    id: scenario.id,
    name: scenario.name,
    width: scenario.width,
    height: scenario.height,
    tickLimit: scenario.tickLimit,
    seed: configuration.seed,
    characters: [...configuration.characters],
    traits: [...configuration.traits],
    actions: [...configuration.actions],
    starts: scenario.starts.map(start => ({ templateId: start.templateId, position: { x: start.position.x, y: start.position.y } })),
    objects: [...scenario.objects],
    objectives: [...scenario.objectives],
    ...(extras?.ruleset !== undefined ? { ruleset: extras.ruleset } : {}),
    ...(extras?.teams !== undefined ? { teams: extras.teams } : {}),
    ...(extras?.extensions !== undefined ? { extensions: extras.extensions } : {}),
    ...(configuration.runtime?.v3 ? { v3: V3OptionsSchema.parse(configuration.runtime.v3) } : {}),
  }
}

export const createEditorDraftFromConfiguration = editorDraftFromConfiguration

export function createDefaultEditorDraft(): EditorDraft {
  return editorDraftFromConfiguration(OBSTACLE_COURSE_CONFIGURATION)
}

export const createDefaultDraft = createDefaultEditorDraft
export const createEditorDraft = createDefaultEditorDraft

export function createBlankEditorDraft(): EditorDraft {
  const characters = DEFAULT_CHARACTERS.slice(0, 2)
  return {
    kind: EDITOR_DRAFT_KIND,
    id: 'new-course',
    name: 'New Course',
    width: 40,
    height: 40,
    tickLimit: 600,
    seed: 1,
    characters,
    traits: DEFAULT_TRAITS,
    actions: DEFAULT_ACTIONS.filter(action => action.id === 'walk' || action.id === 'wait'),
    starts: characters.map((character, index) => ({
      templateId: character.id,
      position: { x: 6, y: 8 + index * 16 },
    })),
    objects: [],
    objectives: [],
  }
}

export const createEmptyEditorDraft = createBlankEditorDraft

export function configurationFromEditorDraft(draft: EditorDraft): Configuration {
  return {
    kind: 'configuration',
    configVersion: 1,
    seed: draft.seed,
    traits: draft.traits,
    characters: draft.characters,
    actions: draft.actions,
    scenario: {
      id: draft.id,
      name: draft.name,
      width: draft.width,
      height: draft.height,
      tickLimit: draft.tickLimit,
      starts: draft.starts.map(copyStart),
      objects: draft.objects,
      objectives: draft.objectives,
    },
    ...(draft.v3 ? { runtime: { version: 1, v3: draft.v3 } } : {}),
  }
}

export const draftToConfiguration = configurationFromEditorDraft
export const buildConfigurationFromDraft = configurationFromEditorDraft

const ID_PREFIX: Record<EditorPaletteKind, string> = {
  start: 'start',
  wall: 'wall',
  gate: 'gate',
  switch: 'switch',
  resource: 'resource',
  goal: 'goal',
  checkpoint: 'checkpoint',
  rest: 'rest',
  puzzle: 'puzzle',
}

export function nextObjectId(draft: EditorDraft, kind: EditorPaletteKind): string {
  const prefix = ID_PREFIX[kind]
  const used = new Set(draft.objects.map(object => object.id))
  let index = 1
  while (used.has(`${prefix}_${index}`)) index += 1
  return `${prefix}_${index}`
}

export function nextActionId(draft: EditorDraft, base: string): string {
  const used = new Set(draft.actions.map(action => action.id))
  if (!used.has(base)) return base
  let index = 2
  while (used.has(`${base}_${index}`)) index += 2
  return `${base}_${index}`
}

function predicateObjectIds(predicate: Predicate): string[] {
  return collectPredicateObjectIds(predicate)
}

function replaceObjectIdDeep(value: unknown, from: string, to: string): unknown {
  if (Array.isArray(value)) return value.map(entry => replaceObjectIdDeep(entry, from, to))
  if (isRecord(value)) {
    const next: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      if (key === 'objectId' && entry === from) next[key] = to
      else next[key] = replaceObjectIdDeep(entry, from, to)
    }
    return next
  }
  return value
}

export function updateObjectReferences(draft: EditorDraft, from: string, to: string): EditorDraft {
  if (from === to) return draft
  const ruleset = draft.ruleset
    ? {
        ...draft.ruleset,
        objectives: draft.ruleset.objectives.map(obj => ({
          ...obj,
          completeWhen: replaceObjectIdDeep(obj.completeWhen, from, to) as Predicate,
          eliminationWhen: obj.eliminationWhen ? replaceObjectIdDeep(obj.eliminationWhen, from, to) as Predicate : null,
          progressStages: obj.progressStages.map(stage => ({
            ...stage,
            when: replaceObjectIdDeep(stage.when, from, to) as Predicate,
          })),
        })),
        recoveryPolicy: {
          ...draft.ruleset.recoveryPolicy,
          recoverWhen: draft.ruleset.recoveryPolicy.recoverWhen
            ? replaceObjectIdDeep(draft.ruleset.recoveryPolicy.recoverWhen, from, to) as Predicate
            : null,
        },
      }
    : undefined
  const extensions = draft.extensions
    ? {
        ...draft.extensions,
        timedObjects: draft.extensions.timedObjects.map(item =>
          item.objectId === from ? { ...item, objectId: to } : item),
        zoneRules: draft.extensions.zoneRules.map(rule => ({
          ...rule,
          when: replaceObjectIdDeep(rule.when, from, to) as Predicate,
          effects: replaceObjectIdDeep(rule.effects, from, to) as readonly Effect[],
          targetObjectId: rule.targetObjectId === from ? to : rule.targetObjectId,
        })),
      }
    : undefined
  let v3 = draft.v3
  if (v3 !== undefined) {
    let v3Changed = false
    let nextUncertainty = v3.uncertainty
    const world = v3.uncertainty?.world
    if (world && world.mode !== 'disabled' && world.eligibleObjectIds && world.eligibleObjectIds.includes(from)) {
      v3Changed = true
      nextUncertainty = {
        ...v3.uncertainty!,
        world: {
          ...world,
          eligibleObjectIds: world.eligibleObjectIds.map(id => id === from ? to : id),
        },
      }
    }
    let nextWorldActions = v3.worldActions
    if (v3.worldActions?.some(row => row.targetObjectId === from)) {
      v3Changed = true
      nextWorldActions = v3.worldActions.map(row =>
        row.targetObjectId === from ? { ...row, targetObjectId: to } : row)
    }
    if (v3Changed) {
      v3 = {
        ...v3,
        ...(nextUncertainty !== undefined ? { uncertainty: nextUncertainty } : {}),
        ...(nextWorldActions !== undefined ? { worldActions: nextWorldActions } : {}),
      }
    }
  }
  return {
    ...draft,
    objects: draft.objects.map(object => object.id === from ? { ...object, id: to } : object),
    actions: draft.actions.map(action => ({
      ...action,
      precondition: replaceObjectIdDeep(action.precondition, from, to) as Predicate,
      effects: replaceObjectIdDeep(action.effects, from, to) as readonly Effect[],
    })),
    objectives: draft.objectives.map(objective => ({
      ...objective,
      completeWhen: replaceObjectIdDeep(objective.completeWhen, from, to) as Predicate,
    })),
    ...(ruleset !== undefined ? { ruleset } : {}),
    ...(extensions !== undefined ? { extensions } : {}),
    ...(v3 !== undefined ? { v3 } : {}),
  }
}

function findAction(draft: EditorDraft, actionId: string): ActionDefinition | undefined {
  return draft.actions.find(action => action.id === actionId)
}

function objectAction(draft: EditorDraft, object: WorldObject): ActionDefinition | undefined {
  for (const actionId of object.actionIds) {
    const action = findAction(draft, actionId)
    if (action) return action
  }
  return undefined
}

export function getLinkedGateId(draft: EditorDraft, switchId: string): string | null {
  const switchObject = draft.objects.find(object => object.id === switchId && object.kind === 'switch')
  if (!switchObject) return null
  const gateIds = new Set(draft.objects.filter(object => object.kind === 'gate').map(object => object.id))
  const candidates = draft.actions.filter(action => switchObject.actionIds.includes(action.id))
  for (const action of candidates) {
    for (const effect of action.effects) {
      if (effect.op === 'setObjectActive' && effect.value === false && gateIds.has(effect.objectId)) {
        return effect.objectId
      }
    }
  }
  return null
}

function interactiveAction(
  draft: EditorDraft,
  object: WorldObject,
  linkedGateId: string | null,
): { readonly action: ActionDefinition; readonly actionId: string } | null {
  const id = object.id
  if (object.kind === 'resource') {
    const actionId = nextActionId(draft, `collect_${id}`)
    const action: ActionDefinition = {
      id: actionId,
      name: `Collect ${id}`,
      handler: 'interact',
      durationTicks: 4,
      energyCost: 0.02,
      interruptible: true,
      precondition: {
        op: 'all',
        children: [
          { op: 'atObject', objectId: id },
          { op: 'objectActive', objectId: id, value: true },
        ],
      },
      effects: [
        { op: 'setObjectActive', objectId: id, value: false },
        { op: 'changeStat', stat: 'energy', delta: 0.2 },
        { op: 'changeStat', stat: 'morale', delta: 0.05 },
      ],
    }
    return { action, actionId }
  }
  if (object.kind === 'rest') {
    const actionId = nextActionId(draft, `rest_${id}`)
    const action: ActionDefinition = {
      id: actionId,
      name: `Rest at ${id}`,
      handler: 'rest',
      durationTicks: 8,
      energyCost: 0,
      interruptible: true,
      precondition: {
        op: 'all',
        children: [
          { op: 'atObject', objectId: id },
          { op: 'objectActive', objectId: id, value: true },
        ],
      },
      effects: [
        { op: 'changeStat', stat: 'energy', delta: 0.25 },
        { op: 'changeStat', stat: 'focus', delta: 0.1 },
      ],
    }
    return { action, actionId }
  }
  if (object.kind === 'puzzle') {
    const actionId = nextActionId(draft, `solve_${id}`)
    const action: ActionDefinition = {
      id: actionId,
      name: `Solve ${id}`,
      handler: 'interact',
      durationTicks: 10,
      energyCost: 0.05,
      interruptible: true,
      precondition: {
        op: 'all',
        children: [
          { op: 'atObject', objectId: id },
          { op: 'objectActive', objectId: id, value: true },
          { op: 'compareStat', stat: 'focus', cmp: 'gte', value: 0.25 },
        ],
      },
      effects: [
        { op: 'setObjectActive', objectId: id, value: false },
        { op: 'changeStat', stat: 'confidence', delta: 0.2 },
        { op: 'changeStat', stat: 'focus', delta: -0.05 },
      ],
    }
    return { action, actionId }
  }
  if (object.kind === 'switch') {
    const actionId = nextActionId(draft, `toggle_${id}`)
    const effects: Effect[] = [
      { op: 'setObjectActive', objectId: id, value: true },
      ...(linkedGateId !== null ? [{ op: 'setObjectActive', objectId: linkedGateId, value: false } as Effect] : []),
      { op: 'changeStat', stat: 'confidence', delta: 0.1 },
    ]
    const action: ActionDefinition = {
      id: actionId,
      name: `Activate ${id}`,
      handler: 'interact',
      durationTicks: 6,
      energyCost: 0.04,
      interruptible: false,
      precondition: {
        op: 'all',
        children: [
          { op: 'atObject', objectId: id },
          { op: 'objectActive', objectId: id, value: false },
        ],
      },
      effects,
    }
    return { action, actionId }
  }
  return null
}

function firstGateId(draft: EditorDraft): string | null {
  return draft.objects.find(object => object.kind === 'gate')?.id ?? null
}

export function linkSwitchToGate(draft: EditorDraft, switchId: string, gateId: string | null): EditorDraft {
  const switchObject = draft.objects.find(object => object.id === switchId && object.kind === 'switch')
  if (!switchObject) return draft
  if (gateId !== null) {
    const gate = draft.objects.find(object => object.id === gateId && object.kind === 'gate')
    if (!gate) return draft
  }
  const existing = objectAction(draft, switchObject)
  if (!existing) {
    const created = interactiveAction(draft, switchObject, gateId)
    if (!created) return draft
    return {
      ...draft,
      actions: [...draft.actions, created.action],
      objects: draft.objects.map(object => object.id === switchId
        ? { ...object, actionIds: [...object.actionIds, created.actionId] }
        : object),
    }
  }
  const gateIds = new Set(draft.objects.filter(object => object.kind === 'gate').map(object => object.id))
  const gateEffects = existing.effects.filter(effect =>
    effect.op === 'setObjectActive' && gateIds.has(effect.objectId),
  )
  if (gateId === null && gateEffects.length === 0) return draft
  if (gateId !== null && gateEffects.length === 1 &&
    gateEffects[0]!.op === 'setObjectActive' && gateEffects[0]!.objectId === gateId && gateEffects[0]!.value === false) {
    return draft
  }
  const effects = existing.effects.filter(effect =>
    !(effect.op === 'setObjectActive' && gateIds.has(effect.objectId)),
  )
  if (gateId !== null) effects.push({ op: 'setObjectActive', objectId: gateId, value: false })
  return {
    ...draft,
    actions: draft.actions.map(action => action.id === existing.id ? { ...action, effects } : action),
  }
}

function maybeAutoLinkExistingSwitch(draft: EditorDraft, gateId: string): EditorDraft {
  const switchObject = draft.objects.find(object => object.kind === 'switch')
  if (!switchObject) return draft
  if (getLinkedGateId(draft, switchObject.id) !== null) return draft
  return linkSwitchToGate(draft, switchObject.id, gateId)
}

function ensureInteractiveAction(draft: EditorDraft, object: WorldObject, linkedGateId: string | null): EditorDraft {
  if (object.kind !== 'resource' && object.kind !== 'rest' && object.kind !== 'puzzle' && object.kind !== 'switch') {
    return draft
  }
  const existing = objectAction(draft, object)
  if (existing) {
    if (object.kind === 'switch' && linkedGateId !== null) return linkSwitchToGate(draft, object.id, linkedGateId)
    return draft
  }
  const created = interactiveAction(draft, object, linkedGateId)
  if (!created) return draft
  return {
    ...draft,
    actions: [...draft.actions, created.action],
    objects: draft.objects.map(entry => entry.id === object.id
      ? { ...entry, actionIds: [...entry.actionIds, created.actionId] }
      : entry),
  }
}

export function ensureFinishObjective(draft: EditorDraft, goalId: string): EditorDraft {
  const goalExists = draft.objects.some(object => object.id === goalId && object.kind === 'goal')
  if (!goalExists) return draft
  const finishIndex = draft.objectives.findIndex(objective => objective.id === 'finish')
  const existingGoalIds = new Set(draft.objects.filter(object => object.kind === 'goal').map(object => object.id))
  if (finishIndex >= 0) {
    const finish = draft.objectives[finishIndex]!
    const referenced = predicateObjectIds(finish.completeWhen)
    if (referenced.some(id => id !== goalId && existingGoalIds.has(id))) return draft
    if (referenced.includes(goalId)) return draft
    return {
      ...draft,
      objectives: draft.objectives.map((objective, index) => index === finishIndex
        ? { ...objective, completeWhen: { op: 'atObject', objectId: goalId } }
        : objective),
    }
  }
  return {
    ...draft,
    objectives: [
      ...draft.objectives,
      {
        id: 'finish',
        name: 'Reach the finish goal',
        completeWhen: { op: 'atObject', objectId: goalId },
      },
    ],
  }
}

export const ensureGoalObjective = ensureFinishObjective

export function setFinishGoal(draft: EditorDraft, goalId: string): EditorDraft {
  const goalExists = draft.objects.some(object => object.id === goalId && object.kind === 'goal')
  if (!goalExists) return draft
  const completeWhen: Predicate = { op: 'atObject', objectId: goalId }
  const finishIndex = draft.objectives.findIndex(objective => objective.id === 'finish')
  if (finishIndex >= 0) {
    const current = draft.objectives[finishIndex]!
    if (current.completeWhen.op === 'atObject' && current.completeWhen.objectId === goalId) return draft
    return {
      ...draft,
      objectives: draft.objectives.map((objective, index) => index === finishIndex
        ? { ...objective, completeWhen }
        : objective),
    }
  }
  return {
    ...draft,
    objectives: [...draft.objectives, { id: 'finish', name: 'Reach the finish goal', completeWhen }],
  }
}

function objectAt(draft: EditorDraft, id: string): { readonly object: WorldObject; readonly index: number } | null {
  const index = draft.objects.findIndex(object => object.id === id)
  if (index < 0) return null
  return { object: draft.objects[index]!, index }
}

export function createPaletteObject(
  draft: EditorDraft,
  paletteId: EditorPaletteKind,
  position: { readonly x: number; readonly y: number },
  gridSize = DEFAULT_EDITOR_GRID_SIZE,
): { readonly draft: EditorDraft; readonly object: WorldObject } | null {
  if (paletteId === 'start') return null
  const palette = getEditorPaletteItem(paletteId)
  if (!palette) return null
  const id = nextObjectId(draft, paletteId)
  const placed = clampObjectPosition(position, palette.width, palette.height, draft.width, draft.height, gridSize)
  const object: WorldObject = {
    id,
    kind: paletteId,
    position: placed,
    width: palette.width,
    height: palette.height,
    active: palette.defaultActive,
    actionIds: [],
  }
  let next: EditorDraft = {
    ...draft,
    objects: [...draft.objects, object],
  }
  let updated = next.objects[next.objects.length - 1]!
  if (paletteId === 'switch') {
    const gateId = firstGateId(next)
    next = ensureInteractiveAction(next, updated, gateId)
  } else if (paletteId === 'gate') {
    next = maybeAutoLinkExistingSwitch(next, id)
  }
  updated = next.objects.find(entry => entry.id === id) ?? updated
  if (paletteId === 'goal') {
    next = ensureFinishObjective(next, id)
  } else if (paletteId === 'resource' || paletteId === 'rest' || paletteId === 'puzzle') {
    next = ensureInteractiveAction(next, updated, null)
  }
  return { draft: next, object: updated }
}

interface PaletteAddResultInternal {
  readonly draft: EditorDraft
  readonly objectId: string | null
  readonly startTemplateId: string | null
  readonly selection: EditorSelection | null
}

function participantPool(draft: EditorDraft): readonly CharacterTemplate[] {
  const used = new Set(draft.characters.map(character => character.id))
  return [...DEFAULT_CHARACTERS, ...RESERVE_CHARACTERS].filter(character => !used.has(character.id))
}

function defaultStartPoint(draft: EditorDraft, index: number, gridSize: number): { readonly x: number; readonly y: number } {
  const width = Number.isFinite(draft.width) && draft.width > 0 ? draft.width : 40
  const height = Number.isFinite(draft.height) && draft.height > 0 ? draft.height : 40
  const margin = Math.min(4, Math.max(0, width / 8), Math.max(0, height / 8))
  const spacing = Math.max(2, Math.min(6, height / 12))
  return clampStartPosition({ x: margin, y: margin + index * spacing }, draft.width, draft.height, gridSize)
}

function addParticipantDetailed(
  draft: EditorDraft,
  characterId: string | undefined,
  position: { readonly x: number; readonly y: number } | undefined,
  gridSize: number,
): { readonly draft: EditorDraft; readonly templateId: string | null } {
  const usedCharacters = new Set(draft.characters.map(character => character.id))
  let template: CharacterTemplate | undefined
  if (characterId !== undefined) {
    if (usedCharacters.has(characterId)) return { draft, templateId: null }
    template = [...DEFAULT_CHARACTERS, ...RESERVE_CHARACTERS].find(character => character.id === characterId)
  } else {
    template = participantPool(draft)[0]
  }
  if (!template) return { draft, templateId: null }
  const resolvedPosition = position === undefined
    ? defaultStartPoint(draft, draft.starts.length, gridSize)
    : clampStartPosition(position, draft.width, draft.height, gridSize)
  const start: EditorStart = { templateId: template.id, position: resolvedPosition }
  const startWithoutExisting = draft.starts.filter(entry => entry.templateId !== template.id)
  return {
    draft: {
      ...draft,
      characters: [...draft.characters, template],
      starts: [...startWithoutExisting, start],
    },
    templateId: template.id,
  }
}

function applyPaletteItem(
  draft: EditorDraft,
  paletteId: EditorPaletteKind,
  position: { readonly x: number; readonly y: number } | undefined,
  gridSize: number,
): PaletteAddResultInternal {
  if (paletteId === 'start') {
    const added = addParticipantDetailed(draft, undefined, position, gridSize)
    if (added.templateId === null) {
      return { draft, objectId: null, startTemplateId: null, selection: null }
    }
    return {
      draft: added.draft,
      objectId: null,
      startTemplateId: added.templateId,
      selection: { kind: 'start', templateId: added.templateId },
    }
  }
  const palette = getEditorPaletteItem(paletteId)
  if (!palette) return { draft, objectId: null, startTemplateId: null, selection: null }
  let point = position
  if (point === undefined) {
    const width = Number.isFinite(draft.width) && draft.width > 0 ? draft.width : 40
    const height = Number.isFinite(draft.height) && draft.height > 0 ? draft.height : 40
    const offset = (draft.objects.length % 5) * 2
    point = {
      x: width / 2 - palette.width / 2 + offset,
      y: height / 2 - palette.height / 2 + offset,
    }
  }
  const created = createPaletteObject(draft, paletteId, point, gridSize)
  if (!created) return { draft, objectId: null, startTemplateId: null, selection: null }
  return {
    draft: created.draft,
    objectId: created.object.id,
    startTemplateId: null,
    selection: { kind: 'object', id: created.object.id },
  }
}

export function applyAddParticipant(
  draft: EditorDraft,
  characterId?: string,
  position?: { readonly x: number; readonly y: number },
  gridSize = DEFAULT_EDITOR_GRID_SIZE,
): { readonly draft: EditorDraft; readonly templateId: string | null; readonly selection: EditorSelection | null } {
  const added = addParticipantDetailed(draft, characterId, position, normalizeGridSize(gridSize))
  return {
    draft: added.draft,
    templateId: added.templateId,
    selection: added.templateId !== null ? { kind: 'start', templateId: added.templateId } : null,
  }
}

export function applyEditorPaletteItem(
  draft: EditorDraft,
  paletteId: EditorPaletteKind,
  position?: { readonly x: number; readonly y: number },
  gridSize = DEFAULT_EDITOR_GRID_SIZE,
): { readonly draft: EditorDraft; readonly objectId: string | null; readonly startTemplateId: string | null; readonly selection: EditorSelection | null } {
  return applyPaletteItem(draft, paletteId, position, normalizeGridSize(gridSize))
}

export function addObjectFromPalette(
  draft: EditorDraft,
  paletteId: EditorPaletteKind,
  position?: { readonly x: number; readonly y: number },
  gridSize = DEFAULT_EDITOR_GRID_SIZE,
): EditorDraft {
  return applyEditorPaletteItem(draft, paletteId, position, gridSize).draft
}

export const addPaletteObject = addObjectFromPalette
export const addPaletteItem = addObjectFromPalette

export function addObject(
  draft: EditorDraft,
  paletteId: EditorPaletteKind,
  position?: { readonly x: number; readonly y: number },
  gridSize = DEFAULT_EDITOR_GRID_SIZE,
): EditorDraft {
  return addObjectFromPalette(draft, paletteId, position, gridSize)
}

export function addGoal(
  draft: EditorDraft,
  position?: { readonly x: number; readonly y: number },
  gridSize = DEFAULT_EDITOR_GRID_SIZE,
): EditorDraft {
  return addObjectFromPalette(draft, 'goal', position, gridSize)
}

export function addStart(
  draft: EditorDraft,
  position?: { readonly x: number; readonly y: number },
  gridSize = DEFAULT_EDITOR_GRID_SIZE,
  characterId?: string,
): EditorDraft {
  return addParticipantDetailed(draft, characterId, position, normalizeGridSize(gridSize)).draft
}

export function addParticipant(
  draft: EditorDraft,
  characterId?: string,
  position?: { readonly x: number; readonly y: number },
  gridSize = DEFAULT_EDITOR_GRID_SIZE,
): EditorDraft {
  return addParticipantDetailed(draft, characterId, position, normalizeGridSize(gridSize)).draft
}

export function removeParticipant(draft: EditorDraft, templateId: string): EditorDraft {
  if (!draft.characters.some(character => character.id === templateId) &&
    !draft.starts.some(start => start.templateId === templateId)) {
    return draft
  }
  return {
    ...draft,
    characters: draft.characters.filter(character => character.id !== templateId),
    starts: draft.starts.filter(start => start.templateId !== templateId),
  }
}

export const removeStart = removeParticipant

export function moveObjectSnapped(
  draft: EditorDraft,
  id: string,
  position: { readonly x: number; readonly y: number },
  gridSize = DEFAULT_EDITOR_GRID_SIZE,
): EditorDraft {
  const found = objectAt(draft, id)
  if (!found) return draft
  const { object, index } = found
  const nextPosition = clampObjectPosition(
    position,
    object.width,
    object.height,
    draft.width,
    draft.height,
    gridSize,
  )
  if (nextPosition.x === object.position.x && nextPosition.y === object.position.y) return draft
  return {
    ...draft,
    objects: draft.objects.map((entry, entryIndex) => entryIndex === index ? { ...entry, position: nextPosition } : entry),
  }
}

export const moveObject = moveObjectSnapped
export const snapObjectPosition = moveObjectSnapped

export function moveStartSnapped(
  draft: EditorDraft,
  templateId: string,
  position: { readonly x: number; readonly y: number },
  gridSize = DEFAULT_EDITOR_GRID_SIZE,
): EditorDraft {
  const index = draft.starts.findIndex(start => start.templateId === templateId)
  if (index < 0) return draft
  const current = draft.starts[index]!
  const nextPosition = clampStartPosition(position, draft.width, draft.height, gridSize)
  if (nextPosition.x === current.position.x && nextPosition.y === current.position.y) return draft
  return {
    ...draft,
    starts: draft.starts.map((start, startIndex) => startIndex === index
      ? { templateId: start.templateId, position: nextPosition }
      : start),
  }
}

export const moveStart = moveStartSnapped
export const setStartPosition = moveStartSnapped

export function updateStart(
  draft: EditorDraft,
  templateId: string,
  patch: EditorStartPatch,
  gridSize = DEFAULT_EDITOR_GRID_SIZE,
): EditorDraft {
  if (patch.position === undefined) return draft
  return moveStartSnapped(draft, templateId, patch.position, gridSize)
}

function ensureActionForKind(draft: EditorDraft, object: WorldObject): EditorDraft {
  return ensureInteractiveAction(draft, object, object.kind === 'switch' ? firstGateId(draft) : null)
}

export function updateObject(draft: EditorDraft, id: string, patch: EditorObjectPatch): EditorDraft {
  const found = objectAt(draft, id)
  if (!found) return draft
  const { object, index } = found
  const nextId = patch.id !== undefined ? patch.id : object.id
  let next = nextId !== object.id ? updateObjectReferences(draft, object.id, nextId) : draft
  const current = next.objects[index] ?? object
  const kind: EditorObjectKind = patch.kind ?? current.kind
  const position = patch.position ?? current.position
  const width = patch.width ?? current.width
  const height = patch.height ?? current.height
  const active = patch.active ?? current.active
  const actionIds = patch.actionIds ?? current.actionIds
  const sameActionIds = actionIds === current.actionIds ||
    (actionIds.length === current.actionIds.length && actionIds.every((entry, entryIndex) => entry === current.actionIds[entryIndex]))
  const geometryUnchanged = nextId === current.id && kind === current.kind &&
    position.x === current.position.x && position.y === current.position.y &&
    width === current.width && height === current.height && active === current.active &&
    sameActionIds
  if (!geometryUnchanged) {
    const updated: WorldObject = {
      ...current,
      id: nextId,
      kind,
      position: { x: position.x, y: position.y },
      width,
      height,
      active,
      actionIds: sameActionIds ? current.actionIds : [...actionIds],
    }
    next = {
      ...next,
      objects: next.objects.map((entry, entryIndex) => entryIndex === index ? updated : entry),
    }
    if (kind !== current.kind) next = ensureActionForKind(next, updated)
  }
  if (kind === 'goal') next = ensureFinishObjective(next, nextId)
  return next
}

export const updateObjectProperties = updateObject

export function deleteObject(draft: EditorDraft, id: string): EditorDraft {
  if (!draft.objects.some(object => object.id === id)) return draft
  return {
    ...draft,
    objects: draft.objects.filter(object => object.id !== id),
  }
}

export const removeObject = deleteObject

export function updateEditorSettings(draft: EditorDraft, patch: EditorDraftSettingsPatch): EditorDraft {
  const id = patch.id !== undefined ? patch.id : draft.id
  const name = patch.name !== undefined ? patch.name : draft.name
  const width = patch.width !== undefined ? patch.width : draft.width
  const height = patch.height !== undefined ? patch.height : draft.height
  const tickLimit = patch.tickLimit !== undefined ? patch.tickLimit : draft.tickLimit
  const seed = patch.seed !== undefined ? patch.seed : draft.seed
  if (id === draft.id && name === draft.name && width === draft.width && height === draft.height &&
    tickLimit === draft.tickLimit && seed === draft.seed) {
    return draft
  }
  const ruleset = draft.ruleset && patch.tickLimit !== undefined
    ? {
        ...draft.ruleset,
        endConditions: {
          ...draft.ruleset.endConditions,
          tickLimit,
        },
      }
    : draft.ruleset
  const extensions = draft.extensions && patch.tickLimit !== undefined
    ? {
        ...draft.extensions,
        longDuration: {
          ...draft.extensions.longDuration,
          tickLimit,
          unlimited: tickLimit === null,
        },
      }
    : draft.extensions
  return {
    ...draft,
    id,
    name,
    width,
    height,
    tickLimit,
    seed,
    ...(ruleset !== undefined ? { ruleset } : {}),
    ...(extensions !== undefined ? { extensions } : {}),
  }
}

export const updateDraftSettings = updateEditorSettings

export function ensureDraftRuleset(draft: EditorDraft): CourseRulesetSpec {
  if (draft.ruleset) return draft.ruleset
  const existingTeams = draft.teams ?? []
  return {
    kind: 'ruleset',
    rulesetVersion: 1,
    id: `${draft.id}-rules`,
    name: `${draft.name} Rules`,
    primaryMode: 'completionOrder',
    teams: existingTeams,
    objectives: draft.objectives.length > 0
      ? draft.objectives.map(obj => ({
          id: obj.id,
          name: obj.name,
          mode: 'completionOrder',
          required: obj.id === 'finish',
          terminal: obj.id === 'finish',
          completeWhen: obj.completeWhen,
          points: obj.id === 'finish' ? 100 : 25,
          repeatable: false,
          maxCompletionsPerParticipant: 1,
          cooldownTicks: 0,
          progressStages: [],
          teamRule: null,
          eliminationWhen: null,
          lastActiveRule: null,
        }))
      : [
          {
            id: 'finish',
            name: 'Reach finish',
            mode: 'completionOrder',
            required: true,
            terminal: true,
            completeWhen: { op: 'always' },
            points: 100,
            repeatable: false,
            maxCompletionsPerParticipant: 1,
            cooldownTicks: 0,
            progressStages: [],
            teamRule: null,
            eliminationWhen: null,
            lastActiveRule: null,
          },
        ],
    recoveryPolicy: {
      enabled: false,
      maxRecoveriesPerParticipant: 0,
      windowTicks: null,
      cooldownTicks: 0,
      preserveProgress: true,
      preserveScore: true,
      blocksCompletion: false,
      recoverWhen: null,
    },
    endConditions: {
      tickLimit: draft.tickLimit,
      allowManualStop: true,
      completionCondition: draft.tickLimit === null ? 'never' : 'allActiveFinished',
      tiePolicy: 'competition',
      scoreTieBreaker: 'tie',
      progressTieBreaker: 'earlierTick',
    },
  }
}

export function ensureDraftExtensions(draft: EditorDraft): ScenarioAuthoringExtensions {
  if (draft.extensions) return draft.extensions
  const known = Object.prototype.hasOwnProperty.call(SCENARIO_EXTENSIONS_BY_ID, draft.id)
    ? SCENARIO_EXTENSIONS_BY_ID[draft.id as ScenarioModeId]
    : undefined
  if (known) return known
  return createDefaultExtensionsForMode('custom-sandbox')
}

export function setDraftRuleset(draft: EditorDraft, ruleset: CourseRulesetSpec | undefined): EditorDraft {
  if (ruleset === undefined) {
    const rest = { ...draft }
    delete (rest as { ruleset?: CourseRulesetSpec }).ruleset
    return rest
  }
  return {
    ...draft,
    tickLimit: ruleset.endConditions.tickLimit,
    ruleset,
    teams: ruleset.teams,
  }
}

export function setDraftTeams(draft: EditorDraft, teams: readonly CourseTeamSpec[]): EditorDraft {
  const nextRuleset = draft.ruleset ? { ...draft.ruleset, teams } : undefined
  return {
    ...draft,
    teams,
    ...(nextRuleset !== undefined ? { ruleset: nextRuleset } : {}),
  }
}

export function setDraftExtensions(
  draft: EditorDraft,
  extensions: ScenarioAuthoringExtensions | undefined,
): EditorDraft {
  if (extensions === undefined) {
    const rest = { ...draft }
    delete (rest as { extensions?: ScenarioAuthoringExtensions }).extensions
    return rest
  }
  return { ...draft, extensions }
}

export function setDraftV3(
  draft: EditorDraft,
  v3: V3Options | undefined,
): EditorDraft {
  if (v3 === undefined) {
    const rest = { ...draft }
    delete (rest as { v3?: V3Options }).v3
    return rest
  }
  return { ...draft, v3 }
}

export function setDraftPrimaryMode(draft: EditorDraft, mode: CatalogObjectiveMode): EditorDraft {
  const base = ensureDraftRuleset(draft)
  const defaultCompletion: CatalogCompletionCondition =
    mode === 'teamObjective'
      ? 'teamCompleted'
      : mode === 'lastActive'
        ? 'lastActive'
        : base.endConditions.completionCondition === 'teamCompleted' ||
            base.endConditions.completionCondition === 'allTeamsCompleted' ||
            base.endConditions.completionCondition === 'lastActive'
          ? (base.endConditions.tickLimit === null ? 'never' : 'allActiveFinished')
          : base.endConditions.completionCondition
  const teams = mode === 'teamObjective' && base.teams.length === 0 && draft.characters.length >= 2
    ? [
        { id: 'cobalt', name: 'Cobalt Squad', memberTemplateIds: draft.characters.filter((_, i) => i % 2 === 0).map(c => c.id) },
        { id: 'amber', name: 'Amber Squad', memberTemplateIds: draft.characters.filter((_, i) => i % 2 === 1).map(c => c.id) },
      ].filter(team => team.memberTemplateIds.length > 0)
    : base.teams
  const objectives = base.objectives.map((obj, idx) => {
    const isPrimary = obj.id === 'finish' || idx === base.objectives.length - 1
    if (!isPrimary) return obj
    if (mode === 'teamObjective') {
      return {
        ...obj,
        mode: 'teamObjective' as const,
        teamRule: obj.teamRule ?? { aggregation: 'allMembers' as const, quorumCount: null, requireActiveOnly: false },
      }
    }
    if (mode === 'lastActive') {
      return {
        ...obj,
        mode: 'lastActive' as const,
        eliminationWhen: obj.eliminationWhen ?? { op: 'compareStat' as const, stat: 'energy' as const, cmp: 'eq' as const, value: 0 },
        lastActiveRule: obj.lastActiveRule ?? { minSurvivors: 1, winOnZeroActive: 'draw' as const },
      }
    }
    return { ...obj, mode }
  })
  const nextRuleset: CourseRulesetSpec = {
    ...base,
    primaryMode: mode,
    teams,
    objectives,
    endConditions: {
      ...base.endConditions,
      completionCondition: defaultCompletion,
    },
  }
  return { ...draft, ruleset: nextRuleset, teams }
}

export function updateDraftEndConditions(
  draft: EditorDraft,
  patch: Partial<{
    readonly tickLimit: number | null
    readonly allowManualStop: boolean
    readonly completionCondition: CatalogCompletionCondition
    readonly tiePolicy: CatalogTiePolicy
    readonly scoreTieBreaker: 'tie' | 'earlierLastScoreTick' | 'higherProgress'
    readonly progressTieBreaker: 'tie' | 'earlierTick'
  }>,
): EditorDraft {
  const base = ensureDraftRuleset(draft)
  const tickLimit = patch.tickLimit !== undefined ? patch.tickLimit : base.endConditions.tickLimit
  const nextRuleset: CourseRulesetSpec = {
    ...base,
    endConditions: {
      ...base.endConditions,
      ...patch,
      tickLimit,
    },
  }
  const nextExtensions = draft.extensions
    ? {
        ...draft.extensions,
        longDuration: {
          ...draft.extensions.longDuration,
          tickLimit,
          unlimited: tickLimit === null,
          allowManualStop: nextRuleset.endConditions.allowManualStop,
        },
      }
    : undefined
  return {
    ...draft,
    tickLimit,
    ruleset: nextRuleset,
    ...(nextExtensions !== undefined ? { extensions: nextExtensions } : {}),
  }
}

export function updateDraftRecoveryPolicy(
  draft: EditorDraft,
  patch: Partial<CourseRecoverySpec>,
): EditorDraft {
  const base = ensureDraftRuleset(draft)
  const fallbackRest = draft.objects.find(o => o.kind === 'rest')?.id ?? null
  const nextPolicy: CourseRecoverySpec = {
    ...base.recoveryPolicy,
    ...patch,
    ...(patch.enabled === true && base.recoveryPolicy.recoverWhen === null && patch.recoverWhen === undefined && fallbackRest !== null
      ? { recoverWhen: { op: 'atObject' as const, objectId: fallbackRest } }
      : {}),
  }
  return {
    ...draft,
    ruleset: {
      ...base,
      recoveryPolicy: nextPolicy,
    },
  }
}

export function upsertDraftTimedObject(draft: EditorDraft, item: TimedObjectSpec): EditorDraft {
  const ext = ensureDraftExtensions(draft)
  const exists = ext.timedObjects.some(entry => entry.objectId === item.objectId)
  const timedObjects = exists
    ? ext.timedObjects.map(entry => (entry.objectId === item.objectId ? item : entry))
    : [...ext.timedObjects, item]
  return { ...draft, extensions: { ...ext, timedObjects } }
}

export function removeDraftTimedObject(draft: EditorDraft, objectId: string): EditorDraft {
  const ext = ensureDraftExtensions(draft)
  const timedObjects = ext.timedObjects.filter(entry => entry.objectId !== objectId)
  if (timedObjects.length === ext.timedObjects.length) return draft
  return { ...draft, extensions: { ...ext, timedObjects } }
}

export function upsertDraftZoneRule(draft: EditorDraft, rule: ZoneRuleSpec): EditorDraft {
  const ext = ensureDraftExtensions(draft)
  const exists = ext.zoneRules.some(entry => entry.id === rule.id)
  const zoneRules = exists
    ? ext.zoneRules.map(entry => (entry.id === rule.id ? rule : entry))
    : [...ext.zoneRules, rule]
  return { ...draft, extensions: { ...ext, zoneRules } }
}

export function removeDraftZoneRule(draft: EditorDraft, ruleId: string): EditorDraft {
  const ext = ensureDraftExtensions(draft)
  const zoneRules = ext.zoneRules.filter(entry => entry.id !== ruleId)
  if (zoneRules.length === ext.zoneRules.length) return draft
  return { ...draft, extensions: { ...ext, zoneRules } }
}

export function upsertDraftTeamStrategy(draft: EditorDraft, strategy: TeamStrategySpec): EditorDraft {
  const ext = ensureDraftExtensions(draft)
  const exists = ext.teamStrategies.some(entry => entry.id === strategy.id)
  const teamStrategies = exists
    ? ext.teamStrategies.map(entry => (entry.id === strategy.id ? strategy : entry))
    : [...ext.teamStrategies, strategy]
  return { ...draft, extensions: { ...ext, teamStrategies } }
}

export function removeDraftTeamStrategy(draft: EditorDraft, strategyId: string): EditorDraft {
  const ext = ensureDraftExtensions(draft)
  const teamStrategies = ext.teamStrategies.filter(entry => entry.id !== strategyId)
  if (teamStrategies.length === ext.teamStrategies.length) return draft
  return { ...draft, extensions: { ...ext, teamStrategies } }
}

export function upsertDraftEmergenceRule(draft: EditorDraft, rule: CustomEmergenceRuleSpec): EditorDraft {
  const ext = ensureDraftExtensions(draft)
  const exists = ext.customEmergenceRules.some(entry => entry.id === rule.id)
  const customEmergenceRules = exists
    ? ext.customEmergenceRules.map(entry => (entry.id === rule.id ? rule : entry))
    : [...ext.customEmergenceRules, rule]
  return { ...draft, extensions: { ...ext, customEmergenceRules } }
}

export function removeDraftEmergenceRule(draft: EditorDraft, ruleId: string): EditorDraft {
  const ext = ensureDraftExtensions(draft)
  const customEmergenceRules = ext.customEmergenceRules.filter(entry => entry.id !== ruleId)
  if (customEmergenceRules.length === ext.customEmergenceRules.length) return draft
  return { ...draft, extensions: { ...ext, customEmergenceRules } }
}

export function updateDraftLongDuration(draft: EditorDraft, patch: Partial<LongDurationSpec>): EditorDraft {
  const ext = ensureDraftExtensions(draft)
  const nextLd: LongDurationSpec = { ...ext.longDuration, ...patch }
  const nextTickLimit = nextLd.unlimited ? null : nextLd.tickLimit
  const nextRuleset = draft.ruleset
    ? {
        ...draft.ruleset,
        endConditions: {
          ...draft.ruleset.endConditions,
          tickLimit: nextTickLimit,
          allowManualStop: nextLd.allowManualStop,
        },
      }
    : undefined
  return {
    ...draft,
    tickLimit: nextTickLimit,
    extensions: { ...ext, longDuration: { ...nextLd, tickLimit: nextTickLimit } },
    ...(nextRuleset !== undefined ? { ruleset: nextRuleset } : {}),
  }
}

export function draftParticipantLimit(draft: EditorDraft): number {
  return Math.min(10, Math.max(2, draft.characters.length))
}

export function starterCharacterPool(): readonly CharacterTemplate[] {
  return [...DEFAULT_CHARACTERS, ...RESERVE_CHARACTERS]
}

export { interactiveAction }
