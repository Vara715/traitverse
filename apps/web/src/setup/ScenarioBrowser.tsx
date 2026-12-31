import { MapPreview } from '../app/MapPreview'
import { formatSimTime } from '../app/courseCatalog'
import { useState } from 'react'
import type { KeyboardEvent } from 'react'
import { PRESET_CHARACTERS } from '@traitverse/content/characters/index'
import {
  CLUE_PUZZLE_MAP,
  getCuratedScenario,
  COOP_GATE_MAP,
  CUSTOM_SANDBOX_MAP,
  CUSTOM_SANDBOX_RULESET,
  DEFAULT_OBSTACLE_SEED,
  LONG_TERM_PROGRESSION_MAP,
  LONG_TERM_PROGRESSION_RULESET,
  MAZE_PUZZLE_MAP,
  MAZE_PUZZLE_RULESET,
  OBSTACLE_COURSE_CONFIGURATION,
  OBSTACLE_COURSE_MAP,
  RESOURCE_COMPETITION_MAP,
  RESOURCE_COMPETITION_RULESET,
  RESOURCE_SURVIVAL_MAP,
  RESOURCE_SURVIVAL_RULESET,
} from '@traitverse/content/catalog/index'
import type { CuratedScenarioId, ScenarioModeId } from '@traitverse/content/catalog/index'
import type { CatalogObjectiveMode } from '@traitverse/content/catalog/types'
import {
  buildShowdownV3Options,
  readShowdownV3Settings,
} from '@traitverse/content/scenarios/showdown/index'
import { SetupRulesPanel } from './SetupRulesPanel'
import type { SetupRulesOverrides } from './SetupRulesPanel'

export type ScenarioId =
  | 'obstacle-course'
  | 'obstacle-endurance'
  | 'preset-lab'
  | 'coop-gate'
  | 'clue-puzzle'
  | 'maze-puzzle'
  | 'resource-survival'
  | 'resource-competition'
  | 'long-term-progression'
  | 'custom-sandbox'

export interface ScenarioDescriptor {
  readonly id: ScenarioId
  readonly name: string
  readonly eyebrow: string
  readonly description: string
  readonly tickLimit: number | null
  readonly defaultSeed: number
  readonly rosterSource: 'course' | 'presets'
  readonly modeId?: ScenarioModeId | undefined
  readonly curatedId?: CuratedScenarioId | undefined
  readonly primaryRankingMode?: CatalogObjectiveMode | undefined
  readonly arenaWidth?: number | undefined
  readonly arenaHeight?: number | undefined
  readonly recoveryEnabled?: boolean | undefined
  readonly longDuration?: boolean | undefined
  readonly teamMode?: boolean | undefined
  readonly unlimitedPolicy?: string | undefined
}

