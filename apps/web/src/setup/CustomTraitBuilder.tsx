import { useId, useMemo, useState } from 'react'
import { LIMITS, type TraitDefinition } from '@traitverse/schema/index'
import {
  DIMENSION_LABELS,
  TRAIT_DIMENSION_KEYS,
  buildCustomTrait,
  previewTraitEffect,
  slugifyTraitId,
} from './setupModel'
import type { CustomTraitDraft, TraitDimensionKey } from './setupModel'

export interface CustomTraitBuilderProps {
  readonly catalog: readonly TraitDefinition[]
  readonly customTraits: readonly TraitDefinition[]
  readonly onAddTrait: (trait: TraitDefinition) => void
  readonly onRemoveTrait: (traitId: string) => void
}

const DEFAULT_MODIFIERS: Readonly<Record<TraitDimensionKey, number>> = {
  persistence: 0,
  adaptability: 0,
  riskTolerance: 0,
  creativity: 0,
  planning: 0.6,
  cooperation: 0,
  competitiveness: 0,
  selfControl: -0.6,
  curiosity: 0,
  learningRate: 0,
  emotionalStability: 0,
  resourceEfficiency: 0,
}

function signed(value: number): string {
  return `${value >= 0 ? '+' : ''}${value.toFixed(2)}`
}

