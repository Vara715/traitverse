import { fitTraitsToBudget, movePoints } from './allocation'
import { useId, useMemo } from 'react'
import type { CharacterTemplate, TraitDefinition } from '@traitverse/schema/index'
import type { TraitBudgetMode } from '@traitverse/content/characters/index'
import {
  BUDGET_EPSILON,
  DEFAULT_TRAIT_BUDGET,
  characterTraitTotal,
} from './setupModel'

export { fitTraitsToBudget }

export interface TraitEditorProps {
  readonly characters: readonly CharacterTemplate[]
  readonly catalog: readonly TraitDefinition[]
  readonly selectedCharacterId: string | null
  readonly budgetMode: TraitBudgetMode
  readonly customTraitIds: ReadonlySet<string>
  readonly onSelectCharacter: (characterId: string) => void
  readonly onChangeCharacter: (character: CharacterTemplate) => void
  readonly onChangeBudgetMode: (mode: TraitBudgetMode) => void
  readonly onApplySeededMix: (scope: 'selected' | 'all') => void
}

export function TraitEditor({
  characters,
  catalog,
  selectedCharacterId,
  budgetMode,
  customTraitIds,
  onSelectCharacter,
  onChangeCharacter,
  onChangeBudgetMode,
  onApplySeededMix,
}: TraitEditorProps) {
  const budgetModeId = useId()
  const activeCharacter = characters.find((character) => character.id === selectedCharacterId)
    ?? characters[0]
    ?? null

  const assignmentMap = useMemo(() => {
    const map = new Map<string, number>()
    for (const entry of activeCharacter?.traits ?? []) map.set(entry.traitId, entry.intensity)
    return map
  }, [activeCharacter])

  const total = activeCharacter ? characterTraitTotal(activeCharacter) : 0
  const budget = budgetMode.mode === 'equal' ? budgetMode.budget : null
  const budgetDelta = budget === null ? null : total - budget
  const budgetOk = budgetDelta !== null && Math.abs(budgetDelta) <= BUDGET_EPSILON
  const traitCount = activeCharacter?.traits.length ?? 0
  const maxFeasible = traitCount

  const setAssignment = (traitId: string, nextIntensity: number) => {
    if (!activeCharacter) return
    if (nextIntensity <= 0 && !assignmentMap.has(traitId)) return
    onChangeCharacter({
      ...activeCharacter,
      traits: movePoints(activeCharacter.traits, traitId, nextIntensity, budget),
    })
  }

  const setIncluded = (traitId: string, included: boolean) => {
    if (!activeCharacter) return
    const exists = activeCharacter.traits.some((entry) => entry.traitId === traitId)
    if (included && !exists) {
      const nextTraits = [...activeCharacter.traits, { traitId, intensity: 0.5 }]
      onChangeCharacter({
        ...activeCharacter,
        traits: budget !== null ? fitTraitsToBudget(nextTraits, budget) : nextTraits,
      })
    } else if (!included && exists && activeCharacter.traits.length > 1) {
      const nextTraits = activeCharacter.traits.filter((entry) => entry.traitId !== traitId)
      onChangeCharacter({
        ...activeCharacter,
        traits: budget !== null ? fitTraitsToBudget(nextTraits, budget) : nextTraits,
      })
    }
  }

  const handleFit = () => {
    if (!activeCharacter || budget === null) return
    onChangeCharacter({
      ...activeCharacter,
      traits: fitTraitsToBudget(activeCharacter.traits, budget),
    })
  }

  return (
    <section aria-labelledby="trait-editor-heading" className="rounded-xl border border-stone-200 bg-white p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4 id="trait-editor-heading" className="text-sm font-semibold text-stone-900">
            Trait sliders
          </h4>
          <p className="mt-0.5 text-[11px] text-stone-500">
            One full trait costs one point. Adding intensity changes the relative influence of the others.
            Balanced mode shares spare points across the other traits and keeps capabilities equal.
            Sandbox unlocks custom modifiers and individual capabilities.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onApplySeededMix('selected')}
            className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-stone-800 hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-teal-700"
          >
            Seeded mix for selected
          </button>
          <button
            type="button"
            onClick={() => onApplySeededMix('all')}
            className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-stone-800 hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-teal-700"
          >
            Seeded mix for all
          </button>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-end gap-4">
        <label className="flex flex-col gap-1 text-[11px] font-medium text-stone-600">
          Character to edit
          <select
            value={activeCharacter?.id ?? ''}
            onChange={(event) => onSelectCharacter(event.target.value)}
            className="min-w-40 rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs text-stone-900 focus-visible:outline-2 focus-visible:outline-teal-700"
          >
            {characters.map((character) => (
              <option key={character.id} value={character.id}>{character.name}</option>
            ))}
          </select>
        </label>

        <label htmlFor={budgetModeId} className="flex flex-col gap-1 text-[11px] font-medium text-stone-600">
          Trait budget mode
          <select
            id={budgetModeId}
            value={budgetMode.mode}
            onChange={(event) => {
              if (event.target.value === 'unrestricted') {
                onChangeBudgetMode({ mode: 'unrestricted' })
              } else {
                onChangeBudgetMode({ mode: 'equal', budget: DEFAULT_TRAIT_BUDGET })
              }
            }}
            className="min-w-40 rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs text-stone-900 focus-visible:outline-2 focus-visible:outline-teal-700"
          >
            <option value="unrestricted">Sandbox · unrestricted</option>
            <option value="equal">Balanced · equal points</option>
          </select>
        </label>

        {budgetMode.mode === 'equal' && (
          <label className="flex flex-col gap-1 text-[11px] font-medium text-stone-600">
            Equal trait budget
            <input
              type="number"
              min={0}
              max={catalog.length}
              step={0.25}
              value={budgetMode.budget}
              onChange={(event) => {
                const next = Number(event.target.value)
                if (!Number.isFinite(next) || next < 0 || next > catalog.length) return
                onChangeBudgetMode({ mode: 'equal', budget: next })
              }}
              className="w-28 rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 font-mono text-xs text-stone-900 tabular-nums focus-visible:outline-2 focus-visible:outline-teal-700"
            />
          </label>
        )}
      </div>

      {activeCharacter ? (
        <>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-stone-200 bg-stone-50 px-2.5 py-2 text-[11px]">
            <span className="flex flex-wrap items-center gap-2 text-stone-700">
              <span
                aria-hidden="true"
                className="size-3 rounded-full border border-stone-900/40"
                style={{ backgroundColor: activeCharacter.color }}
              />
              <span className="font-semibold text-stone-900">{activeCharacter.name}</span>
              <span className="font-mono text-[10px] text-stone-500">{activeCharacter.id}</span>
              <span className="tabular-nums">{total.toFixed(2)} points allocated</span>
              {budget !== null && (
                <span
                  className={`rounded-full border px-1.5 py-0.5 font-semibold tabular-nums ${
                    budgetOk
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                      : 'border-amber-300 bg-amber-50 text-amber-950'
                  }`}
                >
                  {budgetOk
                    ? `Matches budget ${budget.toFixed(2)}`
                    : budgetDelta! > 0
                      ? `${budgetDelta!.toFixed(2)} over budget ${budget.toFixed(2)}`
                      : `${Math.abs(budgetDelta!).toFixed(2)} under budget ${budget.toFixed(2)}`}
                </span>
              )}
            </span>
            {budget !== null && (
              <button
                type="button"
                onClick={handleFit}
                disabled={maxFeasible <= 0}
                className="rounded-lg border border-teal-800 bg-teal-50 px-2.5 py-1 text-[11px] font-semibold text-teal-900 hover:bg-teal-100 disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-teal-700"
              >
                Fit {activeCharacter.name} to budget
              </button>
            )}
          </div>
          {budget !== null && budget > maxFeasible + BUDGET_EPSILON && (
            <p role="alert" className="mt-1.5 text-[11px] font-medium text-amber-900">
              Budget {budget.toFixed(2)} exceeds the maximum {maxFeasible.toFixed(2)} for {traitCount} included traits. Include more traits or lower the budget.
            </p>
          )}

          <div
            role="group"
            aria-label={`Trait assignments for ${activeCharacter.name}`}
            className="mt-2.5 grid max-h-80 gap-x-4 gap-y-1.5 overflow-y-auto rounded-lg border border-stone-200 p-2 sm:grid-cols-2"
          >
            {catalog.map((trait) => {
              const label = trait.id === 'hard-work' && budget === null ? 'Hard Work (preset)' : trait.name
              const included = assignmentMap.has(trait.id)
              const intensity = assignmentMap.get(trait.id) ?? 0
              const isCustom = customTraitIds.has(trait.id)
              const canToggle = !included || (activeCharacter.traits.length > 1 &&
                (budget === null || activeCharacter.traits.length - 1 >= budget))
              return (
                <div
                  key={trait.id}
                  className={`grid grid-cols-[1.1rem_1fr] items-start gap-1.5 rounded-lg border px-1.5 py-1.5 ${
                    included ? 'border-stone-200 bg-white' : 'border-transparent bg-stone-50/60'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={included}
                    disabled={!canToggle}
                    aria-label={`Include ${label} for ${activeCharacter.name}`}
                    onChange={(event) => setIncluded(trait.id, event.target.checked)}
                    className="mt-0.5 size-3.5 accent-teal-800"
                  />
                  <div className="min-w-0">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span
                          aria-hidden="true"
                          className="size-2.5 shrink-0 rounded-full border border-stone-900/40"
                          style={{ backgroundColor: trait.color }}
                        />
                        <span className={`truncate ${included ? 'font-medium text-stone-800' : 'text-stone-500'}`}>
                          {label}
                        </span>
                        {isCustom && (
                          <span className="rounded border border-teal-300 bg-teal-50 px-1 text-[9px] font-semibold uppercase tracking-wide text-teal-900">
                            Custom
                          </span>
                        )}
                      </span>
                      <span className="font-mono text-[10px] text-stone-500 tabular-nums">
                        {intensity.toFixed(2)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={intensity}
                      disabled={!included && !canToggle}
                      aria-label={`${activeCharacter.name} ${label} intensity`}
                      onChange={(event) => setAssignment(trait.id, Number(event.target.value))}
                      className="mt-1 w-full accent-teal-800"
                    />
                    <p className="mt-1 text-[11px] leading-snug text-stone-600">{trait.description}</p>
                  </div>
                </div>
              )
            })}
          </div>
        </>
      ) : (
        <p className="mt-2 text-xs text-stone-500">Select or include a character to edit traits.</p>
      )}
    </section>
  )
}
