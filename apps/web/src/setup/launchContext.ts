import { OBSTACLE_COURSE_MAP } from '@traitverse/content/catalog/index'
import type { CatalogObjectiveMode, CatalogTiePolicy } from '@traitverse/content/catalog/types'
import type { ExtensionSocialStrategyId } from '@traitverse/content/catalog/extensions'
import type { CapabilityConfig, CapabilityKey, CapabilityValues } from '@traitverse/content/characters/index'
import type { TraitBudgetMode } from '@traitverse/content/characters/index'
import type { FairnessIndicator, TraitDimensionKey } from './setupModel'

export interface LaunchContext {
  readonly characterIds: readonly string[]
  readonly capabilitiesByCharacterId: Readonly<Record<string, CapabilityValues>>
  readonly capabilityConfig: CapabilityConfig
  readonly capabilityMode: 'equal' | 'configured'
  readonly customTraitIds: readonly string[]
  readonly budgetMode: TraitBudgetMode
  readonly fairness: readonly FairnessIndicator[]
  readonly scenarioName: string
  readonly primaryMode?: CatalogObjectiveMode | undefined
  readonly tiePolicy?: CatalogTiePolicy | undefined
  readonly unlimitedPolicy?: string | null | undefined
  readonly recoveryEnabled?: boolean | undefined
  readonly teamStrategyId?: ExtensionSocialStrategyId | undefined
  readonly longDurationEnabled?: boolean | undefined
  readonly customEmergenceEnabled?: boolean | undefined
}

let lastLaunchContext: LaunchContext | null = null

export function recordLaunchContext(context: LaunchContext): void {
  lastLaunchContext = context
}

export function getLastLaunchContext(): LaunchContext | null {
  return lastLaunchContext
}

/** Return the most recent setup context only when it matches this run's roster. */
export function getLaunchContextForRoster(characterIds: readonly string[]): LaunchContext | null {
  if (!lastLaunchContext) return null
  const expected = [...characterIds].sort().join('|')
  const actual = [...lastLaunchContext.characterIds].sort().join('|')
  return expected === actual ? lastLaunchContext : null
}

export type { CapabilityKey, TraitDimensionKey }
export { OBSTACLE_COURSE_MAP }
