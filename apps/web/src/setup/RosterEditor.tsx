import { useState } from 'react'
import type { CharacterTemplate, TraitDefinition } from '@traitverse/schema/index'
import {
  MAX_ROSTER,
  MIN_ROSTER,
  ROSTER_POOL,
  slugifyCharacterId,
  type CustomCharacterDraft,
} from './setupModel'

export interface RosterEditorProps {
  readonly characters: readonly CharacterTemplate[]
  readonly pool?: readonly CharacterTemplate[]
  readonly catalog?: readonly TraitDefinition[]
  readonly selectedCharacterId: string | null
  readonly rosterCustomized?: boolean
  readonly onCountChange: (count: number) => void
  readonly onToggleCharacter: (characterId: string, checked: boolean) => void
  readonly onSelectCharacter: (characterId: string) => void
  readonly onCreateCharacter?: (draft: CustomCharacterDraft) => { readonly ok: boolean; readonly message?: string }
  readonly onUpdateCharacter?: (
    characterId: string,
    patch: { readonly name: string; readonly color: string },
  ) => { readonly ok: boolean; readonly message?: string }
  readonly onResetDefaults?: () => void
}

const COUNT_OPTIONS = Array.from(
  { length: MAX_ROSTER - MIN_ROSTER + 1 },
  (_, index) => MIN_ROSTER + index,
)

const DEFAULT_CUSTOM_COLOR = '#e11d48'
const BUILTIN_IDS = new Set(ROSTER_POOL.map((character) => character.id))