export function CustomTraitBuilder({
  catalog,
  customTraits,
  onAddTrait,
  onRemoveTrait,
}: CustomTraitBuilderProps) {
  const headingId = useId()
  const [name, setName] = useState('')
  const [id, setId] = useState('')
  const [description, setDescription] = useState('')
  const [color, setColor] = useState('#0284c7')
  const [modifiers, setModifiers] = useState<Record<TraitDimensionKey, number>>({ ...DEFAULT_MODIFIERS })
  const [submitMessage, setSubmitMessage] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const existingIds = useMemo(() => new Set(catalog.map((trait) => trait.id)), [catalog])
  const draft = useMemo<CustomTraitDraft>(() => ({
    name,
    id,
    description,
    color,
    modifiers: TRAIT_DIMENSION_KEYS.map((dimension) => ({
      dimension,
      value: modifiers[dimension],
    })),
  }), [name, id, description, color, modifiers])

  const preview = useMemo(() => {
    if (!name.trim()) return null
    const result = buildCustomTrait(draft, existingIds)
    if (!result.ok) return { ok: false as const, message: result.message }
    return {
      ok: true as const,
      trait: result.trait,
      effect: previewTraitEffect(result.trait),
    }
  }, [draft, existingIds, name])

  const handleAdd = () => {
    if (catalog.length >= LIMITS.traits) {
      setSubmitError('The trait catalog is full. Remove another custom trait first.')
      setSubmitMessage(null)
      return
    }
    const result = buildCustomTrait(draft, existingIds)
    if (!result.ok) {
      setSubmitError(result.message)
      setSubmitMessage(null)
      return
    }
    onAddTrait(result.trait)
    setSubmitError(null)
    setSubmitMessage(`Added custom trait "${result.trait.name}" (${result.trait.id}) to the catalog and the selected character.`)
    setName('')
    setId('')
    setDescription('')
  }

  return (
    <section aria-labelledby={headingId} className="rounded-xl border border-stone-200 bg-white p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4 id={headingId} className="text-sm font-semibold text-stone-900">
            Custom trait builder
          </h4>
          <p className="mt-0.5 text-[11px] text-stone-500">
            Custom traits use the same schema and normalized formula as built-in traits.
          </p>
        </div>
        <span className="rounded-full border border-stone-200 bg-stone-50 px-2 py-0.5 text-[10px] font-medium text-stone-600 tabular-nums">
          {customTraits.length} custom · {catalog.length} total
        </span>
      </div>

      <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <label className="flex flex-col gap-1 text-[11px] font-medium text-stone-600">
          Custom trait name
          <input
            type="text"
            value={name}
            placeholder="Resilient"
            onChange={(event) => {
              setName(event.target.value)
              setSubmitError(null)
              setSubmitMessage(null)
            }}
            className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs text-stone-900 focus-visible:outline-2 focus-visible:outline-teal-700"
          />
        </label>
        <label className="flex flex-col gap-1 text-[11px] font-medium text-stone-600">
          Custom trait ID
          <input
            type="text"
            value={id}
            placeholder={slugifyTraitId(name) || 'auto-from-name'}
            onChange={(event) => {
              setId(event.target.value)
              setSubmitError(null)
              setSubmitMessage(null)
            }}
            className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 font-mono text-xs text-stone-900 focus-visible:outline-2 focus-visible:outline-teal-700"
          />
        </label>
        <label className="flex flex-col gap-1 text-[11px] font-medium text-stone-600">
          Trait color
          <span className="flex items-center gap-2">
            <input
              type="color"
              aria-label="Custom trait color picker"
              value={color}
              onChange={(event) => setColor(event.target.value)}
              className="h-8 w-10 rounded border border-stone-300 bg-white"
            />
            <input
              type="text"
              aria-label="Custom trait color hex"
              value={color}
              onChange={(event) => setColor(event.target.value)}
              className="min-w-0 flex-1 rounded-lg border border-stone-300 bg-white px-2 py-1.5 font-mono text-xs text-stone-900 focus-visible:outline-2 focus-visible:outline-teal-700"
            />
          </span>
        </label>
        <label className="flex flex-col gap-1 text-[11px] font-medium text-stone-600">
          Custom trait description
          <input
            type="text"
            value={description}
            placeholder="Trades careful planning for steadier follow-through."
            onChange={(event) => setDescription(event.target.value)}
            className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs text-stone-900 focus-visible:outline-2 focus-visible:outline-teal-700"
          />
        </label>
      </div>

      <details open className="mt-3 rounded-lg border border-stone-200 bg-stone-50 p-2.5">
        <summary className="cursor-pointer text-xs font-semibold text-stone-800">
          Trait modifiers (12 fiction dimensions, −1 to +1)
        </summary>
        <div className="mt-2 grid gap-x-4 gap-y-1.5 sm:grid-cols-2 lg:grid-cols-3">
          {TRAIT_DIMENSION_KEYS.map((dimension) => (
            <label key={dimension} className="grid grid-cols-[minmax(5.5rem,7.5rem)_minmax(3rem,1fr)_2.75rem] items-center gap-1.5 text-[11px] text-stone-600">
              <span>{DIMENSION_LABELS[dimension]}</span>
              <input
                type="range"
                min={-1}
                max={1}
                step={0.05}
                value={modifiers[dimension]}
                aria-label={`Modifier ${DIMENSION_LABELS[dimension]}`}
                onChange={(event) => {
                  const value = Number(event.target.value)
                  setModifiers((prev) => ({ ...prev, [dimension]: value }))
                  setSubmitMessage(null)
                }}
                className="w-full accent-teal-800"
              />
              <span className="text-right font-mono text-[10px] tabular-nums">
                {signed(modifiers[dimension])}
              </span>
            </label>
          ))}
        </div>
      </details>

      <div className="mt-3 rounded-lg border border-stone-200 bg-teal-50/40 p-2.5" aria-live="polite">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-teal-900">
          Custom trait preview
        </p>
        {preview === null ? (
          <p className="mt-1 text-[11px] text-stone-500">
            Enter a trait name to preview its computed dimension effects at intensity 1.00.
          </p>
        ) : preview.ok ? (
          <div className="mt-1.5 flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span
                aria-hidden="true"
                className="size-3 rounded-full border border-stone-900/40"
                style={{ backgroundColor: preview.trait.color }}
              />
              <span className="font-semibold text-stone-900">{preview.trait.name}</span>
              <span className="font-mono text-[10px] text-stone-500">{preview.trait.id}</span>
            </div>
            <p className="font-mono text-[10px] leading-relaxed text-teal-950">{preview.effect.summary}</p>
            <ul className="grid grid-cols-2 gap-x-3 gap-y-1 sm:grid-cols-3">
              {preview.effect.rows
                .filter((row) => Math.abs(row.value) > 1e-9)
                .map((row) => (
                  <li key={row.dimension} className="flex items-center justify-between gap-2 text-[10px]">
                    <span className="truncate text-stone-600">{row.label}</span>
                    <span className="font-mono font-semibold text-stone-900 tabular-nums">{signed(row.value)}</span>
                  </li>
                ))}
            </ul>
          </div>
        ) : (
          <p role="alert" className="mt-1 text-[11px] font-medium text-rose-800">{preview.message}</p>
        )}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handleAdd}
          className="rounded-lg border border-teal-800 bg-teal-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
        >
          Add custom trait
        </button>
        {submitError && (
          <span role="alert" className="text-[11px] font-medium text-rose-800">
            {submitError}
          </span>
        )}
        {submitMessage && (
          <span role="status" className="text-[11px] font-medium text-emerald-800">
            {submitMessage}
          </span>
        )}
      </div>

      {customTraits.length > 0 && (
        <ul aria-label="Custom traits" className="mt-3 flex flex-wrap gap-1.5">
          {customTraits.map((trait) => (
            <li
              key={trait.id}
              className="inline-flex items-center gap-1.5 rounded-full border border-stone-200 bg-stone-50 px-2.5 py-1 text-[11px] text-stone-700"
            >
              <span
                aria-hidden="true"
                className="size-2.5 rounded-full border border-stone-900/40"
                style={{ backgroundColor: trait.color }}
              />
              <span className="font-medium">{trait.name}</span>
              <span className="font-mono text-[10px] text-stone-500">{trait.id}</span>
              <button
                type="button"
                aria-label={`Remove custom trait ${trait.name}`}
                onClick={() => onRemoveTrait(trait.id)}
                className="rounded px-1 text-[10px] font-semibold text-rose-700 hover:bg-rose-50 focus-visible:outline-2 focus-visible:outline-rose-700"
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