export const SCENARIOS: readonly ScenarioDescriptor[] = [
  {
    id: 'obstacle-course',
    name: OBSTACLE_COURSE_MAP.name,
    eyebrow: 'Mode 1 · Obstacle course',
    description:
      'Six-agent seeded race across north switch-and-gate, center puzzle, and south endurance lanes.',
    tickLimit: OBSTACLE_COURSE_MAP.endConditions.defaultTickLimit,
    defaultSeed: DEFAULT_OBSTACLE_SEED,
    rosterSource: 'course',
    modeId: 'obstacle-course',
    curatedId: 'obstacle-course',
    primaryRankingMode: 'completionOrder',
    arenaWidth: OBSTACLE_COURSE_MAP.width,
    arenaHeight: OBSTACLE_COURSE_MAP.height,
  },
  {
    id: 'coop-gate',
    name: COOP_GATE_MAP.name,
    eyebrow: 'Mode 2 · Team challenge',
    description:
      'Twin pressure plates guard a central gate. Squads exchange messages, form alliances, and hold plates together.',
    tickLimit: COOP_GATE_MAP.endConditions.defaultTickLimit,
    defaultSeed: DEFAULT_OBSTACLE_SEED,
    rosterSource: 'course',
    modeId: 'coop-gate',
    curatedId: 'coop-gate',
    primaryRankingMode: 'teamObjective',
    arenaWidth: COOP_GATE_MAP.width,
    arenaHeight: COOP_GATE_MAP.height,
    teamMode: true,
  },
  {
    id: 'maze-puzzle',
    name: MAZE_PUZZLE_MAP.name,
    eyebrow: 'Mode 3 · Maze & puzzle',
    description:
      'Branching labyrinth with clue discovery, key acquisition, timed inner seal window, and locked vault gate.',
    tickLimit: MAZE_PUZZLE_MAP.endConditions.defaultTickLimit,
    defaultSeed: DEFAULT_OBSTACLE_SEED,
    rosterSource: 'course',
    modeId: 'maze-puzzle',
    curatedId: 'maze-puzzle',
    primaryRankingMode: MAZE_PUZZLE_RULESET.primaryMode,
    arenaWidth: MAZE_PUZZLE_MAP.width,
    arenaHeight: MAZE_PUZZLE_MAP.height,
  },
  {
    id: 'resource-survival',
    name: RESOURCE_SURVIVAL_MAP.name,
    eyebrow: 'Mode 4 · Survival',
    description:
      'Scarce rations, rest shelters, depletion elimination rules, recovery windows, and last-active standings.',
    tickLimit: RESOURCE_SURVIVAL_MAP.endConditions.defaultTickLimit,
    defaultSeed: DEFAULT_OBSTACLE_SEED,
    rosterSource: 'course',
    modeId: 'resource-survival',
    curatedId: 'resource-survival',
    primaryRankingMode: RESOURCE_SURVIVAL_RULESET.primaryMode,
    arenaWidth: RESOURCE_SURVIVAL_MAP.width,
    arenaHeight: RESOURCE_SURVIVAL_MAP.height,
    recoveryEnabled: true,
    longDuration: true,
  },
  {
    id: 'resource-competition',
    name: RESOURCE_COMPETITION_MAP.name,
    eyebrow: 'Mode 5 · Competition',
    description:
      'Contested core supply nodes, timed jackpot node, flank resources, and score rankings that preserve ties.',
    tickLimit: RESOURCE_COMPETITION_MAP.endConditions.defaultTickLimit,
    defaultSeed: DEFAULT_OBSTACLE_SEED,
    rosterSource: 'course',
    modeId: 'resource-competition',
    curatedId: 'resource-competition',
    primaryRankingMode: RESOURCE_COMPETITION_RULESET.primaryMode,
    arenaWidth: RESOURCE_COMPETITION_MAP.width,
    arenaHeight: RESOURCE_COMPETITION_MAP.height,
    teamMode: true,
  },
  {
    id: 'long-term-progression',
    name: LONG_TERM_PROGRESSION_MAP.name,
    eyebrow: 'Mode 6 · Long progression',
    description:
      'Extended 10,800-tick multi-stage circuit with timed progression seals, bounded compaction, and recovery pads.',
    tickLimit: LONG_TERM_PROGRESSION_MAP.endConditions.defaultTickLimit,
    defaultSeed: DEFAULT_OBSTACLE_SEED,
    rosterSource: 'course',
    modeId: 'long-term-progression',
    curatedId: 'long-term-progression',
    primaryRankingMode: LONG_TERM_PROGRESSION_RULESET.primaryMode,
    arenaWidth: LONG_TERM_PROGRESSION_MAP.width,
    arenaHeight: LONG_TERM_PROGRESSION_MAP.height,
    recoveryEnabled: true,
    longDuration: true,
  },
  {
    id: 'custom-sandbox',
    name: CUSTOM_SANDBOX_MAP.name,
    eyebrow: 'Mode 7 · Custom sandbox',
    description:
      'Explicit unlimited-run sandbox with twin plates, timed window, puzzle, supplies, recovery pad, and editable rules.',
    tickLimit: null,
    defaultSeed: DEFAULT_OBSTACLE_SEED,
    rosterSource: 'course',
    modeId: 'custom-sandbox',
    curatedId: 'custom-sandbox',
    primaryRankingMode: CUSTOM_SANDBOX_RULESET.primaryMode,
    arenaWidth: CUSTOM_SANDBOX_MAP.width,
    arenaHeight: CUSTOM_SANDBOX_MAP.height,
    recoveryEnabled: true,
    longDuration: true,
    teamMode: true,
    unlimitedPolicy: 'Runs indefinitely (tickLimit: null, completionCondition: never) with bounded runtime buffers until manually stopped.',
  },
  {
    id: 'clue-puzzle',
    name: CLUE_PUZZLE_MAP.name,
    eyebrow: 'Vault variant',
    description:
      'Compact multi-step vault combining clue inspection, key acquisition, timed seal reading, and clue sharing.',
    tickLimit: CLUE_PUZZLE_MAP.endConditions.defaultTickLimit,
    defaultSeed: DEFAULT_OBSTACLE_SEED,
    rosterSource: 'course',
    modeId: 'maze-puzzle',
    curatedId: 'clue-puzzle',
    primaryRankingMode: 'completionOrder',
    arenaWidth: CLUE_PUZZLE_MAP.width,
    arenaHeight: CLUE_PUZZLE_MAP.height,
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
    modeId: 'obstacle-course',
    curatedId: 'obstacle-course',
    primaryRankingMode: 'progress',
    arenaWidth: OBSTACLE_COURSE_MAP.width,
    arenaHeight: OBSTACLE_COURSE_MAP.height,
    longDuration: true,
    unlimitedPolicy: 'No tick limit; bounded runtime buffers persist until manual stop or all agents finish.',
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
    modeId: 'obstacle-course',
    curatedId: 'obstacle-course',
    primaryRankingMode: 'completionOrder',
    arenaWidth: OBSTACLE_COURSE_MAP.width,
    arenaHeight: OBSTACLE_COURSE_MAP.height,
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
  readonly rulesOverrides?: SetupRulesOverrides | undefined
  readonly onRulesOverridesChange?: ((next: SetupRulesOverrides) => void) | undefined
}

const objectives: Record<CatalogObjectiveMode, string> = {
  completionOrder: 'Reach the finish first',
  progress: 'Advance through the most stages',
  teamObjective: 'Complete the shared gate objective',
  lastActive: 'Stay active the longest',
  score: 'Earn the most objective points',
}

export function ScenarioBrowser({
  selectedId,
  onSelect,
  rulesOverrides,
  onRulesOverridesChange,
}: ScenarioBrowserProps) {
  const [v3Error, setV3Error] = useState<string | null>(null)
  const active = getScenario(selectedId)
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const currentIndex = SCENARIOS.findIndex((scenario) => scenario.id === selectedId)
    if (currentIndex < 0) return
    let target: ScenarioDescriptor | undefined
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      target = SCENARIOS[(currentIndex + 1) % SCENARIOS.length]
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      target = SCENARIOS[(currentIndex - 1 + SCENARIOS.length) % SCENARIOS.length]
    } else if (event.key === 'Home') {
      target = SCENARIOS[0]
    } else if (event.key === 'End') {
      target = SCENARIOS[SCENARIOS.length - 1]
    }
    if (!target) return
    event.preventDefault()
    onSelect(target.id)
    document.getElementById(`scenario-option-${target.id}`)?.focus()
  }

  return (
    <section id="scenarios" tabIndex={-1} aria-labelledby="scenario-browser-heading" className="mt-8 rounded-2xl border border-stone-300 bg-white p-5 sm:p-6">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 id="scenario-browser-heading" className="text-xl font-semibold text-stone-900">
            Scenario Library
          </h2>
          <p className="mt-1 text-xs text-stone-500">
            Choose a map, then tune its rules below. Each preview shows the original layout and default starts.
          </p>
        </div>
        <span className="rounded-full border border-stone-200 bg-stone-50 px-2.5 py-0.5 text-[11px] font-medium text-stone-600 tabular-nums">
          {SCENARIOS.length} scenarios · {active.arenaWidth ?? OBSTACLE_COURSE_MAP.width}×{active.arenaHeight ?? OBSTACLE_COURSE_MAP.height} arena
        </span>
      </div>

      <div
        role="radiogroup"
        aria-label="Scenario choices"
        onKeyDown={handleKeyDown}
        className="mt-3 grid gap-2 md:grid-cols-2 lg:grid-cols-3"
      >
        {SCENARIOS.map((scenario) => {
          const selected = scenario.id === selectedId
          const entry = getCuratedScenario(scenario.curatedId ?? 'obstacle-course')
          const levels = new Set<string>(entry.map.routes.map(route => route.difficulty))
          const difficulty = ['easy', 'medium', 'hard'].filter(level => levels.has(level)).join(' / ')
          const resources = entry.map.objects.filter(o => o.kind === 'resource' && o.active).length
          const mode = scenario.primaryRankingMode ?? entry.ruleset.primaryMode
          return (
            <button
              key={scenario.id}
              id={`scenario-option-${scenario.id}`}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={selected ? 0 : -1}
              onClick={() => onSelect(scenario.id)}
              className={`scenario-card rounded-xl border p-3 text-left transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 ${
                selected
                  ? 'border-teal-800 bg-teal-50/70 shadow-xs'
                  : 'border-stone-200 bg-stone-50 hover:border-stone-300 hover:bg-white'
              }`}
            >
              <MapPreview config={entry.configuration} />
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
              <span className="mt-2 block text-xs font-bold text-teal-900">
                {scenario.id === 'custom-sandbox' ? 'Free play · stop manually' : objectives[mode]}
              </span>
              <span className="mt-1 block text-xs text-stone-600">
                {scenario.teamMode ? 'Teams' : 'Individual'} · Try {entry.map.defaultParticipantCount} players · {resources} supplies
              </span>
              {difficulty && <span className="block text-xs text-stone-600">Routes · {difficulty}</span>}
              <span className="mt-2 flex flex-wrap gap-1.5 text-[11px] text-stone-500">
                <span className="rounded border border-stone-200 bg-white px-1.5 py-0.5 tabular-nums">
                  {scenario.tickLimit === null ? 'Unlimited ticks' : `Up to ${formatSimTime(scenario.tickLimit)} at 1×`}
                </span>
                {scenario.recoveryEnabled && (
                  <span className="rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-emerald-900">
                    Recovery
                  </span>
                )}
                {scenario.longDuration && (
                  <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-amber-900">
                    Bounded long-run
                  </span>
                )}
                <span className="rounded border border-stone-200 bg-white px-1.5 py-0.5">
                  {scenario.rosterSource === 'presets' ? 'Preset roster' : 'Course roster'}
                </span>
              </span>
            </button>
          )
        })}
      </div>

      {active.unlimitedPolicy && (
        <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
          <strong>Unlimited-run policy:</strong> {active.unlimitedPolicy}
        </p>
      )}

      {onRulesOverridesChange && (() => {
        const objects = getCuratedScenario(active.curatedId ?? 'obstacle-course').map.objects
        const v3Settings = readShowdownV3Settings(rulesOverrides?.v3, objects)
        return (
          <SetupRulesPanel
            value={rulesOverrides ?? {}}
            onChange={onRulesOverridesChange}
            defaultMode={active.primaryRankingMode}
            defaultUnlimited={active.tickLimit === null}
            defaultTickLimit={active.tickLimit}
            objects={objects}
            v3={v3Settings}
            v3Error={v3Error}
            onV3Change={patch => {
              try {
                const v3 = buildShowdownV3Options({
                  uncertainty: patch.uncertainty ?? v3Settings.uncertainty,
                  evolution: patch.evolution ?? v3Settings.evolution,
                  worldObjects: patch.worldObjects ?? v3Settings.worldObjects,
                  objects,
                })
                setV3Error(null)
                onRulesOverridesChange({ ...rulesOverrides, v3 })
              } catch (error) {
                setV3Error(error instanceof Error ? error.message : 'Invalid V3 settings.')
              }
            }}
          />
        )
      })()}
    </section>
  )
}
