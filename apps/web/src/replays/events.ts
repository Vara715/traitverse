import type { AgentId, Configuration, Event, Snapshot } from '@traitverse/schema/index'
import { formatSimTime } from '../app/courseCatalog'
import type {
  CheckpointDiff,
  ReplayEventFilters,
  ReplayEventSummary,
  ReplayEventViewItem,
} from './types'

export const DEFAULT_REPLAY_EVENT_FILTERS: ReplayEventFilters = Object.freeze({
  showLifecycle: true,
  showDecisions: false,
  showCommands: true,
  agentId: null,
  minTick: null,
  maxTick: null,
  query: '',
})

function agentDisplayName(agentId: AgentId, config: Configuration | null): string {
  const templateId = agentId.slice('agent:'.length)
  const character = config?.characters.find(entry => entry.id === templateId)
  return character?.name ?? templateId
}

function actionDisplayName(actionId: string, config: Configuration | null): string {
  const action = config?.actions.find(entry => entry.id === actionId)
  return action?.name ?? actionId
}

export function formatReplayEvent(
  event: Event,
  config: Configuration | null,
): ReplayEventViewItem {
  const time = formatSimTime(event.tick)
  const id = `${event.sequence}:${event.type}:${event.tick}`
  switch (event.type) {
    case 'goalCrossed': {
      const name = agentDisplayName(event.agentId, config)
      return {
        id,
        type: event.type,
        tick: event.tick,
        sequence: event.sequence,
        time,
        agentId: event.agentId,
        title: `${name} crossed ${event.objectiveId}`,
        detail: `Goal recorded at tick ${event.tick} (${time}).`,
        tone: 'emerald',
      }
    }
    case 'commandApplied': {
      return {
        id,
        type: event.type,
        tick: event.tick,
        sequence: event.sequence,
        time,
        agentId: null,
        title: `Live edit applied (#${event.commandSequence})`,
        detail: `Command sequence ${event.commandSequence} applied at tick ${event.tick}.`,
        tone: 'sky',
      }
    }
    case 'decision': {
      const name = agentDisplayName(event.decision.agentId, config)
      const selected = event.decision.selected
        ? actionDisplayName(event.decision.selected, config)
        : 'none'
      return {
        id,
        type: event.type,
        tick: event.tick,
        sequence: event.sequence,
        time,
        agentId: event.decision.agentId,
        title: `${name} chose ${selected}`,
        detail: `${event.decision.observations.length} observation(s), ${event.decision.alternatives.length} option(s) evaluated.`,
        tone: 'neutral',
      }
    }
    case 'ended': {
      return {
        id,
        type: event.type,
        tick: event.tick,
        sequence: event.sequence,
        time,
        agentId: null,
        title: `Run ended (${event.reason})`,
        detail: `Terminal event recorded at tick ${event.tick} (${time}).`,
        tone: event.reason === 'completed' ? 'emerald' : 'amber',
      }
    }
  }
}

export function filterReplayEvents(
  events: readonly Event[],
  filters: ReplayEventFilters,
  config: Configuration | null = null,
): readonly ReplayEventViewItem[] {
  const query = filters.query.trim().toLowerCase()
  const items: ReplayEventViewItem[] = []
  for (const event of events) {
    if ((event.type === 'goalCrossed' || event.type === 'ended') && !filters.showLifecycle) continue
    if (event.type === 'decision' && !filters.showDecisions) continue
    if (event.type === 'commandApplied' && !filters.showCommands) continue
    if (filters.minTick !== null && event.tick < filters.minTick) continue
    if (filters.maxTick !== null && event.tick > filters.maxTick) continue
    const eventAgent = event.type === 'goalCrossed'
      ? event.agentId
      : event.type === 'decision'
        ? event.decision.agentId
        : null
    if (filters.agentId !== null && eventAgent !== filters.agentId) continue
    const view = formatReplayEvent(event, config)
    if (query && !`${view.title} ${view.detail} ${view.type}`.toLowerCase().includes(query)) continue
    items.push(view)
  }
  return items
}

export function summarizeReplayEvents(events: readonly Event[]): ReplayEventSummary {
  let goalCrossed = 0
  let decisions = 0
  let commandApplied = 0
  let ended = 0
  const finishTicks: { agentId: AgentId; tick: number; objectiveId: string }[] = []
  const commandTicks: number[] = []
  for (const event of events) {
    switch (event.type) {
      case 'goalCrossed':
        goalCrossed++
        finishTicks.push({ agentId: event.agentId, tick: event.tick, objectiveId: event.objectiveId })
        break
      case 'decision':
        decisions++
        break
      case 'commandApplied':
        commandApplied++
        if (!commandTicks.includes(event.tick)) commandTicks.push(event.tick)
        break
      case 'ended':
        ended++
        break
    }
  }
  return { total: events.length, goalCrossed, decisions, commandApplied, ended, finishTicks, commandTicks }
}

export function inspectCheckpointDiff(before: Snapshot, after: Snapshot): CheckpointDiff {
  const beforeObjects = new Set(before.objects.map(object => object.id))
  const afterObjects = new Set(after.objects.map(object => object.id))
  const objectsAdded = after.objects
    .map(object => object.id)
    .filter(id => !beforeObjects.has(id))
  const objectsRemoved = before.objects
    .map(object => object.id)
    .filter(id => !afterObjects.has(id))
  const beforeFinished = new Set(
    before.agents.filter(agent => agent.result.status === 'finished').map(agent => agent.id),
  )
  const agentsFinished = after.agents
    .filter(agent => agent.result.status === 'finished' && !beforeFinished.has(agent.id))
    .map(agent => agent.id)
  return {
    fromTick: before.tick,
    toTick: after.tick,
    objectsAdded,
    objectsRemoved,
    agentsFinished,
    statusChanged: before.status !== after.status,
  }
}
