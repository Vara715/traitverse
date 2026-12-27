// A local appearance preference only. These IDs never enter the run configuration.
import type { SimulationTelemetry } from '../worker/index'
import type { RunSummary } from '../arena/deriveViewModel'

export const medals = [
  { id: 'finish', title: 'Trailblazer', goal: 'See an agent finish an objective.', color: '#087e69' },
  { id: 'photo', title: 'In Sync', goal: 'Record a tie for the fastest finish.', color: '#ae5906' },
  { id: 'alliance', title: 'Diplomat', goal: 'End a run with an active alliance.', color: '#6e55c6' },
  { id: 'practice', title: 'Apprentice', goal: 'Witness an increase in a practiced capability.', color: '#0868ab' },
  { id: 'emergence', title: 'Shapeshifter', goal: 'See a new trait emerge during a run.', color: '#ba3667' },
] as const
export type MedalId = typeof medals[number]['id']
export interface Collection {
  readonly version: 1
  readonly enabled: boolean
  readonly unlocked: readonly MedalId[]
  readonly equipped: MedalId | null
}

const key = 'traitverse:collection:1'
export const emptyCollection: Collection = { version: 1, enabled: true, unlocked: [], equipped: null }

export function parseCollection(raw: string | null): Collection {
  if (!raw || raw.length > 2048) return emptyCollection
  try {
    const data: unknown = JSON.parse(raw)
    if (!data || typeof data !== 'object' || !('version' in data) || data.version !== 1 ||
        !('enabled' in data) || typeof data.enabled !== 'boolean' ||
        !('unlocked' in data) || !Array.isArray(data.unlocked)) return emptyCollection
    const ids: readonly unknown[] = data.unlocked
    const unlocked = medals.filter(medal => ids.includes(medal.id)).map(medal => medal.id)
    const equipped = 'equipped' in data ? unlocked.find(id => id === data.equipped) ?? null : null
    return { version: 1, enabled: data.enabled, unlocked, equipped }
  } catch {
    return emptyCollection
  }
}

export function loadCollection(): Collection {
  try {
    return parseCollection(localStorage.getItem(key))
  } catch {
    return emptyCollection
  }
}

export function saveCollection(collection: Collection): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(collection))
    return true
  } catch {
    return false
  }
}

export function earnedMedals(summary: RunSummary, telemetry: SimulationTelemetry | null): MedalId[] {
  if (!summary.ended) return []
  const earned: MedalId[] = []
  if (summary.finishedCount > 0) earned.push('finish')
  if (summary.rows.some(row => row.rank === 1 && row.tied)) earned.push('photo')
  if (telemetry && telemetry.tick === summary.terminalTick) {
    const learning = Object.values(telemetry.learningByAgent)
    if (telemetry.socialSummary.activeAlliances.length > 0) earned.push('alliance')
    if (learning.some(record => record.practice.totalGain > 0)) earned.push('practice')
    if (learning.some(record => record.emergence.totalActivations > 0)) earned.push('emergence')
  }
  return earned
}

export function unlock(collection: Collection, earned: readonly MedalId[]): Collection {
  if (!collection.enabled) return collection
  const unlocked = [...new Set([...collection.unlocked, ...earned])]
  return unlocked.length === collection.unlocked.length ? collection : { ...collection, unlocked }
}
