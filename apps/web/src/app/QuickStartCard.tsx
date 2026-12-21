import { useState } from 'react'
import type { Configuration } from '@traitverse/schema/index'
import {
  COURSE_TEMPLATE_SETS,
  DEFAULT_OBSTACLE_SEED,
  OBSTACLE_COURSE_MAP,
  formatSimTime,
  getQuickStartConfiguration,
  getTemplateSet,
  parseSeedInput,
} from './courseCatalog'
import type { CourseTemplateSetId } from './courseCatalog'

export interface QuickStartCardProps {
  readonly onLaunch: (payload: {
    readonly config: Configuration
    readonly templateSetLabel: string
    readonly autoResume: boolean
  }) => void
}

export function QuickStartCard({ onLaunch }: QuickStartCardProps) {
  const [templateSetId, setTemplateSetId] = useState<CourseTemplateSetId>('course')
  const [seedText, setSeedText] = useState(String(DEFAULT_OBSTACLE_SEED))
  const [autoResume, setAutoResume] = useState(true)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const selectedSet = getTemplateSet(templateSetId)
  const defaultLimit = OBSTACLE_COURSE_MAP.endConditions.defaultTickLimit

  const handleQuickStart = () => {
    const parsedSeed = parseSeedInput(seedText)
    if (parsedSeed === null) {
      setErrorMessage('Enter a whole-number seed between 0 and 4294967295.')
      return
    }
    const result = getQuickStartConfiguration(templateSetId, parsedSeed)
    if (!result.ok) {
      setErrorMessage(result.message)
      return
    }
    setErrorMessage(null)
    onLaunch({
      config: result.config,
      templateSetLabel: result.templateSet.label,
      autoResume,
    })
  }

  return (
    <section
      aria-labelledby="quick-start-heading"
      className="mt-8 overflow-hidden rounded-2xl border border-teal-800/25 bg-white shadow-xs"
    >
      <div className="border-b border-stone-200 bg-teal-950/[0.03] px-6 py-5 sm:px-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-xl">
            <p className="text-xs font-semibold uppercase tracking-wider text-teal-800">
              Worker-backed arena
            </p>
            <h2 id="quick-start-heading" className="mt-1 font-serif text-3xl tracking-tight text-stone-900">
              {OBSTACLE_COURSE_MAP.name}
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-stone-600">
              {OBSTACLE_COURSE_MAP.description}
            </p>
          </div>

          <button
            type="button"
            onClick={handleQuickStart}
            className="shrink-0 rounded-xl border border-teal-800 bg-teal-800 px-6 py-3 text-sm font-semibold text-white shadow-xs transition hover:bg-teal-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
          >
            Quick Start
          </button>
        </div>

        <dl className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-xs text-stone-600">
          <div>
            <dt className="inline font-medium text-stone-500">Bounds: </dt>
            <dd className="inline font-mono font-semibold text-stone-800">
              {OBSTACLE_COURSE_MAP.width}×{OBSTACLE_COURSE_MAP.height}
            </dd>
          </div>
          <div>
            <dt className="inline font-medium text-stone-500">Routes: </dt>
            <dd className="inline font-semibold text-stone-800">
              {OBSTACLE_COURSE_MAP.routes.length} defined
            </dd>
          </div>
          <div>
            <dt className="inline font-medium text-stone-500">Tick limit: </dt>
            <dd className="inline font-mono font-semibold text-stone-800 tabular-nums">
              {defaultLimit !== null ? `${defaultLimit} (${formatSimTime(defaultLimit)})` : 'Unlimited'}
            </dd>
          </div>
          <div>
            <dt className="inline font-medium text-stone-500">Participants: </dt>
            <dd className="inline font-semibold text-stone-800">
              {selectedSet.characters.length} templates
            </dd>
          </div>
        </dl>
      </div>

      <div className="px-6 py-5 sm:px-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <fieldset>
            <legend className="text-xs font-semibold uppercase tracking-wide text-stone-500">
              Six-template roster
            </legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {COURSE_TEMPLATE_SETS.map((set) => {
                const active = set.id === templateSetId
                return (
                  <button
                    key={set.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setTemplateSetId(set.id)
                      setErrorMessage(null)
                    }}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 ${
                      active
                        ? 'border-teal-800 bg-teal-800 text-white'
                        : 'border-stone-300 bg-white text-stone-800 hover:bg-stone-50'
                    }`}
                  >
                    {set.label}
                  </button>
                )
              })}
            </div>
            <p className="mt-1.5 text-xs text-stone-500">{selectedSet.description}</p>
          </fieldset>

          <div className="flex flex-wrap items-end gap-4">
            <label className="flex flex-col gap-1 text-xs font-medium text-stone-600">
              Seed
              <input
                type="text"
                inputMode="numeric"
                value={seedText}
                onChange={(event) => {
                  setSeedText(event.target.value)
                  if (errorMessage) setErrorMessage(null)
                }}
                className="w-36 rounded-lg border border-stone-300 bg-white px-3 py-1.5 font-mono text-xs text-stone-900 tabular-nums focus-visible:outline-2 focus-visible:outline-teal-700"
              />
            </label>

            <label className="flex items-center gap-2 pb-1.5 text-xs font-medium text-stone-700">
              <input
                type="checkbox"
                checked={autoResume}
                onChange={(event) => setAutoResume(event.target.checked)}
                className="size-4 accent-teal-800"
              />
              Start playing immediately
            </label>
          </div>
        </div>

        <ul
          aria-label="Templates launching in Quick Start"
          className="mt-4 flex flex-wrap gap-2"
        >
          {selectedSet.characters.map((character, idx) => (
            <li
              key={character.id}
              className="inline-flex items-center gap-2 rounded-full border border-stone-200 bg-stone-50 px-3 py-1 text-xs font-medium text-stone-800"
            >
              <span
                aria-hidden="true"
                className="size-3 rounded-full border border-stone-900/50"
                style={{ backgroundColor: character.color }}
              />
              <span>{character.name}</span>
              <span className="font-mono text-[10px] text-stone-500">L{idx + 1}</span>
            </li>
          ))}
        </ul>

        {errorMessage && (
          <p role="alert" className="mt-3 text-xs font-medium text-rose-800">
            {errorMessage}
          </p>
        )}
      </div>
    </section>
  )
}
