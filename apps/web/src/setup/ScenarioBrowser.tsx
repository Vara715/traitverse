import type { KeyboardEvent } from 'react'
import { PRESET_CHARACTERS } from '@traitverse/content/characters/index'
import {
  DEFAULT_OBSTACLE_SEED,
  OBSTACLE_COURSE_CONFIGURATION,
  OBSTACLE_COURSE_MAP,
} from '@traitverse/content/catalog/index'

export type ScenarioId = 'obstacle-course' | 'obstacle-endurance' | 'preset-lab'

export interface ScenarioDescriptor {
  readonly id: ScenarioId
  readonly name: string
  readonly eyebrow: string
  readonly description: string
  readonly tickLimit: number | null
  readonly defaultSeed: number
  readonly rosterSource: 'course' | 'presets'
}

export const SCENARIOS: readonly ScenarioDescriptor[] = [
  {
    id: 'obstacle-course',
    name: OBSTACLE_COURSE_MAP.name,
    eyebrow: 'Curated course',
    description:
      'Six-agent seeded race across north switch-and-gate, center puzzle, and south endurance lanes.',
    tickLimit: OBSTACLE_COURSE_MAP.endConditions.defaultTickLimit,
    defaultSeed: DEFAULT_OBSTACLE_SEED,
    rosterSource: 'course',
  },
  {
    id: 'obstacle-endurance',
    name: 'Tri-Lane Endurance',
    eyebrow: 'Unlimited sandbox',
    description:
      'The same obstacle geometry with no tick limit so agents can explore, recover, and adapt indefinitely.',
    tickLimit: null,
    defaultSeed: DEFAULT_OBSTACLE_SEED,
    rosterSource: 'course',
  },
  {
    id: 'preset-lab',
    name: 'Balanced Preset Lab',
    eyebrow: 'Trait comparison',
    description:
      'Six equal-budget preset characters comparing balanced, focused, and polarized trait mixes on the obstacle course.',
    tickLimit: OBSTACLE_COURSE_MAP.endConditions.defaultTickLimit,
    defaultSeed: DEFAULT_OBSTACLE_SEED,
    rosterSource: 'presets',
  },
] as const

export function getScenario(id: ScenarioId): ScenarioDescriptor {
  return SCENARIOS.find((scenario) => scenario.id === id) ?? SCENARIOS[0]!
}

export function scenarioRoster(source: ScenarioDescriptor['rosterSource']) {
  return source === 'presets' ? PRESET_CHARACTERS : OBSTACLE_COURSE_CONFIGURATION.characters
}

export interface ScenarioBrowserProps {
  readonly selectedId: ScenarioId
  readonly onSelect: (id: ScenarioId) => void
}

export function ScenarioBrowser({ selectedId, onSelect }: ScenarioBrowserProps) {
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const currentIndex = SCENARIOS.findIndex((scenario) => scenario.id === selectedId)
    if (currentIndex < 0) return
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault()
      const next = SCENARIOS[(currentIndex + 1) % SCENARIOS.length]!
      onSelect(next.id)
      document.getElementById(`scenario-option-${next.id}`)?.focus()
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault()
      const prev = SCENARIOS[(currentIndex - 1 + SCENARIOS.length) % SCENARIOS.length]!
      onSelect(prev.id)
      document.getElementById(`scenario-option-${prev.id}`)?.focus()
    }
  }

  return (
    <section aria-labelledby="scenario-browser-heading" className="mt-8 rounded-2xl border border-stone-300 bg-white p-5 sm:p-6">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 id="scenario-browser-heading" className="text-xl font-semibold text-stone-900">
            Scenario browser
          </h2>
          <p className="mt-1 text-xs text-stone-500">
            Choose a seeded scenario. Roster, tick limit, and map rules update together.
          </p>
        </div>
        <span className="rounded-full border border-stone-200 bg-stone-50 px-2.5 py-0.5 text-[11px] font-medium text-stone-600 tabular-nums">
          {SCENARIOS.length} scenarios · {OBSTACLE_COURSE_MAP.width}×{OBSTACLE_COURSE_MAP.height} arena
        </span>
      </div>

      <div
        role="radiogroup"
        aria-label="Scenario choices"
        onKeyDown={handleKeyDown}
        className="mt-3 grid gap-2 md:grid-cols-3"
      >
        {SCENARIOS.map((scenario) => {
          const selected = scenario.id === selectedId
          return (
            <button
              key={scenario.id}
              id={`scenario-option-${scenario.id}`}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={selected ? 0 : -1}
              onClick={() => onSelect(scenario.id)}
              className={`rounded-xl border p-3 text-left transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 ${
                selected
                  ? 'border-teal-800 bg-teal-50/70 shadow-xs'
                  : 'border-stone-200 bg-stone-50 hover:border-stone-300 hover:bg-white'
              }`}
            >
              <span className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-semibold uppercase tracking-wide text-teal-800">
                  {scenario.eyebrow}
                </span>
                {selected && <span className="text-[10px] font-bold text-teal-800">Selected</span>}
              </span>
              <span className="mt-1 block text-sm font-semibold text-stone-900">{scenario.name}</span>
              <span className="mt-1 block text-[11px] leading-relaxed text-stone-600">
                {scenario.description}
              </span>
              <span className="mt-2 flex flex-wrap gap-1.5 text-[10px] text-stone-500">
                <span className="rounded border border-stone-200 bg-white px-1.5 py-0.5 tabular-nums">
                  {scenario.tickLimit === null ? 'Unlimited ticks' : `${scenario.tickLimit} tick limit`}
                </span>
                <span className="rounded border border-stone-200 bg-white px-1.5 py-0.5">
                  {scenario.rosterSource === 'presets' ? 'Preset roster' : 'Course roster'}
                </span>
              </span>
            </button>
          )
        })}
      </div>
    </section>
  )
}
