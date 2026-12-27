import { MapPreview } from './MapPreview'
import { curatedConfig } from './launch'
import { useState } from 'react'
import { CURATED_SCENARIOS } from '@traitverse/content/catalog/index'
import type { CuratedScenarioId, CuratedScenarioMeta } from '@traitverse/content/catalog/index'
import type { Configuration } from '@traitverse/schema/index'
import { createScenarioShareUrl } from '../sharing/index'

export interface CuratedMapsPanelProps {
  readonly onLaunchScenario: (payload: {
    readonly config: Configuration
    readonly templateSetLabel: string
    readonly autoResume: boolean
  }) => void
  readonly onEditScenario: (config: Configuration, name: string) => void
  readonly onOpenExperiments?: ((scenarioId: CuratedScenarioId) => void) | undefined
}

export function CuratedMapsPanel({
  onLaunchScenario,
  onEditScenario,
  onOpenExperiments,
}: CuratedMapsPanelProps) {
  const [shareNote, setShareNote] = useState<{ readonly id: string; readonly text: string; readonly url?: string } | null>(null)

  const handleShare = async (entry: CuratedScenarioMeta) => {
    try {
      const url = await createScenarioShareUrl(curatedConfig(entry))
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url).then(
          () => setShareNote({ id: entry.id, text: `Copied share link for "${entry.name}".`, url }),
          () => setShareNote({ id: entry.id, text: `Share link ready for "${entry.name}":`, url }),
        )
      } else {
        setShareNote({ id: entry.id, text: `Share link ready for "${entry.name}":`, url })
      }
    } catch (error) {
      setShareNote({
        id: entry.id,
        text: error instanceof Error ? error.message : 'Unable to generate share link.',
      })
    }
  }

  return (
    <section
      aria-labelledby="curated-maps-heading"
      className="mx-auto mt-10 max-w-6xl px-3 pb-16 sm:px-6"
    >
      <div className="rounded-2xl border border-stone-300 bg-white p-6 shadow-xs">
        <div className="flex flex-wrap items-end justify-between gap-2 border-b border-stone-200 pb-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-teal-800">
              Curated scenarios
            </p>
            <h2 id="curated-maps-heading" className="mt-1 font-serif text-3xl tracking-tight text-stone-900">
              All playable maps & scenario pair
            </h2>
            <p className="mt-1 text-sm text-stone-600">
              Launch any curated map from setup through results, inspect real messages and learning evidence, or open it in the editor.
            </p>
          </div>
          <span className="rounded-full border border-stone-200 bg-stone-50 px-3 py-1 text-xs font-medium text-stone-600 tabular-nums">
            {CURATED_SCENARIOS.length} curated maps
          </span>
        </div>

        {shareNote && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-teal-200 bg-teal-50 px-3 py-2 text-xs text-teal-950">
            <div className="min-w-0 flex-1">
              <p className="font-medium">{shareNote.text}</p>
              {shareNote.url && (
                <input
                  type="text"
                  readOnly
                  aria-label="Share URL"
                  value={shareNote.url}
                  onFocus={(event) => event.currentTarget.select()}
                  className="mt-1 w-full rounded border border-teal-300 bg-white px-2 py-1 font-mono text-[11px] text-stone-900"
                />
              )}
            </div>
            <button
              type="button"
              onClick={() => setShareNote(null)}
              className="rounded border border-teal-300 bg-white px-2 py-1 font-medium text-teal-900 hover:bg-teal-100"
            >
              Dismiss
            </button>
          </div>
        )}

        <div className="mt-5 grid gap-4 md:grid-cols-2">
          {CURATED_SCENARIOS.map((entry) => {
            const isPair = entry.incentivePairGroup === 'twin-gate'
            return (
              <article
                key={entry.id}
                className={`flex flex-col justify-between rounded-xl border p-4 ${
                  isPair
                    ? entry.incentiveFocus === 'cooperation'
                      ? 'border-emerald-300 bg-emerald-50/40'
                      : 'border-amber-300 bg-amber-50/40'
                    : entry.isLegacyDemo
                      ? 'border-stone-300 bg-stone-50/70'
                      : 'border-teal-200 bg-teal-50/25'
                }`}
              >
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[10px] font-semibold uppercase tracking-wide text-teal-900">
                      {entry.eyebrow}
                    </span>
                    <span className="font-mono text-[10px] text-stone-500 tabular-nums">
                      {entry.map.width}×{entry.map.height} · {entry.configuration.characters.length} agents
                    </span>
                  </div>
                  <MapPreview config={entry.configuration} />
                  <h3 className="mt-1 text-base font-bold text-stone-900">{entry.name}</h3>
                  <p className="mt-1 text-xs leading-relaxed text-stone-600">{entry.description}</p>
                  <ul className="mt-2.5 flex flex-wrap gap-1.5" aria-label={`${entry.name} mechanics`}>
                    {entry.mechanics.map((mech) => (
                      <li
                        key={mech}
                        className="rounded-full border border-stone-200 bg-white px-2 py-0.5 text-[10px] font-medium text-stone-700"
                      >
                        {mech}
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="mt-4 flex flex-wrap gap-2 border-t border-stone-200/80 pt-3">
                  <button
                    type="button"
                    onClick={() =>
                      onLaunchScenario({
                        config: curatedConfig(entry),
                        templateSetLabel: entry.name,
                        autoResume: true,
                      })
                    }
                    className="rounded-lg border border-teal-800 bg-teal-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-900 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
                  >
                    Play Scenario
                  </button>
                  <button
                    type="button"
                    onClick={() => onEditScenario(curatedConfig(entry), entry.name)}
                    className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-800 hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
                  >
                    Open in Editor
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleShare(entry)}
                    className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-800 hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
                  >
                    Share Link
                  </button>
                  {isPair && onOpenExperiments && (
                    <button
                      type="button"
                      onClick={() => onOpenExperiments(entry.id)}
                      className="rounded-lg border border-indigo-300 bg-white px-3 py-1.5 text-xs font-medium text-indigo-900 hover:bg-indigo-50"
                    >
                      Compare Batch
                    </button>
                  )}
                </div>
              </article>
            )
          })}
        </div>
      </div>
    </section>
  )
}
