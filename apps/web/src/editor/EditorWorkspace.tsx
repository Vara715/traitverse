import { Suspense, lazy, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type {
  DragEvent as ReactDragEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
  RefObject,
} from 'react'
import type { Configuration, WorldObject } from '@traitverse/content/catalog/types'
import type { Point } from '@traitverse/content/validation/index'
import type { ValidationOptions } from '@traitverse/content/validation/index'
import {
  EDITOR_PALETTE_ITEMS,
  clampObjectPosition,
  clampStartPosition,
  getEditorPaletteItem,
  getLinkedGateId,
  normalizeGridSize,
} from './draft'
import { createEditorStore } from './store'
import { EditorRulesPanel } from './EditorRulesPanel'
import type {
  EditorDraft,
  EditorDraftSettingsPatch,
  EditorDraftValidation,
  EditorDragPreview,
  EditorObjectKind,
  EditorObjectPatch,
  EditorPaletteItem,
  EditorSelection,
  EditorStart,
  EditorStartPatch,
  EditorStore,
  EditorStoreState,
} from './types'

const LazyArenaWorkspace = lazy(async () => {
  const module = await import('../arena/ArenaWorkspace')
  return { default: module.ArenaWorkspace }
})

export const EDITOR_PALETTE_MIME = 'application/x-traitverse-editor-palette'

const OBJECT_KINDS: readonly EditorObjectKind[] = [
  'wall',
  'gate',
  'switch',
  'resource',
  'goal',
  'checkpoint',
  'rest',
  'puzzle',
]

const OBJECT_KIND_STYLES: Record<EditorObjectKind, string> = {
  wall: 'bg-stone-700 border-stone-900 text-stone-50',
  gate: 'bg-amber-400 border-amber-800 text-amber-950',
  switch: 'bg-violet-500 border-violet-900 text-white',
  resource: 'bg-teal-500 border-teal-900 text-white rounded-full',
  goal: 'bg-emerald-300 border-emerald-800 text-emerald-950',
  checkpoint: 'bg-teal-100 border-teal-700 text-teal-900 border-dashed',
  rest: 'bg-sky-200 border-sky-700 text-sky-950',
  puzzle: 'bg-indigo-200 border-indigo-700 text-indigo-950',
}

function parseNumberInput(raw: string): number {
  if (raw.trim() === '') return 0
  const parsed = Number(raw)
  return Number.isFinite(parsed) ? parsed : 0
}

function percent(value: number, total: number): string {
  if (!Number.isFinite(value) || !Number.isFinite(total) || total <= 0) return '0%'
  return `${(Math.max(0, value) / total) * 100}%`
}

export interface EditorPaletteProps {
  readonly onAddItem?: ((item: EditorPaletteItem) => void) | undefined
}

export function EditorPalette({ onAddItem }: EditorPaletteProps) {
  return (
    <aside aria-label="Object palette" className="min-w-0 rounded-lg border border-stone-300 bg-white p-3 shadow-sm">
      <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-stone-600">Palette</h2>
      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-2">
        {EDITOR_PALETTE_ITEMS.map((item) => (
          <button
            key={item.id}
            type="button"
            draggable
            data-palette-id={item.id}
            aria-label={`Add ${item.label}`}
            title={item.description}
            className="flex min-h-11 items-center gap-2 rounded-md border border-stone-300 bg-stone-50 px-2 py-1.5 text-left text-xs font-medium hover:border-teal-700 hover:bg-teal-50"
            onClick={() => onAddItem?.(item)}
            onDragStart={(event) => {
              event.dataTransfer.setData(EDITOR_PALETTE_MIME, item.id)
              event.dataTransfer.setData('text/plain', item.id)
              event.dataTransfer.effectAllowed = 'copy'
            }}
          >
            <span
              aria-hidden="true"
              className="h-3 w-3 shrink-0 rounded-sm border border-stone-500"
              style={{ backgroundColor: item.color }}
            />
            <span className="truncate">{item.label}</span>
          </button>
        ))}
      </div>
      <p className="mt-3 text-xs text-stone-500">Click to add at center, or drag onto the course.</p>
    </aside>
  )
}

export interface EditorCanvasProps {
  readonly draft: EditorDraft
  readonly selected?: EditorSelection | null | undefined
  readonly gridSize?: number | undefined
  readonly preview?: EditorDragPreview | null | undefined
  readonly canvasRef?: RefObject<HTMLDivElement | null> | undefined
  readonly onSelect?: ((selection: EditorSelection | null) => void) | undefined
  readonly onObjectPointerDown?: ((event: ReactPointerEvent<HTMLDivElement>, object: WorldObject) => void) | undefined
  readonly onObjectPointerMove?: ((event: ReactPointerEvent<HTMLDivElement>) => void) | undefined
  readonly onObjectPointerUp?: ((event: ReactPointerEvent<HTMLDivElement>) => void) | undefined
  readonly onObjectPointerCancel?: ((event: ReactPointerEvent<HTMLDivElement>) => void) | undefined
  readonly onStartPointerDown?: ((event: ReactPointerEvent<HTMLDivElement>, start: EditorStart) => void) | undefined
  readonly onStartPointerMove?: ((event: ReactPointerEvent<HTMLDivElement>) => void) | undefined
  readonly onStartPointerUp?: ((event: ReactPointerEvent<HTMLDivElement>) => void) | undefined
  readonly onStartPointerCancel?: ((event: ReactPointerEvent<HTMLDivElement>) => void) | undefined
  readonly onDragOver?: ((event: ReactDragEvent<HTMLDivElement>) => void) | undefined
  readonly onDrop?: ((event: ReactDragEvent<HTMLDivElement>) => void) | undefined
}

export function EditorCanvas({
  draft,
  selected = null,
  gridSize = 1,
  preview = null,
  canvasRef,
  onSelect,
  onObjectPointerDown,
  onObjectPointerMove,
  onObjectPointerUp,
  onObjectPointerCancel,
  onStartPointerDown,
  onStartPointerMove,
  onStartPointerUp,
  onStartPointerCancel,
  onDragOver,
  onDrop,
}: EditorCanvasProps) {
  const displayWidth = Number.isFinite(draft.width) && draft.width > 0 ? draft.width : 40
  const displayHeight = Number.isFinite(draft.height) && draft.height > 0 ? draft.height : 40
  const step = normalizeGridSize(gridSize)
  const gridX = Math.min(50, Math.max(1, (step / displayWidth) * 100))
  const gridY = Math.min(50, Math.max(1, (step / displayHeight) * 100))
  return (
    <div
      ref={canvasRef}
      role="application"
      tabIndex={0}
      aria-label="Course canvas. Tab to focus objects and start markers, press Enter or Space to select."
      data-testid="editor-canvas"
      className="relative w-full overflow-hidden rounded-lg border-2 border-stone-400 bg-stone-50 shadow-inner select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
      style={{
        aspectRatio: `${displayWidth} / ${displayHeight}`,
        backgroundImage: 'linear-gradient(to right, rgba(68,64,60,0.16) 1px, transparent 1px), linear-gradient(to bottom, rgba(68,64,60,0.16) 1px, transparent 1px)',
        backgroundSize: `${gridX}% ${gridY}%`,
        touchAction: 'none',
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onSelect?.(null)
      }}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      {draft.objects.length === 0 ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-4 text-center text-xs text-stone-400">
          Drag a goal and objects from the palette to start building.
        </div>
      ) : null}
      {draft.objects.map((object) => {
        const position = preview?.kind === 'object' && preview.id === object.id
          ? preview.position
          : object.position
        const isSelected = selected?.kind === 'object' && selected.id === object.id
        const style = OBJECT_KIND_STYLES[object.kind] ?? 'bg-stone-200 border-stone-600 text-stone-900'
        return (
          <div
            key={object.id}
            data-object-id={object.id}
            data-object-kind={object.kind}
            role="button"
            tabIndex={0}
            aria-label={`${object.kind} ${object.id}`}
            title={`${object.kind}: ${object.id}`}
            className={`absolute z-10 flex touch-none cursor-move items-center justify-center overflow-hidden border text-[10px] font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 ${style} ${isSelected ? 'z-20 ring-2 ring-teal-600 ring-offset-1' : ''}`}
            style={{
              left: percent(position.x, draft.width),
              top: percent(position.y, draft.height),
              width: percent(object.width, draft.width),
              height: percent(object.height, draft.height),
            }}
            onClick={(event) => event.stopPropagation()}
            onFocus={() => onSelect?.({ kind: 'object', id: object.id })}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              event.stopPropagation()
              onSelect?.({ kind: 'object', id: object.id })
            }}
            onPointerDown={(event) => onObjectPointerDown?.(event, object)}
            onPointerMove={onObjectPointerMove}
            onPointerUp={onObjectPointerUp}
            onPointerCancel={onObjectPointerCancel}
          >
            <span className="truncate px-0.5">{object.id}</span>
          </div>
        )
      })}
      {draft.starts.map((start, index) => {
        const position = preview?.kind === 'start' && preview.id === start.templateId
          ? preview.position
          : start.position
        const isSelected = selected?.kind === 'start' && selected.templateId === start.templateId
        return (
          <div
            key={`${start.templateId}-${index}`}
            data-start-template-id={start.templateId}
            data-start-index={index}
            role="button"
            tabIndex={0}
            aria-label={`Start ${index + 1}: ${start.templateId}`}
            title={`Start ${index + 1}: ${start.templateId}`}
            className={`absolute z-30 flex -translate-x-1/2 -translate-y-1/2 touch-none cursor-move items-center gap-1 rounded-full border-2 border-white bg-teal-700 px-1.5 py-0.5 text-[10px] font-bold text-white shadow focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-500 ${isSelected ? 'ring-2 ring-amber-400' : ''}`}
            style={{
              left: percent(position.x, draft.width),
              top: percent(position.y, draft.height),
            }}
            onClick={(event) => event.stopPropagation()}
            onFocus={() => onSelect?.({ kind: 'start', templateId: start.templateId })}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              event.stopPropagation()
              onSelect?.({ kind: 'start', templateId: start.templateId })
            }}
            onPointerDown={(event) => onStartPointerDown?.(event, start)}
            onPointerMove={onStartPointerMove}
            onPointerUp={onStartPointerUp}
            onPointerCancel={onStartPointerCancel}
          >
            <span aria-hidden="true">{index + 1}</span>
            <span>{start.templateId}</span>
          </div>
        )
      })}
    </div>
  )
}