export function RosterEditor({
  characters,
  pool = ROSTER_POOL,
  catalog = [],
  selectedCharacterId,
  rosterCustomized = false,
  onCountChange,
  onToggleCharacter,
  onSelectCharacter,
  onCreateCharacter,
  onUpdateCharacter,
  onResetDefaults,
}: RosterEditorProps) {
  const selectedIds = new Set(characters.map((character) => character.id))
  const atMin = characters.length <= MIN_ROSTER
  const atMax = characters.length >= MAX_ROSTER
  const activeCharacter = characters.find((character) => character.id === selectedCharacterId)
    ?? characters[0]
    ?? null

  const [newName, setNewName] = useState('')
  const [newId, setNewId] = useState('')
  const [newColor, setNewColor] = useState(DEFAULT_CUSTOM_COLOR)
  const [newTraitId, setNewTraitId] = useState('')
  const [newIntensity, setNewIntensity] = useState(1)
  const [createError, setCreateError] = useState<string | null>(null)
  const [createStatus, setCreateStatus] = useState<string | null>(null)

  const [prevActiveKey, setPrevActiveKey] = useState(
    activeCharacter ? `${activeCharacter.id}:${activeCharacter.name}:${activeCharacter.color}` : '',
  )
  const [editName, setEditName] = useState(activeCharacter?.name ?? '')
  const [editColor, setEditColor] = useState(activeCharacter?.color ?? DEFAULT_CUSTOM_COLOR)
  const [editFeedback, setEditFeedback] = useState<{ readonly ok: boolean; readonly text: string } | null>(null)
  const activeKey = activeCharacter
    ? `${activeCharacter.id}:${activeCharacter.name}:${activeCharacter.color}`
    : ''
  if (activeKey !== prevActiveKey) {
    setPrevActiveKey(activeKey)
    setEditName(activeCharacter?.name ?? '')
    setEditColor(activeCharacter?.color ?? DEFAULT_CUSTOM_COLOR)
    setEditFeedback(null)
  }

  const resolvedTraitId = (newTraitId && catalog.some((trait) => trait.id === newTraitId))
    ? newTraitId
    : (catalog.find((trait) => trait.id === 'talent')?.id ?? catalog[0]?.id ?? '')

  const handleCreate = () => {
    if (!onCreateCharacter) return
    const result = onCreateCharacter({
      name: newName,
      id: newId || slugifyCharacterId(newName),
      color: newColor,
      traitId: resolvedTraitId,
      intensity: newIntensity,
    })
    if (!result.ok) {
      setCreateError(result.message ?? 'Could not create character.')
      setCreateStatus(null)
      return
    }
    setCreateError(null)
    setCreateStatus(result.message ?? `Added "${newName.trim()}".`)
    setNewName('')
    setNewId('')
  }

  const handleRename = () => {
    if (!onUpdateCharacter || !activeCharacter) return
    const result = onUpdateCharacter(activeCharacter.id, { name: editName, color: editColor })
    setEditFeedback({
      ok: result.ok,
      text: result.message ?? (result.ok ? `Updated "${editName.trim()}".` : 'Could not update character.'),
    })
  }

  return (
    <section aria-labelledby="roster-editor-heading" className="rounded-xl border border-stone-200 bg-white p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4 id="roster-editor-heading" className="text-sm font-semibold text-stone-900">
            Character roster
          </h4>
          <p className="mt-0.5 text-[11px] text-stone-500">
            Select 2 to 10 characters, create your own, or rename the selected one. Order determines spawn lanes (L1–L10).
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          {rosterCustomized && onResetDefaults && (
            <button
              type="button"
              onClick={onResetDefaults}
              className="rounded-lg border border-stone-300 bg-stone-50 px-2.5 py-1.5 text-[11px] font-semibold text-stone-700 hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-teal-700"
            >
              Reset defaults
            </button>
          )}
          <label className="flex flex-col gap-1 text-[11px] font-medium text-stone-600">
            Roster size
            <select
              value={characters.length}
              onChange={(event) => onCountChange(Number(event.target.value))}
              className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs text-stone-900 focus-visible:outline-2 focus-visible:outline-teal-700"
            >
              {COUNT_OPTIONS.map((count) => (
                <option key={count} value={count}>{count} agents</option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {rosterCustomized && (
        <p className="mt-1.5 text-[10px] font-medium text-teal-900">
          Custom roster &amp; traits preserved across runs and scenario switches.
        </p>
      )}

      <div
        role="group"
        aria-label="Available roster pool"
        className="mt-2.5 grid max-h-56 gap-1.5 overflow-y-auto rounded-lg border border-stone-200 bg-stone-50 p-2 sm:grid-cols-2"
      >
        {pool.map((candidate) => {
          const checked = selectedIds.has(candidate.id)
          const disabled = checked ? atMin : atMax
          const isCustom = !BUILTIN_IDS.has(candidate.id)
          return (
            <label
              key={candidate.id}
              className={`flex items-center justify-between gap-2 rounded-lg border px-2 py-1.5 text-xs ${
                checked
                  ? 'border-teal-700/40 bg-white text-stone-900'
                  : 'border-transparent text-stone-600 hover:border-stone-200 hover:bg-white'
              } ${disabled ? 'opacity-55' : ''}`}
            >
              <span className="flex min-w-0 items-center gap-2">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={disabled}
                  aria-label={`Include ${candidate.name} in roster`}
                  onChange={(event) => {
                    onToggleCharacter(candidate.id, event.target.checked)
                    if (event.target.checked) onSelectCharacter(candidate.id)
                  }}
                  className="size-3.5 shrink-0 accent-teal-800"
                />
                <span
                  aria-hidden="true"
                  className="size-3 shrink-0 rounded-full border border-stone-900/40"
                  style={{ backgroundColor: candidate.color }}
                />
                <span className="truncate font-medium">{candidate.name}</span>
                {isCustom && (
                  <span className="rounded border border-teal-300 bg-teal-50 px-1 text-[9px] font-semibold uppercase tracking-wide text-teal-900">
                    Custom
                  </span>
                )}
                <span className="truncate font-mono text-[10px] text-stone-500">{candidate.id}</span>
              </span>
              <button
                type="button"
                aria-label={`Edit traits for ${candidate.name}`}
                disabled={!checked}
                onClick={(event) => {
                  event.preventDefault()
                  onSelectCharacter(candidate.id)
                }}
                aria-pressed={candidate.id === selectedCharacterId}
                className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                  candidate.id === selectedCharacterId
                    ? 'border-teal-800 bg-teal-800 text-white'
                    : 'border-stone-300 bg-white text-stone-700 disabled:opacity-40'
                }`}
              >
                Traits
              </button>
            </label>
          )
        })}
      </div>
      <p className="mt-1.5 text-[10px] text-stone-500">
        {selectedIds.size} included · check a template to add it, uncheck to remove it, or pick “Traits” to edit its sliders.
      </p>

      {onUpdateCharacter && activeCharacter && (
        <div className="mt-2.5 rounded-lg border border-stone-200 bg-stone-50 p-2.5">
          <p className="text-[11px] font-semibold text-stone-800">
            Rename or recolor selected ({activeCharacter.id})
          </p>
          <div className="mt-1.5 flex flex-wrap items-end gap-2">
            <label className="flex min-w-32 flex-1 flex-col gap-1 text-[10px] font-medium text-stone-600">
              Display name
              <input
                type="text"
                value={editName}
                onChange={(event) => {
                  setEditName(event.target.value)
                  setEditFeedback(null)
                }}
                className="rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs text-stone-900 focus-visible:outline-2 focus-visible:outline-teal-700"
              />
            </label>
            <label className="flex flex-col gap-1 text-[10px] font-medium text-stone-600">
              Color
              <input
                type="color"
                value={editColor}
                onChange={(event) => {
                  setEditColor(event.target.value)
                  setEditFeedback(null)
                }}
                className="h-7 w-10 cursor-pointer rounded border border-stone-300 bg-white p-0.5"
              />
            </label>
            <button
              type="button"
              onClick={handleRename}
              className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-stone-800 hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-teal-700"
            >
              Save character
            </button>
          </div>
          {editFeedback && (
            <p
              role={editFeedback.ok ? 'status' : 'alert'}
              className={`mt-1.5 text-[10px] font-medium ${editFeedback.ok ? 'text-emerald-900' : 'text-rose-800'}`}
            >
              {editFeedback.text}
            </p>
          )}
        </div>
      )}

      {onCreateCharacter && (
        <details className="mt-2.5 rounded-lg border border-stone-200 bg-stone-50 p-2.5">
          <summary className="cursor-pointer text-[11px] font-semibold text-stone-800">
            Create custom character
          </summary>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-[10px] font-medium text-stone-600">
              Character name
              <input
                type="text"
                value={newName}
                placeholder="Kairo"
                onChange={(event) => {
                  setNewName(event.target.value)
                  setCreateError(null)
                  setCreateStatus(null)
                }}
                className="rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs text-stone-900 focus-visible:outline-2 focus-visible:outline-teal-700"
              />
            </label>
            <label className="flex flex-col gap-1 text-[10px] font-medium text-stone-600">
              Character ID (optional)
              <input
                type="text"
                value={newId}
                placeholder={slugifyCharacterId(newName) || 'kairo'}
                onChange={(event) => {
                  setNewId(event.target.value)
                  setCreateError(null)
                  setCreateStatus(null)
                }}
                className="rounded-lg border border-stone-300 bg-white px-2 py-1 font-mono text-xs text-stone-900 focus-visible:outline-2 focus-visible:outline-teal-700"
              />
            </label>
            <label className="flex flex-col gap-1 text-[10px] font-medium text-stone-600">
              Initial trait
              <select
                value={resolvedTraitId}
                onChange={(event) => {
                  setNewTraitId(event.target.value)
                  setCreateError(null)
                }}
                className="rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs text-stone-900 focus-visible:outline-2 focus-visible:outline-teal-700"
              >
                {catalog.map((trait) => (
                  <option key={trait.id} value={trait.id}>{trait.name}</option>
                ))}
              </select>
            </label>
            <div className="flex items-end gap-2">
              <label className="flex flex-1 flex-col gap-1 text-[10px] font-medium text-stone-600">
                Intensity ({newIntensity.toFixed(2)})
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={newIntensity}
                  onChange={(event) => setNewIntensity(Number(event.target.value))}
                  className="accent-teal-800"
                />
              </label>
              <label className="flex flex-col gap-1 text-[10px] font-medium text-stone-600">
                Color
                <input
                  type="color"
                  value={newColor}
                  onChange={(event) => setNewColor(event.target.value)}
                  className="h-7 w-10 cursor-pointer rounded border border-stone-300 bg-white p-0.5"
                />
              </label>
            </div>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleCreate}
              className="rounded-lg border border-teal-800 bg-teal-800 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-teal-900 focus-visible:outline-2 focus-visible:outline-teal-700"
            >
              Add character
            </button>
            <span className="text-[10px] text-stone-500">
              Starts with only the selected trait; adjust more in Trait sliders below.
            </span>
          </div>
          {createError && (
            <p role="alert" className="mt-1.5 text-[10px] font-medium text-rose-800">
              {createError}
            </p>
          )}
          {createStatus && (
            <p role="status" className="mt-1.5 text-[10px] font-medium text-emerald-900">
              {createStatus}
            </p>
          )}
        </details>
      )}
    </section>
  )
}
