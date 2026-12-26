import type { RendererMetadata } from '@traitverse/renderer/index'
import type { CompositorActionOverlay } from '@traitverse/renderer/capture/index'
import type { AgentId, DecisionRecord, Snapshot } from '@traitverse/schema/index'
import { formatSimTime } from '../app/courseCatalog'

function stripPrefix(id: string, prefix: string): string {
  return id.startsWith(prefix) ? id.slice(prefix.length) : id
}

function humanizeId(id: string): string {
  const cleaned = stripPrefix(id, 'action:').replace(/[_-]+/g, ' ').trim()
  if (!cleaned) return 'Action'
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1)
}

function dominantFactor(decision: DecisionRecord | null): string | null {
  if (!decision || decision.selected === null) return null
  const chosen = decision.alternatives.find(
    (alt) => alt.feasible && alt.actionId === decision.selected,
  )
  if (!chosen || !chosen.feasible) return null

  const entries: readonly (readonly [string, number])[] = [
    ['progress', chosen.factors.progress],
    ['personality', chosen.factors.personality],
    ['learned', chosen.factors.learned],
    ['social', chosen.factors.social],
    ['information', chosen.factors.information],
    ['cost', chosen.factors.cost],
    ['uncertainty', chosen.factors.uncertainty],
  ]
  let bestLabel = ''
  let bestMag = 0
  for (const [label, value] of entries) {
    const mag = Math.abs(value)
    if (mag > bestMag) {
      bestMag = mag
      bestLabel = label
    }
  }
  if (!bestLabel || bestMag < 0.01) return null
  return `Driven by ${bestLabel} (u=${chosen.utility.toFixed(2)})`
}

function characterInfo(
  metadata: RendererMetadata,
  agentId: AgentId,
): { readonly name: string; readonly color: string } {
  const raw = stripPrefix(agentId, 'agent:')
  const meta = metadata.characters.find((entry) => entry.id === raw)
  return {
    name: meta?.name ?? raw,
    color: meta?.color ?? '#0f766e',
  }
}

export function deriveStatusLabel(options: {
  readonly sourceKind: 'live' | 'replay'
  readonly tick: number
  readonly throughTick?: number | null | undefined
  readonly paused: boolean
}): string {
  const time = formatSimTime(options.tick)
  if (options.sourceKind === 'replay') {
    const total = options.throughTick !== null && options.throughTick !== undefined
      ? ` / ${options.throughTick}`
      : ''
    const stateTag = options.paused ? 'REPLAY PAUSED' : 'REPLAY'
    return `${stateTag} · t=${options.tick}${total} · ${time}`
  }
  const stateTag = options.paused ? 'PAUSED' : 'LIVE'
  return `${stateTag} · t=${options.tick} · ${time}`
}

export function deriveActionOverlay(
  snapshot: Snapshot | null,
  metadata: RendererMetadata,
  selectedAgentId: AgentId | null,
  actionNames?: ReadonlyMap<string, string> | null,
): CompositorActionOverlay | null {
  if (!snapshot) return null

  const selected = selectedAgentId
    ? snapshot.agents.find((agent) => agent.id === selectedAgentId) ?? null
    : null

  if (selected) {
    const info = characterInfo(metadata, selected.id)
    const energyPct = Math.round(Math.max(0, Math.min(1, selected.energy)) * 100)
    if (selected.result.status === 'finished') {
      return {
        title: info.name,
        actionLabel: `Finished at tick ${selected.result.finishTick}`,
        detail: `${formatSimTime(selected.result.finishTick)} · ${energyPct}% energy remaining`,
        accentColor: info.color,
        energy: selected.energy,
        statusTag: 'Finished',
      }
    }
    if (selected.result.status === 'dnf') {
      return {
        title: info.name,
        actionLabel: 'Did not finish (DNF)',
        detail: `Last position (${selected.position.x.toFixed(1)}, ${selected.position.y.toFixed(1)})`,
        accentColor: info.color,
        energy: selected.energy,
        statusTag: 'DNF',
      }
    }

    const decision = selected.lastDecision
    const selectedActionId = decision?.selected ?? null
    const resolvedAction = selectedActionId
      ? (actionNames?.get(selectedActionId) ?? humanizeId(selectedActionId))
      : null
    const factorDetail = dominantFactor(decision)
    const obsCount = decision?.observations.length ?? 0

    return {
      title: info.name,
      actionLabel: resolvedAction ?? 'Navigating course',
      detail:
        factorDetail ??
        `Position (${selected.position.x.toFixed(1)}, ${selected.position.y.toFixed(1)}) · ${obsCount} obs`,
      accentColor: info.color,
      energy: selected.energy,
      statusTag: 'Active',
    }
  }

  // No agent selected: surface concise overview of the live/replayed action.
  const active = snapshot.agents.filter((agent) => agent.result.status === 'active')
  const finished = snapshot.agents.filter((agent) => agent.result.status === 'finished')
  const dnf = snapshot.agents.filter((agent) => agent.result.status === 'dnf')

  if (active.length > 0) {
    const leader = active.reduce((best, curr) => (curr.position.x > best.position.x ? curr : best))
    const info = characterInfo(metadata, leader.id)
    const actionId = leader.lastDecision?.selected ?? null
    const leaderAction = actionId
      ? (actionNames?.get(actionId) ?? humanizeId(actionId))
      : 'advancing'
    const counts = [
      `${active.length} active`,
      finished.length > 0 ? `${finished.length} finished` : null,
      dnf.length > 0 ? `${dnf.length} DNF` : null,
    ].filter(Boolean).join(' · ')

    return {
      title: `Action focus · ${info.name}`,
      actionLabel: leaderAction,
      detail: `${counts} — select an agent to lock vertical framing`,
      accentColor: info.color,
      energy: leader.energy,
      statusTag: 'Auto',
    }
  }

  return {
    title: 'Run complete',
    actionLabel: `${finished.length}/${snapshot.agents.length} finished${dnf.length > 0 ? ` · ${dnf.length} DNF` : ''}`,
    detail: `Tick ${snapshot.tick} (${formatSimTime(snapshot.tick)})`,
    accentColor: '#15803d',
    energy: null,
    statusTag: 'Ended',
  }
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function formatElapsed(ms: number): string {
  const safeMs = Math.max(0, Math.round(ms))
  const totalSeconds = Math.floor(safeMs / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  const tenths = Math.floor((safeMs % 1000) / 100)
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${tenths}`
}