export interface EditorPropertiesPanelProps {
  readonly draft: EditorDraft
  readonly selected: EditorSelection | null
  readonly onUpdateObject?: ((id: string, patch: EditorObjectPatch) => void) | undefined
  readonly onUpdateStart?: ((templateId: string, patch: EditorStartPatch) => void) | undefined
  readonly onUpdateSettings?: ((patch: EditorDraftSettingsPatch) => void) | undefined
  readonly onRemoveObject?: ((id: string) => void) | undefined
  readonly onRemoveParticipant?: ((templateId: string) => void) | undefined
  readonly onLinkSwitch?: ((switchId: string, gateId: string | null) => void) | undefined
  readonly onSetFinishGoal?: ((goalId: string) => void) | undefined
}

export function EditorPropertiesPanel({
  draft,
  selected,
  onUpdateObject,
  onUpdateStart,
  onUpdateSettings,
  onRemoveObject,
  onRemoveParticipant,
  onLinkSwitch,
  onSetFinishGoal,
}: EditorPropertiesPanelProps) {
  const selectedObject = selected?.kind === 'object'
    ? draft.objects.find(object => object.id === selected.id)
    : undefined
  const selectedStart = selected?.kind === 'start'
    ? draft.starts.find(start => start.templateId === selected.templateId)
    : undefined
  const gates = draft.objects.filter(object => object.kind === 'gate')
  const linkedGateId = selectedObject?.kind === 'switch' ? getLinkedGateId(draft, selectedObject.id) : null
  return (
    <section aria-label="Properties" className="space-y-4 rounded-lg border border-stone-300 bg-white p-3 shadow-sm">
      <div>
        <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-stone-600">Properties</h2>
        {selectedObject ? (
          <div className="space-y-2">
            <h3 className="text-sm font-semibold">Object: {selectedObject.id}</h3>
            <label className="block text-xs font-medium text-stone-600">
              ID
              <input
                aria-label="Object ID"
                className="mt-1 w-full rounded border border-stone-300 px-2 py-1 text-sm text-stone-900"
                value={selectedObject.id}
                onChange={(event) => onUpdateObject?.(selectedObject.id, { id: event.target.value })}
              />
            </label>
            <label className="block text-xs font-medium text-stone-600">
              Kind
              <select
                aria-label="Object kind"
                className="mt-1 w-full rounded border border-stone-300 bg-white px-2 py-1 text-sm text-stone-900"
                value={selectedObject.kind}
                onChange={(event) => onUpdateObject?.(selectedObject.id, { kind: event.target.value as EditorObjectKind })}
              >
                {OBJECT_KINDS.map(kind => <option key={kind} value={kind}>{kind}</option>)}
              </select>
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="block text-xs font-medium text-stone-600">
                X
                <input
                  aria-label="Object X"
                  type="number"
                  className="mt-1 w-full rounded border border-stone-300 px-2 py-1 text-sm text-stone-900"
                  value={selectedObject.position.x}
                  onChange={(event) => onUpdateObject?.(selectedObject.id, {
                    position: { x: parseNumberInput(event.target.value), y: selectedObject.position.y },
                  })}
                />
              </label>
              <label className="block text-xs font-medium text-stone-600">
                Y
                <input
                  aria-label="Object Y"
                  type="number"
                  className="mt-1 w-full rounded border border-stone-300 px-2 py-1 text-sm text-stone-900"
                  value={selectedObject.position.y}
                  onChange={(event) => onUpdateObject?.(selectedObject.id, {
                    position: { x: selectedObject.position.x, y: parseNumberInput(event.target.value) },
                  })}
                />
              </label>
              <label className="block text-xs font-medium text-stone-600">
                Width
                <input
                  aria-label="Object width"
                  type="number"
                  className="mt-1 w-full rounded border border-stone-300 px-2 py-1 text-sm text-stone-900"
                  value={selectedObject.width}
                  onChange={(event) => onUpdateObject?.(selectedObject.id, { width: parseNumberInput(event.target.value) })}
                />
              </label>
              <label className="block text-xs font-medium text-stone-600">
                Height
                <input
                  aria-label="Object height"
                  type="number"
                  className="mt-1 w-full rounded border border-stone-300 px-2 py-1 text-sm text-stone-900"
                  value={selectedObject.height}
                  onChange={(event) => onUpdateObject?.(selectedObject.id, { height: parseNumberInput(event.target.value) })}
                />
              </label>
            </div>
            <label className="flex items-center gap-2 text-xs font-medium text-stone-600">
              <input
                aria-label="Object active"
                type="checkbox"
                checked={selectedObject.active}
                onChange={(event) => onUpdateObject?.(selectedObject.id, { active: event.target.checked })}
              />
              Active
            </label>
            <p className="text-xs text-stone-500">Actions: {selectedObject.actionIds.length > 0 ? selectedObject.actionIds.join(', ') : 'none'}</p>
            {selectedObject.kind === 'switch' ? (
              <label className="block text-xs font-medium text-stone-600">
                Linked gate
                <select
                  aria-label="Linked gate"
                  className="mt-1 w-full rounded border border-stone-300 bg-white px-2 py-1 text-sm text-stone-900"
                  value={linkedGateId ?? ''}
                  onChange={(event) => onLinkSwitch?.(selectedObject.id, event.target.value === '' ? null : event.target.value)}
                >
                  <option value="">No linked gate</option>
                  {gates.map(gate => <option key={gate.id} value={gate.id}>{gate.id}</option>)}
                </select>
              </label>
            ) : null}
            {selectedObject.kind === 'goal' ? (
              <button
                type="button"
                className="w-full rounded border border-emerald-700 bg-emerald-50 px-2 py-1 text-xs font-semibold text-emerald-900"
                onClick={() => onSetFinishGoal?.(selectedObject.id)}
              >
                Use as finish goal
              </button>
            ) : null}
            <button
              type="button"
              className="w-full rounded border border-red-300 bg-red-50 px-2 py-1 text-xs font-semibold text-red-800"
              onClick={() => onRemoveObject?.(selectedObject.id)}
            >
              Delete object
            </button>
          </div>
        ) : selectedStart ? (
          <div className="space-y-2">
            <h3 className="text-sm font-semibold">Start: {selectedStart.templateId}</h3>
            <div className="grid grid-cols-2 gap-2">
              <label className="block text-xs font-medium text-stone-600">
                X
                <input
                  aria-label="Start X"
                  type="number"
                  className="mt-1 w-full rounded border border-stone-300 px-2 py-1 text-sm text-stone-900"
                  value={selectedStart.position.x}
                  onChange={(event) => onUpdateStart?.(selectedStart.templateId, {
                    position: { x: parseNumberInput(event.target.value), y: selectedStart.position.y },
                  })}
                />
              </label>
              <label className="block text-xs font-medium text-stone-600">
                Y
                <input
                  aria-label="Start Y"
                  type="number"
                  className="mt-1 w-full rounded border border-stone-300 px-2 py-1 text-sm text-stone-900"
                  value={selectedStart.position.y}
                  onChange={(event) => onUpdateStart?.(selectedStart.templateId, {
                    position: { x: selectedStart.position.x, y: parseNumberInput(event.target.value) },
                  })}
                />
              </label>
            </div>
            <button
              type="button"
              className="w-full rounded border border-red-300 bg-red-50 px-2 py-1 text-xs font-semibold text-red-800"
              onClick={() => onRemoveParticipant?.(selectedStart.templateId)}
            >
              Remove start
            </button>
          </div>
        ) : (
          <p className="text-xs text-stone-500">Select an object or start marker to edit it.</p>
        )}
      </div>
      <fieldset className="space-y-2 border-t border-stone-200 pt-3">
        <legend className="text-sm font-bold uppercase tracking-wide text-stone-600">Course settings</legend>
        <label className="block text-xs font-medium text-stone-600">
          Course ID
          <input
            aria-label="Course ID"
            className="mt-1 w-full rounded border border-stone-300 px-2 py-1 text-sm text-stone-900"
            value={draft.id}
            onChange={(event) => onUpdateSettings?.({ id: event.target.value })}
          />
        </label>
        <label className="block text-xs font-medium text-stone-600">
          Name
          <input
            aria-label="Course name"
            className="mt-1 w-full rounded border border-stone-300 px-2 py-1 text-sm text-stone-900"
            value={draft.name}
            onChange={(event) => onUpdateSettings?.({ name: event.target.value })}
          />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="block text-xs font-medium text-stone-600">
            Width
            <input
              aria-label="Course width"
              type="number"
              className="mt-1 w-full rounded border border-stone-300 px-2 py-1 text-sm text-stone-900"
              value={draft.width}
              onChange={(event) => onUpdateSettings?.({ width: parseNumberInput(event.target.value) })}
            />
          </label>
          <label className="block text-xs font-medium text-stone-600">
            Height
            <input
              aria-label="Course height"
              type="number"
              className="mt-1 w-full rounded border border-stone-300 px-2 py-1 text-sm text-stone-900"
              value={draft.height}
              onChange={(event) => onUpdateSettings?.({ height: parseNumberInput(event.target.value) })}
            />
          </label>
          <label className="block text-xs font-medium text-stone-600">
            Seed
            <input
              aria-label="Course seed"
              type="number"
              className="mt-1 w-full rounded border border-stone-300 px-2 py-1 text-sm text-stone-900"
              value={draft.seed}
              onChange={(event) => onUpdateSettings?.({ seed: parseNumberInput(event.target.value) })}
            />
          </label>
          <label className="block text-xs font-medium text-stone-600">
            Tick limit
            <input
              aria-label="Tick limit"
              type="number"
              placeholder="Unlimited"
              className="mt-1 w-full rounded border border-stone-300 px-2 py-1 text-sm text-stone-900"
              value={draft.tickLimit ?? ''}
              onChange={(event) => onUpdateSettings?.({
                tickLimit: event.target.value.trim() === '' ? null : parseNumberInput(event.target.value),
              })}
            />
          </label>
        </div>
        <p className="text-xs text-stone-500">
          {draft.characters.length} participant(s), {draft.starts.length} start(s), {draft.objects.length} object(s)
        </p>
      </fieldset>
    </section>
  )
}

