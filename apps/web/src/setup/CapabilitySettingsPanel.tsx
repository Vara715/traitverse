import type { CharacterTemplate } from '@traitverse/schema/index'
import {
  CAPABILITY_LABELS,
  CAPABILITY_KEYS,
} from './setupModel'
import type { CapabilityKey, CapabilityValues } from '@traitverse/content/characters/index'

export interface CapabilityEditorState {
  readonly mode: 'equal' | 'configured'
  readonly shared: Partial<CapabilityValues>
  readonly perCharacter: Record<string, Partial<CapabilityValues>>
}

export const INITIAL_CAPABILITY_EDITOR: CapabilityEditorState = {
  mode: 'equal',
  shared: {},
  perCharacter: {},
}

export function capabilityValue(
  state: CapabilityEditorState,
  characterId: string | null,
  key: CapabilityKey,
): number {
  if (characterId !== null) {
    const override = state.perCharacter[characterId]?.[key]
    if (override !== undefined) return override
  }
  return state.shared[key] ?? 0.5
}

export interface CapabilitySettingsPanelProps {
  readonly characters: readonly CharacterTemplate[]
  readonly state: CapabilityEditorState
  readonly balanced?: boolean
  readonly onChange: (next: CapabilityEditorState) => void
  readonly selectedCharacterId: string | null
  readonly onSelectCharacter: (characterId: string) => void
}

export function CapabilitySettingsPanel({
  characters,
  state,
  balanced,
  onChange,
  selectedCharacterId,
  onSelectCharacter,
}: CapabilitySettingsPanelProps) {
  const activeCharacterId = selectedCharacterId && characters.some((c) => c.id === selectedCharacterId)
    ? selectedCharacterId
    : (characters[0]?.id ?? null)

  const setShared = (key: CapabilityKey, value: number) => {
    onChange({ ...state, shared: { ...state.shared, [key]: value } })
  }

  const setOverride = (characterId: string, key: CapabilityKey, value: number) => {
    const current = state.perCharacter[characterId] ?? {}
    onChange({
      ...state,
      perCharacter: {
        ...state.perCharacter,
        [characterId]: { ...current, [key]: value },
      },
    })
  }

  return (
    <section aria-labelledby="capability-settings-heading" className="rounded-xl border border-stone-200 bg-white p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4 id="capability-settings-heading" className="text-sm font-semibold text-stone-900">
            Capability settings
          </h4>
          <p className="mt-0.5 text-[11px] text-stone-500">
            {balanced ? 'Balanced play uses one shared baseline. Switch to Sandbox to specialize individual characters.' :
              'The default is 50% for everyone. Individual overrides replace the baseline for that character.'}
          </p>
        </div>
        <label className="flex flex-col gap-1 text-[11px] font-medium text-stone-600">
          Capability mode
          <select
            disabled={balanced}
            value={state.mode}
            onChange={(event) => {
              const mode = event.target.value === 'configured' ? 'configured' : 'equal'
              onChange(mode === 'equal'
                ? { ...state, mode, perCharacter: {} }
                : { ...state, mode })
            }}
            className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs text-stone-900 focus-visible:outline-2 focus-visible:outline-teal-700"
          >
            <option value="equal">Equal baseline for all agents</option>
            <option value="configured">Configure per character</option>
          </select>
        </label>
      </div>

      <fieldset className="mt-3">
        <legend className="text-[11px] font-semibold uppercase tracking-wide text-stone-500">
          Shared baseline capabilities
        </legend>
        <div className="mt-1.5 grid gap-x-4 gap-y-1.5 sm:grid-cols-2">
          {CAPABILITY_KEYS.map((key) => (
            <label key={key} className="grid grid-cols-[minmax(5rem,1.25fr)_minmax(3rem,1fr)_2.5rem] items-center gap-2 text-[11px] text-stone-600">
              <span>{CAPABILITY_LABELS[key]}</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={state.shared[key] ?? 0.5}
                aria-label={`Shared ${CAPABILITY_LABELS[key]} capability`}
                onChange={(event) => setShared(key, Number(event.target.value))}
                className="w-full accent-teal-800"
              />
              <span className="text-right font-mono text-[10px] tabular-nums">
                {Math.round((state.shared[key] ?? 0.5) * 100)}%
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      {state.mode === 'configured' && (
        <fieldset className="mt-3 rounded-lg border border-stone-200 bg-stone-50 p-2.5">
          <legend className="px-1 text-[11px] font-semibold uppercase tracking-wide text-stone-600">
            Per-character overrides
          </legend>
          <label className="flex flex-col gap-1 text-[11px] font-medium text-stone-600 sm:max-w-xs">
            Capability character
            <select
              value={activeCharacterId ?? ''}
              onChange={(event) => onSelectCharacter(event.target.value)}
              className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs text-stone-900 focus-visible:outline-2 focus-visible:outline-teal-700"
            >
              {characters.map((character) => (
                <option key={character.id} value={character.id}>{character.name}</option>
              ))}
            </select>
          </label>
          {activeCharacterId !== null && (
            <div className="mt-2 grid gap-x-4 gap-y-1.5 sm:grid-cols-2">
              {CAPABILITY_KEYS.map((key) => {
                const character = characters.find((c) => c.id === activeCharacterId)
                const value = capabilityValue(state, activeCharacterId, key)
                const overridden = state.perCharacter[activeCharacterId]?.[key] !== undefined
                return (
                  <label key={key} className="grid grid-cols-[minmax(5rem,1.25fr)_minmax(3rem,1fr)_2.5rem] items-center gap-2 text-[11px] text-stone-600">
                    <span className={overridden ? 'font-semibold text-stone-900' : ''}>
                      {CAPABILITY_LABELS[key]}
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={value}
                      aria-label={`${character?.name ?? activeCharacterId} ${CAPABILITY_LABELS[key]} capability`}
                      onChange={(event) => setOverride(activeCharacterId, key, Number(event.target.value))}
                      className="w-full accent-teal-800"
                    />
                    <span className="text-right font-mono text-[10px] tabular-nums">
                      {Math.round(value * 100)}%
                    </span>
                  </label>
                )
              })}
            </div>
          )}
        </fieldset>
      )}
    </section>
  )
}
