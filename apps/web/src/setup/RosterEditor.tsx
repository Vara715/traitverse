import type { CharacterTemplate } from '@traitverse/schema/index'
import {
  MAX_ROSTER,
  MIN_ROSTER,
  ROSTER_POOL,
} from './setupModel'

export interface RosterEditorProps {
  readonly characters: readonly CharacterTemplate[]
  readonly selectedCharacterId: string | null
  readonly onCountChange: (count: number) => void
  readonly onToggleCharacter: (characterId: string, checked: boolean) => void
  readonly onSelectCharacter: (characterId: string) => void
}

const COUNT_OPTIONS = Array.from(
  { length: MAX_ROSTER - MIN_ROSTER + 1 },
  (_, index) => MIN_ROSTER + index,
)

export function RosterEditor({
  characters,
  selectedCharacterId,
  onCountChange,
  onToggleCharacter,
  onSelectCharacter,
}: RosterEditorProps) {
  const selectedIds = new Set(characters.map((character) => character.id))
  const atMin = characters.length <= MIN_ROSTER
  const atMax = characters.length >= MAX_ROSTER

  return (
    <section aria-labelledby="roster-editor-heading" className="rounded-xl border border-stone-200 bg-white p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4 id="roster-editor-heading" className="text-sm font-semibold text-stone-900">
            Character roster
          </h4>
          <p className="mt-0.5 text-[11px] text-stone-500">
            Select 2 to 10 named templates from the full pool. Order determines spawn lanes (L1–L10).
          </p>
        </div>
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

      <div
        role="group"
        aria-label="Available roster pool"
        className="mt-2.5 grid max-h-56 gap-1.5 overflow-y-auto rounded-lg border border-stone-200 bg-stone-50 p-2 sm:grid-cols-2"
      >
        {ROSTER_POOL.map((candidate) => {
          const checked = selectedIds.has(candidate.id)
          const disabled = checked ? atMin : atMax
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
    </section>
  )
}