export interface EditorValidationPanelProps {
  readonly validation: EditorDraftValidation
  readonly attempted?: boolean | undefined
}

export function EditorValidationPanel({ validation, attempted = false }: EditorValidationPanelProps) {
  const errors = validation.errors
  const warnings = validation.warnings
  return (
    <section
      id="editor-validation-panel"
      tabIndex={-1}
      aria-label="Validation"
      aria-live="polite"
      data-testid="editor-validation-panel"
      data-validation-status={validation.ok ? 'ok' : 'error'}
      className={`rounded-lg border p-3 shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 ${validation.ok ? 'border-emerald-300 bg-emerald-50' : 'border-red-300 bg-red-50'}`}
    >
      <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-stone-700">Validation</h2>
      {validation.ok ? (
        <p className="text-xs font-semibold text-emerald-900">Ready to test play.</p>
      ) : (
        <p className="text-xs font-semibold text-red-900">
          {attempted ? "Can't test play yet" : 'Draft has blockers'} ({errors.length})
        </p>
      )}
      {errors.length > 0 ? (
        <ul className="mt-2 space-y-2">
          {errors.map((issue, index) => (
            <li key={`${issue.code}-${issue.path.join('.')}-${index}`} className="text-xs text-red-900">
              <span className="mr-1 rounded bg-red-200 px-1 py-0.5 font-mono text-[10px]">{issue.code}</span>
              <span>{issue.message}</span>
              {issue.path.length > 0 ? <span className="block text-[10px] text-red-700">at {issue.path.join('.')}</span> : null}
              {issue.hint ? <span className="block text-[10px] text-red-700">{issue.hint}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {warnings.length > 0 ? (
        <ul className="mt-2 space-y-1">
          {warnings.map((issue, index) => (
            <li key={`${issue.code}-${issue.path.join('.')}-${index}`} className="text-xs text-amber-900">
              <span className="mr-1 rounded bg-amber-200 px-1 py-0.5 font-mono text-[10px]">{issue.code}</span>
              <span>{issue.message}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}

export interface EditorWorkspaceProps {
  readonly initialDraft?: EditorDraft | undefined
  readonly store?: EditorStore | undefined
  readonly validationOptions?: ValidationOptions | undefined
  readonly gridSize?: number | undefined
  readonly onDraftChange?: ((draft: EditorDraft) => void) | undefined
  readonly onTestPlay?: ((config: Configuration) => void) | undefined
  readonly testPlayRenderer?: ((config: Configuration, exit: () => void) => ReactNode) | undefined
}

interface ActiveDrag {
  readonly kind: 'object' | 'start'
  readonly id: string
  readonly pointerId: number
  readonly offsetX: number
  readonly offsetY: number
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (target === null || typeof target !== 'object') return false
  const element = target as { tagName?: unknown; isContentEditable?: unknown }
  const tag = typeof element.tagName === 'string' ? element.tagName.toLowerCase() : ''
  return tag === 'input' || tag === 'textarea' || tag === 'select' || element.isContentEditable === true
}

function isNonCanvasControlTarget(target: EventTarget | null): boolean {
  if (typeof Element === 'undefined' || !(target instanceof Element)) return false
  if (target.closest('[data-testid="editor-canvas"]')) return false
  return target.closest(
    'button, a, summary, aside, header, [data-testid="editor-validation-panel"], [data-testid="editor-rules-panel"], [role="button"], [role="tab"], [role="checkbox"], [role="combobox"], [role="slider"]',
  ) !== null
}

export function EditorWorkspace({
  initialDraft,
  store,
  validationOptions,
  gridSize,
  onDraftChange,
  onTestPlay,
  testPlayRenderer,
}: EditorWorkspaceProps) {
  const [ownedStore] = useState<EditorStore>(() => createEditorStore({
    ...(initialDraft !== undefined ? { initialDraft } : {}),
    ...(gridSize !== undefined ? { gridSize } : {}),
    ...(validationOptions !== undefined ? { validationOptions } : {}),
  }))
  const activeStore = store ?? ownedStore
  const state: EditorStoreState = useSyncExternalStore(activeStore.subscribe, activeStore.getState, activeStore.getState)
  const validation = activeStore.getValidation(validationOptions)
  const mapRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<ActiveDrag | null>(null)
  const [preview, setPreview] = useState<EditorDragPreview | null>(null)
  const onDraftChangeRef = useRef(onDraftChange)
  const lastDraftRef = useRef(state.present)

  useEffect(() => {
    onDraftChangeRef.current = onDraftChange
  }, [onDraftChange])

  useEffect(() => {
    if (lastDraftRef.current !== state.present) {
      lastDraftRef.current = state.present
      onDraftChangeRef.current?.(state.present)
    }
  }, [state.present])

  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const listener = (event: KeyboardEvent) => {
      if (isEditableTarget(event.target)) return
      const current = activeStore.getState()
      if (current.testPlay.active) return
      const key = event.key.toLowerCase()
      const modifier = event.ctrlKey || event.metaKey
      const controlTarget = isNonCanvasControlTarget(event.target)
      if (modifier && key === 'z') {
        event.preventDefault()
        activeStore.dispatch({ type: event.shiftKey ? 'redo' : 'undo' })
        return
      }
      if (modifier && key === 'y') {
        event.preventDefault()
        activeStore.dispatch({ type: 'redo' })
        return
      }
      if (controlTarget) return
      const selection = current.selected
      if (selection === null) return
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault()
        if (selection.kind === 'object') activeStore.dispatch({ type: 'remove-object', id: selection.id })
        else activeStore.dispatch({ type: 'remove-participant', templateId: selection.templateId })
        window.requestAnimationFrame(() => {
          mapRef.current?.focus()
        })
        return
      }
      const directions: Record<string, readonly [number, number]> = {
        ArrowLeft: [-1, 0],
        ArrowRight: [1, 0],
        ArrowUp: [0, -1],
        ArrowDown: [0, 1],
      }
      const direction = directions[event.key]
      if (!direction) return
      event.preventDefault()
      const step = current.gridSize * (event.shiftKey ? 5 : 1)
      const dx = direction[0] * step
      const dy = direction[1] * step
      if (selection.kind === 'object') {
        const object = current.present.objects.find(entry => entry.id === selection.id)
        if (!object) return
        activeStore.dispatch({
          type: 'move-object',
          id: object.id,
          position: { x: object.position.x + dx, y: object.position.y + dy },
        })
      } else {
        const start = current.present.starts.find(entry => entry.templateId === selection.templateId)
        if (!start) return
        activeStore.dispatch({
          type: 'move-start',
          templateId: start.templateId,
          position: { x: start.position.x + dx, y: start.position.y + dy },
        })
      }
    }
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [activeStore])

  const clientToWorld = (clientX: number, clientY: number): Point => {
    const element = mapRef.current
    if (!element) return { x: 0, y: 0 }
    const rect = element.getBoundingClientRect()
    const draft = activeStore.getState().present
    if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 }
    return {
      x: ((clientX - rect.left) / rect.width) * draft.width,
      y: ((clientY - rect.top) / rect.height) * draft.height,
    }
  }

  const handleObjectPointerDown = (event: ReactPointerEvent<HTMLDivElement>, object: WorldObject) => {
    if (event.button !== 0) return
    event.stopPropagation()
    activeStore.dispatch({ type: 'select', selection: { kind: 'object', id: object.id } })
    const world = clientToWorld(event.clientX, event.clientY)
    dragRef.current = {
      kind: 'object',
      id: object.id,
      pointerId: event.pointerId,
      offsetX: world.x - object.position.x,
      offsetY: world.y - object.position.y,
    }
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      void 0
    }
    setPreview({ kind: 'object', id: object.id, position: { x: object.position.x, y: object.position.y } })
  }

  const handleStartPointerDown = (event: ReactPointerEvent<HTMLDivElement>, start: EditorStart) => {
    if (event.button !== 0) return
    event.stopPropagation()
    activeStore.dispatch({ type: 'select', selection: { kind: 'start', templateId: start.templateId } })
    const world = clientToWorld(event.clientX, event.clientY)
    dragRef.current = {
      kind: 'start',
      id: start.templateId,
      pointerId: event.pointerId,
      offsetX: world.x - start.position.x,
      offsetY: world.y - start.position.y,
    }
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      void 0
    }
    setPreview({ kind: 'start', id: start.templateId, position: { x: start.position.x, y: start.position.y } })
  }

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const world = clientToWorld(event.clientX, event.clientY)
    const raw = { x: world.x - drag.offsetX, y: world.y - drag.offsetY }
    const current = activeStore.getState()
    if (drag.kind === 'object') {
      const object = current.present.objects.find(entry => entry.id === drag.id)
      if (!object) return
      const nextPosition = clampObjectPosition(
        raw,
        object.width,
        object.height,
        current.present.width,
        current.present.height,
        current.gridSize,
      )
      setPreview((prev) => (
        prev !== null &&
        prev.kind === 'object' &&
        prev.id === drag.id &&
        prev.position.x === nextPosition.x &&
        prev.position.y === nextPosition.y
          ? prev
          : { kind: 'object', id: drag.id, position: nextPosition }
      ))
      return
    }
    const start = current.present.starts.find(entry => entry.templateId === drag.id)
    if (!start) return
    const nextPosition = clampStartPosition(
      raw,
      current.present.width,
      current.present.height,
      current.gridSize,
    )
    setPreview((prev) => (
      prev !== null &&
      prev.kind === 'start' &&
      prev.id === drag.id &&
      prev.position.x === nextPosition.x &&
      prev.position.y === nextPosition.y
        ? prev
        : { kind: 'start', id: drag.id, position: nextPosition }
    ))
  }

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const world = clientToWorld(event.clientX, event.clientY)
    const position = { x: world.x - drag.offsetX, y: world.y - drag.offsetY }
    dragRef.current = null
    setPreview(null)
    if (drag.kind === 'object') {
      activeStore.dispatch({ type: 'move-object', id: drag.id, position })
    } else {
      activeStore.dispatch({ type: 'move-start', templateId: drag.id, position })
    }
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      void 0
    }
  }

  const handlePointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return
    dragRef.current = null
    setPreview(null)
  }

  const handleDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }

  const handleDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    event.preventDefault()
    const rawId = event.dataTransfer.getData(EDITOR_PALETTE_MIME) ||
      event.dataTransfer.getData('text/plain')
    const item = getEditorPaletteItem(rawId)
    if (!item) return
    const position = clientToWorld(event.clientX, event.clientY)
    activeStore.dispatch({ type: 'add-object', paletteId: item.id, position })
  }

  const handleAddPaletteItem = (item: EditorPaletteItem) => {
    activeStore.dispatch({ type: 'add-object', paletteId: item.id })
  }

  const handleTestPlay = () => {
    const next = activeStore.dispatch({
      type: 'start-test-play',
      ...(validationOptions !== undefined ? { options: validationOptions } : {}),
    })
    if (next.testPlay.active && next.testPlay.config !== null) {
      onTestPlay?.(next.testPlay.config)
    } else if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        document.getElementById('editor-validation-panel')?.focus()
      })
    }
  }

  if (state.testPlay.active && state.testPlay.config !== null) {
    const exitPlay = () => activeStore.dispatch({ type: 'stop-test-play' })
    if (testPlayRenderer) return <>{testPlayRenderer(state.testPlay.config, exitPlay)}</>
    return (
      <Suspense fallback={<div className="min-h-screen bg-stone-100 p-6 text-sm text-stone-600">Loading test play…</div>}>
        <LazyArenaWorkspace
          config={state.testPlay.config}
          templateSetLabel={`Editor: ${state.present.name}`}
          onExit={exitPlay}
        />
      </Suspense>
    )
  }

  return (
    <section aria-label="Course editor" data-testid="editor-workspace" className="min-h-screen bg-stone-100 text-stone-900">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-300 bg-white px-4 py-3">
        <div>
          <h1 className="text-lg font-bold">Course editor</h1>
          <p className="text-xs text-stone-500">{state.present.name} · seed {state.present.seed}</p>
        </div>
        <div role="toolbar" aria-label="Editor actions" className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="rounded border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold disabled:opacity-40"
            disabled={state.past.length === 0}
            onClick={() => activeStore.undo()}
          >
            Undo
          </button>
          <button
            type="button"
            className="rounded border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold disabled:opacity-40"
            disabled={state.future.length === 0}
            onClick={() => activeStore.redo()}
          >
            Redo
          </button>
          <label className="flex items-center gap-1 text-xs font-medium text-stone-600">
            Grid
            <input
              aria-label="Grid size"
              type="number"
              min="0.5"
              step="0.5"
              className="w-16 rounded border border-stone-300 px-1.5 py-1 text-xs"
              value={state.gridSize}
              onChange={(event) => activeStore.dispatch({
                type: 'set-grid-size',
                gridSize: parseNumberInput(event.target.value),
              })}
            />
          </label>
          <button
            type="button"
            className="rounded border border-teal-800 bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-800"
            onClick={handleTestPlay}
          >
            Test Play
          </button>
        </div>
      </header>
      <div className="grid gap-4 p-4 lg:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_minmax(0,19rem)]">
        <EditorPalette onAddItem={handleAddPaletteItem} />
        <main className="min-w-0 space-y-3">
          <EditorCanvas
            draft={state.present}
            selected={state.selected}
            gridSize={state.gridSize}
            preview={preview}
            canvasRef={mapRef}
            onSelect={(selection) => activeStore.dispatch({ type: 'select', selection })}
            onObjectPointerDown={handleObjectPointerDown}
            onObjectPointerMove={handlePointerMove}
            onObjectPointerUp={handlePointerUp}
            onObjectPointerCancel={handlePointerCancel}
            onStartPointerDown={handleStartPointerDown}
            onStartPointerMove={handlePointerMove}
            onStartPointerUp={handlePointerUp}
            onStartPointerCancel={handlePointerCancel}
            onDragOver={handleDragOver}
            onDrop={handleDrop}
          />
          <p className="text-xs text-stone-500">
            Drag objects or starts to reposition on the grid. Tab to focus them, Enter or Space selects, arrow keys nudge, Delete removes, Ctrl/Cmd+Z undoes.
          </p>
        </main>
        <aside className="min-w-0 space-y-4">
          <EditorPropertiesPanel
            draft={state.present}
            selected={state.selected}
            onUpdateObject={(id, patch) => activeStore.dispatch({ type: 'update-object', id, patch })}
            onUpdateStart={(templateId, patch) => activeStore.dispatch({ type: 'update-start', templateId, patch })}
            onUpdateSettings={(patch) => activeStore.dispatch({ type: 'update-settings', patch })}
            onRemoveObject={(id) => activeStore.dispatch({ type: 'remove-object', id })}
            onRemoveParticipant={(templateId) => activeStore.dispatch({ type: 'remove-participant', templateId })}
            onLinkSwitch={(switchId, gateId) => activeStore.dispatch({ type: 'link-switch', switchId, gateId })}
            onSetFinishGoal={(goalId) => activeStore.dispatch({ type: 'set-finish-goal', goalId })}
          />
          <EditorRulesPanel
            draft={state.present}
            onDispatch={(action) => {
              activeStore.dispatch(action)
            }}
          />
          <EditorValidationPanel validation={validation} attempted={state.testPlay.attempted} />
        </aside>
      </div>
    </section>
  )
}


export const CourseEditor = EditorWorkspace
export const EditorProperties = EditorPropertiesPanel
export const EditorValidation = EditorValidationPanel
