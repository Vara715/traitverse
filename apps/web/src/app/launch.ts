import type { SpeedMultiplier } from '../worker/index'
import { createContext } from 'react'
import { parseConfiguration, type CharacterTemplate, type Configuration, type TraitDefinition } from '@traitverse/schema/index'
import type { TraitBudgetMode } from '@traitverse/content/characters/index'
import { DEFAULT_CUSTOM_EMERGENCE_PACK, SCENARIO_EXTENSIONS_BY_ID, type CuratedScenarioMeta, type CourseRulesetSpec,
  type ScenarioAuthoringExtensions } from '@traitverse/content/catalog/index'
import type { CapabilityEditorState } from '../setup/CapabilitySettingsPanel'
import type { ScenarioId } from '../setup/ScenarioBrowser'
import type { SetupRulesOverrides } from '../setup/SetupRulesPanel'
import type { CourseTemplateSetId } from './courseCatalog'
import { consumeShowdownLaunch } from './showdown/pendingLaunch'
import { buildShowdownFromState, showdownSetupLabel } from './showdown/showdownModel'
import type { PendingShowdownLaunch } from './showdown/pendingLaunch'

export interface ActiveRun {
  readonly initialSpeed?: SpeedMultiplier | undefined
  readonly config: Configuration
  readonly templateSetLabel: string
  readonly autoResume: boolean
}

export interface SetupDraft {
  readonly teamAssignments?: Readonly<Record<string, string>> | undefined
  readonly initialSpeed?: SpeedMultiplier | undefined
  readonly templateSetId: CourseTemplateSetId
  readonly scenarioId: ScenarioId
  readonly characters: readonly CharacterTemplate[]
  readonly customCharacters: readonly CharacterTemplate[]
  readonly selectedCharacterId: string | null
  readonly customTraits: readonly TraitDefinition[]
  readonly rosterCustomized: boolean
  readonly budgetMode: TraitBudgetMode
  readonly randomizeOrder: boolean
  readonly capabilityState: CapabilityEditorState
  readonly seedText: string
  readonly autoResume: boolean
  readonly rules: SetupRulesOverrides | undefined
}

export const SetupContext = createContext<{
  initialScenarioId?: ScenarioId | undefined
  openLab?: (config: Configuration) => void
  launch: (run: ActiveRun, demo?: boolean) => void
  importedTraits: readonly TraitDefinition[]
  draft: SetupDraft | null
  setDraft: (draft: SetupDraft) => void
} | null>(null)

export function withRules(config: Configuration, ruleset?: CourseRulesetSpec, extensions?: ScenarioAuthoringExtensions) {
  if (!ruleset && !extensions) return config
  const pack = DEFAULT_CUSTOM_EMERGENCE_PACK
  const emergence = pack.rules.flatMap(rule => {
    const trait = pack.traits.find(t => t.id === rule.traitId)
    if (!trait || !extensions?.customEmergenceRules.some(r => r.enabled && r.traitId === trait.id)) return []
    const { match, minDistinctCounterparts, decayPerTick, deactivationStepDelta, maxActivationsPerRun, maxDeactivationsPerRun } = rule
    return [{ trait, match, minDistinctCounterparts, decayPerTick, deactivationStepDelta, maxActivationsPerRun, maxDeactivationsPerRun }]
  })
  return parseConfiguration({
    ...config, runtime: {
      version: 1, ...config.runtime, ...(emergence.length ? { emergence } : {}), ...(ruleset ? { ruleset } : {}), ...(extensions ? { extensions } : {}),
    },
  })
}

export function curatedConfig(entry: CuratedScenarioMeta): Configuration {
  if (entry.isLegacyDemo || !entry.isSevenModePrimary || !entry.modeId) return entry.configuration
  return withRules(entry.configuration, entry.ruleset, SCENARIO_EXTENSIONS_BY_ID[entry.modeId])
}

export function withPolicy(config: Configuration, policy: NonNullable<Configuration['runtime']>['policy']) {
  if (!policy || config.runtime?.policy) return config
  return parseConfiguration({ ...config, runtime: { version: 1, ...config.runtime, policy } })
}

export function resolvePendingShowdown(
  launch: (run: ActiveRun, demo?: boolean) => void,
): PendingShowdownLaunch | null {
  const pending = consumeShowdownLaunch()
  if (!pending?.autoLaunch) return pending
  const built = buildShowdownFromState(pending.state)
  if (!built.ok) return pending
  launch({
    config: built.config,
    templateSetLabel: showdownSetupLabel(pending.state),
    autoResume: true,
    initialSpeed: pending.initialSpeed,
  })
  return pending
}
