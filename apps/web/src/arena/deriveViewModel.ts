import type {
  ActionDefinition,
  AgentId,
  CharacterTemplate,
  Configuration,
  DecisionRecord,
  Event,
  Predicate,
  Snapshot,
  TraitDefinition,
} from '@traitverse/schema/index'
import {
  PERSONALITY_DIMENSIONS,
  computeEffectiveDimensionsFromTraits,
} from '@traitverse/core/personality/index'
import {
  CAPABILITY_KEYS,
  DEFAULT_CAPABILITY_VALUE,
} from '@traitverse/content/characters/index'
import type {
  CommandRejection,
  SimulationClientState,
  WorkerFailure,
} from '../simulation-client/index'
import { formatSimTime } from '../app/courseCatalog'

export type RunEndReason = 'completed' | 'tickLimit' | 'stopped'

export interface RankingRow {
  readonly agentId: AgentId
  readonly qualifiedKey: string
  readonly name: string
  readonly color: string
  readonly rank: number | null
  readonly tied: boolean
  readonly status: 'active' | 'finished' | 'dnf'
  readonly finishTick: number | null
  readonly finishTime: string | null
  readonly objectiveId: string | null
  readonly objectiveName: string | null
  readonly objectiveNote: string | null
  readonly energy: number | null
  readonly incompleteReason: string | null
}

export interface RunSummary {
  readonly ended: boolean
  readonly endReason: RunEndReason | null
  readonly terminalTick: number | null
  readonly terminalTime: string | null
  readonly isIncomplete: boolean
  readonly incompleteHeadline: string | null
  readonly totalAgents: number
  readonly finishedCount: number
  readonly dnfCount: number
  readonly activeCount: number
  readonly tiedCount: number
  readonly nonFinalObjectiveCrossings: number
  readonly rows: readonly RankingRow[]
}

export interface PlaybackAvailability {
  readonly hasRun: boolean
  readonly canPause: boolean
  readonly canResume: boolean
  readonly canStep: boolean
  readonly canStop: boolean
  readonly canReset: boolean
  readonly hasActiveProgress: boolean
  readonly stepDisabledReason: string | null
  readonly stopDisabledReason: string | null
}

export interface AgentTraitSummary {
  readonly traitId: string
  readonly name: string
  readonly color: string
  readonly intensity: number
  readonly description: string
}

export interface AgentGoalView {
  readonly id: string
  readonly name: string
  readonly condition: string
  readonly completed: boolean
  readonly tick: number | null
  readonly time: string | null
  readonly isFinal: boolean
}

export interface AgentActionView {
  readonly id: string
  readonly name: string
  readonly handler: ActionDefinition['handler']
  readonly durationTicks: number
  readonly energyCost: number
  readonly interruptible: boolean
  readonly status: 'selected' | 'feasible' | 'infeasible' | 'unconsidered'
  readonly utility: number | null
  readonly reason: string | null
}

export interface EffectiveDimensionView {
  readonly key: string
  readonly label: string
  readonly value: number
  readonly baseline: number
  readonly traitDelta: number
}

export interface AgentMemoryView {
  readonly subject: string
  readonly label: string
  readonly subjectKind: 'agent' | 'object'
  readonly position: { readonly x: number; readonly y: number }
  readonly tick: number
  readonly ageTicks: number
  readonly confidence: number
  readonly sourceType: 'sight' | 'report'
  readonly sourceLabel: string
  readonly reportFrom: AgentId | null
  readonly sightings: number
  readonly reports: number
  readonly observationCount: number
}

export interface AgentRelationshipView {
  readonly agentId: AgentId
  readonly name: string
  readonly color: string
  readonly reportsReceived: number
  readonly reportsSent: number
  readonly sightings: number
  readonly latestTick: number | null
  readonly subjects: readonly string[]
  readonly averageReportConfidence: number | null
}

export interface AgentCapabilityRowView {
  readonly key: string
  readonly label: string
  readonly value: number
  readonly baseline: number
  readonly delta: number
}

export interface AgentCapabilityProfile {
  readonly mode: 'equal' | 'configured'
  readonly source: 'setup' | 'default'
  readonly rows: readonly AgentCapabilityRowView[]
}

export interface SelectedAgentView {
  readonly agentId: AgentId
  readonly qualifiedKey: string
  readonly name: string
  readonly color: string
  readonly radius: number
  readonly position: { readonly x: number; readonly y: number }
  readonly energy: number
  readonly result: Snapshot['agents'][number]['result']
  readonly firstGoalCrossing: {
    readonly tick: number
    readonly time: string
    readonly objectiveId: string
    readonly objectiveName: string
  } | null
  readonly configuredTraits: readonly AgentTraitSummary[]
  readonly effectiveDimensions: readonly EffectiveDimensionView[]
  readonly goals: readonly AgentGoalView[]
  readonly actions: readonly AgentActionView[]
  readonly memory: readonly AgentMemoryView[]
  readonly memoryDecisionCount: number
  readonly relationships: readonly AgentRelationshipView[]
  readonly capabilities: AgentCapabilityProfile
  readonly lastDecision: DecisionRecord | null
  readonly unavailableRuntimeFields: readonly { readonly field: string; readonly reason: string }[]
}

const DIMENSION_LABELS: Readonly<Record<string, string>> = {
  persistence: 'Persistence',
  adaptability: 'Adaptability',
  riskTolerance: 'Risk tolerance',
  creativity: 'Creativity',
  planning: 'Planning',
  cooperation: 'Cooperation',
  competitiveness: 'Competitiveness',
  selfControl: 'Self-control',
  curiosity: 'Curiosity',
  learningRate: 'Learning rate',
  emotionalStability: 'Emotional stability',
  resourceEfficiency: 'Resource efficiency',
}

const CAPABILITY_LABELS: Readonly<Record<string, string>> = {
  moveSpeed: 'Move speed',
  maxEnergy: 'Max energy',
  perceptionRange: 'Perception range',
  puzzleProficiency: 'Puzzle proficiency',
  interactionSkill: 'Interaction skill',
  planningCapacity: 'Planning capacity',
  learningCapacity: 'Learning capacity',
  memoryCapacity: 'Memory capacity',
}

type GoalCrossedEvent = Extract<Event, { type: 'goalCrossed' }>
type EndedEvent = Extract<Event, { type: 'ended' }>

interface RunEventIndex {
  readonly endedEvent: EndedEvent | null
  readonly firstCrossingsByAgent: ReadonlyMap<AgentId, GoalCrossedEvent>
  readonly crossingTickByAgentObjective: ReadonlyMap<AgentId, ReadonlyMap<string, number>>
  readonly decisionsByKey: ReadonlyMap<string, DecisionRecord>
  readonly decisionsByAgentTick: ReadonlyMap<AgentId, ReadonlyMap<number, DecisionRecord>>
  readonly sortedDecisionsByAgentCache: Map<AgentId, readonly DecisionRecord[]>
  allDecisionsCache: readonly DecisionRecord[] | null
}

const eventIndexCache = new WeakMap<readonly Event[], RunEventIndex>()

function getEventIndex(events: readonly Event[]): RunEventIndex {
  const cached = eventIndexCache.get(events)
  if (cached) return cached
  let endedEvent: EndedEvent | null = null
  const firstCrossingsByAgent = new Map<AgentId, GoalCrossedEvent>()
  const crossingTickByAgentObjective = new Map<AgentId, Map<string, number>>()
  const decisionsByKey = new Map<string, DecisionRecord>()
  const decisionsByAgentTick = new Map<AgentId, Map<number, DecisionRecord>>()
  for (const event of events) {
    if (event.type === 'ended') {
      endedEvent = event
    } else if (event.type === 'goalCrossed') {
      if (!firstCrossingsByAgent.has(event.agentId)) {
        firstCrossingsByAgent.set(event.agentId, event)
      }
      let crossings = crossingTickByAgentObjective.get(event.agentId)
      if (!crossings) {
        crossings = new Map<string, number>()
        crossingTickByAgentObjective.set(event.agentId, crossings)
      }
      const existing = crossings.get(event.objectiveId)
      if (existing === undefined || event.tick < existing) {
        crossings.set(event.objectiveId, event.tick)
      }
    } else if (event.type === 'decision') {
      const decision = event.decision
      decisionsByKey.set(`${decision.agentId}:${decision.tick}`, decision)
      let decisions = decisionsByAgentTick.get(decision.agentId)
      if (!decisions) {
        decisions = new Map<number, DecisionRecord>()
        decisionsByAgentTick.set(decision.agentId, decisions)
      }
      decisions.set(decision.tick, decision)
    }
  }
  const index: RunEventIndex = {
    endedEvent,
    firstCrossingsByAgent,
    crossingTickByAgentObjective,
    decisionsByKey,
    decisionsByAgentTick,
    sortedDecisionsByAgentCache: new Map<AgentId, readonly DecisionRecord[]>(),
    allDecisionsCache: null,
  }
  eventIndexCache.set(events, index)
  return index
}

/** Share the run summary's event index with the spectator HUD. */
export function getObjectiveCrossings(events: readonly Event[]) {
  return getEventIndex(events).crossingTickByAgentObjective
}

function getCachedSortedAgentDecisions(
  index: RunEventIndex,
  agentId: AgentId,
): readonly DecisionRecord[] {
  const cached = index.sortedDecisionsByAgentCache.get(agentId)
  if (cached) return cached
  const map = index.decisionsByAgentTick.get(agentId)
  const sorted = map ? [...map.values()].sort((a, b) => a.tick - b.tick) : []
  index.sortedDecisionsByAgentCache.set(agentId, sorted)
  return sorted
}

function getCachedAllDecisions(index: RunEventIndex): readonly DecisionRecord[] {
  if (index.allDecisionsCache !== null) return index.allDecisionsCache
  const all = [...index.decisionsByKey.values()]
  index.allDecisionsCache = all
  return all
}

const objectiveDescriptionsCache = new WeakMap<Configuration, ReadonlyMap<string, string>>()

function getObjectiveDescriptions(config: Configuration): ReadonlyMap<string, string> {
  const cached = objectiveDescriptionsCache.get(config)
  if (cached) return cached
  const indexes = buildConfigIndexes(config)
  const descriptions = new Map<string, string>()
  for (const objective of config.scenario.objectives) {
    descriptions.set(objective.id, describePredicate(objective.completeWhen, indexes))
  }
  objectiveDescriptionsCache.set(config, descriptions)
  return descriptions
}

function objectDescription(indexes: ConfigIndexes, objectId: string): string {
  const object = indexes.objectsById.get(objectId)
  return object ? `${objectId} (${object.kind})` : objectId
}

function describePredicate(predicate: Predicate, indexes: ConfigIndexes): string {
  switch (predicate.op) {
    case 'always':
      return 'Always'
    case 'atObject':
      return `Reach ${objectDescription(indexes, predicate.objectId)}`
    case 'objectActive':
      return `${objectDescription(indexes, predicate.objectId)} is ${predicate.value ? 'active' : 'inactive'}`
    case 'compareStat': {
      const signs: Record<string, string> = { lt: '<', lte: '≤', eq: '=', gte: '≥', gt: '>' }
      return `${predicate.stat} ${signs[predicate.cmp] ?? predicate.cmp} ${predicate.value.toFixed(2)}`
    }
    case 'not':
      return `Not (${describePredicate(predicate.child, indexes)})`
    case 'all':
      return predicate.children.map((child) => describePredicate(child, indexes)).join(' and ')
    case 'any':
      return predicate.children.map((child) => describePredicate(child, indexes)).join(' or ')
  }
}

function collectAgentDecisions(
  eventIndex: RunEventIndex,
  agentId: AgentId,
  lastSnapshotDecision: DecisionRecord | null,
): readonly DecisionRecord[] {
  const base = getCachedSortedAgentDecisions(eventIndex, agentId)
  if (!lastSnapshotDecision) return base
  const indexed = eventIndex.decisionsByAgentTick.get(agentId)?.get(lastSnapshotDecision.tick)
  if (indexed === lastSnapshotDecision) return base
  const byTick = new Map(eventIndex.decisionsByAgentTick.get(agentId) ?? [])
  byTick.set(lastSnapshotDecision.tick, lastSnapshotDecision)
  return [...byTick.values()].sort((a, b) => a.tick - b.tick)
}

function collectAllDecisions(
  eventIndex: RunEventIndex,
  snapshot: Snapshot | null,
): readonly DecisionRecord[] {
  const base = getCachedAllDecisions(eventIndex)
  if (!snapshot) return base
  let extra: Map<string, DecisionRecord> | null = null
  for (const agent of snapshot.agents) {
    const decision = agent.lastDecision
    if (!decision) continue
    const key = `${decision.agentId}:${decision.tick}`
    if (eventIndex.decisionsByKey.get(key) === decision) continue
    if (!extra) extra = new Map(eventIndex.decisionsByKey)
    extra.set(key, decision)
  }
  return extra ? [...extra.values()] : base
}

function deriveAgentGoals(
  events: readonly Event[],
  snapshot: Snapshot | null,
  config: Configuration,
  agentId: AgentId,
  indexes: ReturnType<typeof buildConfigIndexes>,
): readonly AgentGoalView[] {
  const crossings = new Map(getEventIndex(events).crossingTickByAgentObjective.get(agentId) ?? [])
  const snapAgent = snapshot?.agents.find((agent) => agent.id === agentId)
  if (
    snapAgent?.result.status === 'finished' &&
    indexes.finalObjectiveId !== null &&
    !crossings.has(indexes.finalObjectiveId)
  ) {
    crossings.set(indexes.finalObjectiveId, snapAgent.result.finishTick)
  }
  const descriptions = getObjectiveDescriptions(config)
  return config.scenario.objectives.map((objective) => {
    const tick = crossings.get(objective.id) ?? null
    return {
      id: objective.id,
      name: objective.name,
      condition: descriptions.get(objective.id) ?? describePredicate(objective.completeWhen, indexes),
      completed: tick !== null,
      tick,
      time: tick !== null ? formatSimTime(tick) : null,
      isFinal: objective.id === indexes.finalObjectiveId,
    }
  })
}

function deriveAgentActions(
  config: Configuration,
  decision: DecisionRecord | null,
): readonly AgentActionView[] {
  const alternatives = new Map(decision?.alternatives.map((alt) => [alt.actionId, alt]) ?? [])
  return config.actions.map((action) => {
    const alt = alternatives.get(action.id)
    if (!alt) {
      return {
        id: action.id,
        name: action.name,
        handler: action.handler,
        durationTicks: action.durationTicks,
        energyCost: action.energyCost,
        interruptible: action.interruptible,
        status: 'unconsidered',
        utility: null,
        reason: null,
      }
    }
    if (!alt.feasible) {
      return {
        id: action.id,
        name: action.name,
        handler: action.handler,
        durationTicks: action.durationTicks,
        energyCost: action.energyCost,
        interruptible: action.interruptible,
        status: 'infeasible',
        utility: null,
        reason: alt.reason,
      }
    }
    return {
      id: action.id,
      name: action.name,
      handler: action.handler,
      durationTicks: action.durationTicks,
      energyCost: action.energyCost,
      interruptible: action.interruptible,
      status: decision?.selected === action.id ? 'selected' : 'feasible',
      utility: alt.utility,
      reason: null,
    }
  })
}

function deriveEffectiveDimensions(
  character: CharacterTemplate,
  config: Configuration,
): readonly EffectiveDimensionView[] {
  try {
    const effective = computeEffectiveDimensionsFromTraits({
      assignments: character.traits,
      catalog: config.traits,
    })
    return PERSONALITY_DIMENSIONS.map((dimension) => ({
      key: dimension,
      label: DIMENSION_LABELS[dimension] ?? dimension,
      value: effective.values[dimension],
      baseline: effective.breakdown[dimension].baseline,
      traitDelta: effective.breakdown[dimension].normalizedModifier,
    }))
  } catch {
    return []
  }
}

function deriveAgentCapabilities(
  rawId: string,
  config: Configuration,
): AgentCapabilityProfile {
  const profiles = config.runtime?.capabilitiesByCharacterId
  const values = profiles?.[rawId]
  const equal = config.characters.every(character => CAPABILITY_KEYS.every(key =>
    (profiles?.[character.id]?.[key] ?? DEFAULT_CAPABILITY_VALUE) === (values?.[key] ?? DEFAULT_CAPABILITY_VALUE)))
  return {
    mode: equal ? 'equal' : 'configured',
    source: values ? 'setup' : 'default',
    rows: CAPABILITY_KEYS.map((key) => {
      const value = values?.[key] ?? DEFAULT_CAPABILITY_VALUE
      const baseline = equal ? value : DEFAULT_CAPABILITY_VALUE
      return {
        key,
        label: CAPABILITY_LABELS[key] ?? key,
        value,
        baseline,
        delta: Number((value - baseline).toFixed(4)),
      }
    }),
  }
}

function deriveAgentMemory(
  currentTick: number,
  indexes: ConfigIndexes,
  decisions: readonly DecisionRecord[],
): readonly AgentMemoryView[] {
  const entries = new Map<string, {
    subject: string
    position: { readonly x: number; readonly y: number }
    tick: number
    confidence: number
    sourceType: 'sight' | 'report'
    reportFrom: AgentId | null
    sightings: number
    reports: number
    observationCount: number
  }>()
  for (const decision of decisions) {
    for (const observation of decision.observations) {
      const sourceType = observation.source.type
      const reportFrom = observation.source.type === 'report' ? observation.source.from : null
      const existing = entries.get(observation.subject)
      if (!existing) {
        entries.set(observation.subject, {
          subject: observation.subject,
          position: { x: observation.position.x, y: observation.position.y },
          tick: observation.tick,
          confidence: observation.confidence,
          sourceType,
          reportFrom,
          sightings: sourceType === 'sight' ? 1 : 0,
          reports: sourceType === 'report' ? 1 : 0,
          observationCount: 1,
        })
        continue
      }
      existing.sightings += sourceType === 'sight' ? 1 : 0
      existing.reports += sourceType === 'report' ? 1 : 0
      existing.observationCount += 1
      if (
        observation.tick > existing.tick ||
        (observation.tick === existing.tick && observation.confidence > existing.confidence)
      ) {
        existing.position = { x: observation.position.x, y: observation.position.y }
        existing.tick = observation.tick
        existing.confidence = observation.confidence
        existing.sourceType = sourceType
        existing.reportFrom = reportFrom
      }
    }
  }
  return [...entries.values()]
    .sort((a, b) => b.tick - a.tick || compareIds(a.subject, b.subject))
    .map((entry) => {
      const subjectKind = entry.subject.startsWith('agent:') ? 'agent' : 'object'
      const baseLabel = formatSubjectLabelWithIndex(entry.subject, indexes)
      const object = subjectKind === 'object'
        ? indexes.objectsById.get(stripObjectPrefix(entry.subject))
        : undefined
      const sourceLabel = entry.sourceType === 'report' && entry.reportFrom
        ? `Report from ${formatSubjectLabelWithIndex(entry.reportFrom, indexes)}`
        : 'Direct sight'
      return {
        subject: entry.subject,
        label: object ? `${baseLabel} (${object.kind})` : baseLabel,
        subjectKind,
        position: entry.position,
        tick: entry.tick,
        ageTicks: Math.max(0, currentTick - entry.tick),
        confidence: entry.confidence,
        sourceType: entry.sourceType,
        sourceLabel,
        reportFrom: entry.reportFrom,
        sightings: entry.sightings,
        reports: entry.reports,
        observationCount: entry.observationCount,
      }
    })
}

function deriveAgentRelationships(
  config: Configuration,
  indexes: ConfigIndexes,
  agentId: AgentId,
  rawId: string,
  decisions: readonly DecisionRecord[],
  allDecisions: readonly DecisionRecord[],
): readonly AgentRelationshipView[] {
  const received = new Map<string, { count: number; latestTick: number; confidenceSum: number; subjects: Set<string> }>()
  const sent = new Map<string, { count: number; latestTick: number; subjects: Set<string> }>()
  const sightings = new Map<string, { count: number; latestTick: number }>()

  for (const decision of decisions) {
    for (const observation of decision.observations) {
      if (observation.source.type === 'report') {
        const from = observation.source.from
        let entry = received.get(from)
        if (!entry) {
          entry = { count: 0, latestTick: 0, confidenceSum: 0, subjects: new Set<string>() }
          received.set(from, entry)
        }
        entry.count += 1
        entry.confidenceSum += observation.confidence
        entry.latestTick = Math.max(entry.latestTick, observation.tick)
        entry.subjects.add(formatSubjectLabelWithIndex(observation.subject, indexes))
      }
      if (
        observation.subject.startsWith('agent:') &&
        observation.subject !== agentId &&
        observation.source.type === 'sight'
      ) {
        const target = stripAgentPrefix(observation.subject)
        const existing = sightings.get(target)
        if (!existing) sightings.set(target, { count: 1, latestTick: observation.tick })
        else {
          existing.count += 1
          existing.latestTick = Math.max(existing.latestTick, observation.tick)
        }
      }
    }
  }
  for (const decision of allDecisions) {
    if (decision.agentId === agentId) continue
    const target = stripAgentPrefix(decision.agentId)
    for (const observation of decision.observations) {
      if (observation.source.type === 'report' && observation.source.from === agentId) {
        let entry = sent.get(target)
        if (!entry) {
          entry = { count: 0, latestTick: 0, subjects: new Set<string>() }
          sent.set(target, entry)
        }
        entry.count += 1
        entry.latestTick = Math.max(entry.latestTick, observation.tick)
        entry.subjects.add(formatSubjectLabelWithIndex(observation.subject, indexes))
      }
    }
  }

  return config.characters
    .filter((character) => character.id !== rawId)
    .map((character) => {
      const otherId = `agent:${character.id}` as AgentId
      const receivedEntry = received.get(otherId)
      const sentEntry = sent.get(character.id)
      const sightEntry = sightings.get(character.id)
      const latestTick = Math.max(
        receivedEntry?.latestTick ?? 0,
        sentEntry?.latestTick ?? 0,
        sightEntry?.latestTick ?? 0,
      )
      const subjects = new Set<string>([
        ...(receivedEntry?.subjects ?? []),
        ...(sentEntry?.subjects ?? []),
      ])
      return {
        agentId: otherId,
        name: character.name,
        color: character.color,
        reportsReceived: receivedEntry?.count ?? 0,
        reportsSent: sentEntry?.count ?? 0,
        sightings: sightEntry?.count ?? 0,
        latestTick: latestTick > 0 ? latestTick : null,
        subjects: [...subjects].sort(),
        averageReportConfidence: receivedEntry && receivedEntry.count > 0
          ? receivedEntry.confidenceSum / receivedEntry.count
          : null,
      }
    })
}

export interface EventFeedFilters {
  readonly showLifecycle: boolean
  readonly showDecisions: boolean
  readonly showErrors: boolean
}

export interface EventFeedItem {
  readonly id: string
  readonly kind: 'goalCrossed' | 'ended' | 'commandApplied' | 'decision' | 'rejection' | 'error'
  readonly tick: number
  readonly time: string
  readonly sequence: number | null
  readonly agentId: AgentId | null
  readonly title: string
  readonly detail: string
  readonly tone: 'emerald' | 'amber' | 'sky' | 'slate' | 'rose'
}

export const UNAVAILABLE_RUNTIME_FIELDS: readonly { readonly field: string; readonly reason: string }[] = [
  {
    field: 'Morale, focus, confidence',
    reason: 'Kept private inside core; Snapshot V1 only exposes energy.',
  },
  {
    field: 'Private belief grid & full memory',
    reason: 'Only observations recorded inside exposed decision records are shown in Agent memory.',
  },
  {
    field: 'Live trait drift & learned weights',
    reason: 'Runtime trait changes are not exposed in Snapshot V1; computed effective dimensions use configured traits only.',
  },
  {
    field: 'Trust scores & private alliances',
    reason: 'Relationship rows here summarize recorded reports. The final character report uses separate social telemetry.',
  },
] as const

export function stripAgentPrefix(agentId: string): string {
  return agentId.startsWith('agent:') ? agentId.slice('agent:'.length) : agentId
}

export function stripObjectPrefix(objectId: string): string {
  return objectId.startsWith('object:') ? objectId.slice('object:'.length) : objectId
}

export interface ConfigIndexes {
  readonly characters: ReadonlyMap<string, CharacterTemplate>
  readonly objectsById: ReadonlyMap<string, Configuration['scenario']['objects'][number]>
  readonly traits: ReadonlyMap<string, TraitDefinition>
  readonly actionNames: ReadonlyMap<string, string>
  readonly objectiveNames: ReadonlyMap<string, string>
  readonly finalObjectiveId: string | null
}

const configIndexesCache = new WeakMap<Configuration, ConfigIndexes>()

export function buildConfigIndexes(config: Configuration): ConfigIndexes {
  const cached = configIndexesCache.get(config)
  if (cached) return cached
  const characters = new Map<string, CharacterTemplate>()
  for (const c of config.characters) characters.set(c.id, c)

  const objectsById = new Map<string, Configuration['scenario']['objects'][number]>()
  for (const o of config.scenario.objects) objectsById.set(o.id, o)

  const traits = new Map<string, TraitDefinition>()
  for (const t of config.traits) traits.set(t.id, t)

  const actionNames = new Map<string, string>()
  for (const a of config.actions) actionNames.set(a.id, a.name)

  const objectiveNames = new Map<string, string>()
  for (const o of config.scenario.objectives) objectiveNames.set(o.id, o.name)

  const explicitFinish = config.scenario.objectives.find((o) => o.id === 'finish')
  const finalObjectiveId = explicitFinish?.id ?? config.scenario.objectives.at(-1)?.id ?? null

  const indexes: ConfigIndexes = { characters, objectsById, traits, actionNames, objectiveNames, finalObjectiveId }
  configIndexesCache.set(config, indexes)
  return indexes
}

function formatSubjectLabelWithIndex(subject: string, indexes: ConfigIndexes): string {
  if (subject.startsWith('agent:')) {
    const rawId = stripAgentPrefix(subject)
    return indexes.characters.get(rawId)?.name ?? rawId
  }
  return stripObjectPrefix(subject)
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function incompleteReasonFor(
  status: 'active' | 'finished' | 'dnf',
  ended: boolean,
  endReason: RunEndReason | null,
): string | null {
  if (status === 'finished') return null
  if (!ended) return 'Still running'
  if (endReason === 'stopped') return 'Stopped early'
  if (endReason === 'tickLimit') return 'Tick limit reached'
  return 'Run ended unfinished'
}

export function deriveRunSummaryFromParts(
  runId: SimulationClientState['runId'],
  tick: number,
  snapshot: Snapshot | null,
  events: readonly Event[],
  config: Configuration,
): RunSummary {
  const indexes = buildConfigIndexes(config)
  const eventIndex = getEventIndex(events)
  const endedEvent = eventIndex.endedEvent
  const crossingByAgent = eventIndex.firstCrossingsByAgent

  const ended = endedEvent !== null || snapshot?.status === 'ended'
  const endReason: RunEndReason | null = endedEvent?.reason ?? null
  const terminalTick = ended ? (endedEvent?.tick ?? snapshot?.tick ?? tick) : null

  const runPrefix = runId ?? 'run:none'
  const agentIds = new Set<AgentId>()
  const snapshotAgents = new Map<AgentId, Snapshot['agents'][number]>()

  if (snapshot) {
    for (const agent of snapshot.agents) {
      agentIds.add(agent.id)
      snapshotAgents.set(agent.id, agent)
    }
  } else {
    for (const character of config.characters) {
      agentIds.add(`agent:${character.id}`)
    }
  }
  for (const agentId of crossingByAgent.keys()) {
    agentIds.add(agentId)
  }

  const draft: {
    agentId: AgentId
    qualifiedKey: string
    name: string
    color: string
    status: 'active' | 'finished' | 'dnf'
    finishTick: number | null
    objectiveId: string | null
    objectiveName: string | null
    objectiveNote: string | null
    energy: number | null
    incompleteReason: string | null
  }[] = []

  let nonFinalObjectiveCrossings = 0

  for (const agentId of agentIds) {
    const rawId = stripAgentPrefix(agentId)
    const character = indexes.characters.get(rawId)
    const snapAgent = snapshotAgents.get(agentId)
    const crossing = crossingByAgent.get(agentId)

    let status: 'active' | 'finished' | 'dnf' = snapAgent?.result.status ?? (ended ? 'dnf' : 'active')
    let finishTick: number | null = null
    let objectiveId: string | null = null
    let objectiveName: string | null = null
    let objectiveNote: string | null = null

    if (crossing) {
      status = 'finished'
      finishTick = crossing.tick
      objectiveId = crossing.objectiveId
      objectiveName = indexes.objectiveNames.get(crossing.objectiveId) ?? crossing.objectiveId
      if (indexes.finalObjectiveId !== null && crossing.objectiveId !== indexes.finalObjectiveId) {
        objectiveNote = `Completed objective "${objectiveName}" (core records first matched objective).`
        nonFinalObjectiveCrossings += 1
      }
    } else if (snapAgent?.result.status === 'finished') {
      status = 'finished'
      finishTick = snapAgent.result.finishTick
      objectiveNote = 'Finish tick recorded in snapshot; crossing event unavailable in feed.'
    } else if (ended && status === 'active') {
      status = 'dnf'
    }

    draft.push({
      agentId,
      qualifiedKey: `${runPrefix}:${agentId}`,
      name: character?.name ?? rawId,
      color: character?.color ?? '#475569',
      status,
      finishTick,
      objectiveId,
      objectiveName,
      objectiveNote,
      energy: snapAgent ? snapAgent.energy : null,
      incompleteReason: incompleteReasonFor(status, ended, endReason),
    })
  }

  const finished = draft
    .filter((entry) => entry.status === 'finished' && entry.finishTick !== null)
    .sort((a, b) => (a.finishTick ?? 0) - (b.finishTick ?? 0) || compareIds(a.agentId, b.agentId))

  const unfinished = draft
    .filter((entry) => entry.status !== 'finished' || entry.finishTick === null)
    .sort((a, b) => compareIds(a.agentId, b.agentId))

  // Competition ranking (1, 1, 3) derived strictly from finishTick.
  const ranks: number[] = []
  const countByRank = new Map<number, number>()
  let currentRank = 0
  for (let i = 0; i < finished.length; i++) {
    const entry = finished[i]!
    const prev = i > 0 ? finished[i - 1] : undefined
    if (i === 0 || !prev || prev.finishTick !== entry.finishTick) {
      currentRank = i + 1
    }
    ranks.push(currentRank)
    countByRank.set(currentRank, (countByRank.get(currentRank) ?? 0) + 1)
  }

  const rows: RankingRow[] = [
    ...finished.map((entry, idx) => {
      const rank = ranks[idx] ?? idx + 1
      const tied = (countByRank.get(rank) ?? 0) > 1
      return {
        ...entry,
        rank,
        tied,
        finishTime: entry.finishTick !== null ? formatSimTime(entry.finishTick) : null,
      }
    }),
    ...unfinished.map((entry) => ({
      ...entry,
      rank: null,
      tied: false,
      finishTime: null,
    })),
  ]

  let finishedCount = 0
  let dnfCount = 0
  let activeCount = 0
  let tiedCount = 0
  for (const row of rows) {
    if (row.status === 'finished') finishedCount += 1
    else if (row.status === 'dnf') dnfCount += 1
    else activeCount += 1
    if (row.tied) tiedCount += 1
  }

  const isIncomplete = ended && (endReason !== 'completed' || dnfCount > 0)
  let incompleteHeadline: string | null = null
  if (ended) {
    if (endReason === 'stopped') {
      incompleteHeadline = 'Run stopped early before all agents finished.'
    } else if (endReason === 'tickLimit') {
      incompleteHeadline = 'Tick limit reached before all agents finished.'
    } else if (dnfCount > 0) {
      incompleteHeadline = 'Run ended with unfinished agents.'
    } else if (endReason === null) {
      incompleteHeadline = 'Run ended; termination event unavailable in current history.'
    }
  }

  return {
    ended,
    endReason,
    terminalTick,
    terminalTime: terminalTick !== null ? formatSimTime(terminalTick) : null,
    isIncomplete,
    incompleteHeadline,
    totalAgents: rows.length,
    finishedCount,
    dnfCount,
    activeCount,
    tiedCount,
    nonFinalObjectiveCrossings,
    rows,
  }
}

export function deriveRunSummary(
  state: SimulationClientState,
  config: Configuration,
): RunSummary {
  return deriveRunSummaryFromParts(state.runId, state.tick, state.snapshot, state.events, config)
}

export interface PlaybackAvailabilityInput {
  readonly runId: SimulationClientState['runId']
  readonly disposed: boolean
  readonly status: SimulationClientState['status']
  readonly snapshotStatus: Snapshot['status'] | null
  readonly paused: boolean
  readonly hasProgressTick: boolean
  readonly hasProgressEvents: boolean
}

export function computePlaybackAvailability(input: PlaybackAvailabilityInput): PlaybackAvailability {
  const hasRun = input.runId !== null && !input.disposed
  const isEnded = input.status === 'ended' || input.snapshotStatus === 'ended'
  const isError = input.status === 'error'
  const isStarting = input.status === 'starting'
  const usable = hasRun && !isEnded && !isError && !isStarting

  const canPause = usable && !input.paused
  const canResume = usable && input.paused
  const canStep = usable && input.paused
  const canStop = usable
  const canReset = hasRun && !isStarting

  const hasActiveProgress =
    hasRun &&
    !isEnded &&
    !isError &&
    (input.hasProgressTick || !input.paused || input.hasProgressEvents)

  let stepDisabledReason: string | null = null
  if (!hasRun) stepDisabledReason = 'No active run'
  else if (isEnded) stepDisabledReason = 'Run has ended'
  else if (isError) stepDisabledReason = 'Worker error active'
  else if (!input.paused) stepDisabledReason = 'Pause before stepping'

  let stopDisabledReason: string | null = null
  if (!hasRun) stopDisabledReason = 'No active run'
  else if (isEnded) stopDisabledReason = 'Run has already ended'
  else if (isError) stopDisabledReason = 'Worker error active'

  return {
    hasRun,
    canPause,
    canResume,
    canStep,
    canStop,
    canReset,
    hasActiveProgress,
    stepDisabledReason,
    stopDisabledReason,
  }
}

export function derivePlaybackAvailability(state: SimulationClientState): PlaybackAvailability {
  return computePlaybackAvailability({
    runId: state.runId,
    disposed: state.disposed,
    status: state.status,
    snapshotStatus: state.snapshot?.status ?? null,
    paused: state.paused,
    hasProgressTick: state.tick > 0,
    hasProgressEvents: state.events.length > 0,
  })
}

interface AgentStaticView {
  readonly configuredTraits: readonly AgentTraitSummary[]
  readonly effectiveDimensions: readonly EffectiveDimensionView[]
  readonly capabilities: AgentCapabilityProfile
}

const agentStaticCache = new WeakMap<Configuration, Map<string, AgentStaticView>>()

function getAgentStaticView(
  config: Configuration,
  indexes: ConfigIndexes,
  rawId: string,
  character: CharacterTemplate | undefined,
): AgentStaticView {
  let cache = agentStaticCache.get(config)
  if (!cache) {
    cache = new Map<string, AgentStaticView>()
    agentStaticCache.set(config, cache)
  }
  const cached = cache.get(rawId)
  if (cached) return cached
  const configuredTraits: AgentTraitSummary[] = character
    ? character.traits.map((entry) => {
        const trait = indexes.traits.get(entry.traitId)
        return {
          traitId: entry.traitId,
          name: trait?.name ?? entry.traitId,
          color: trait?.color ?? '#475569',
          intensity: entry.intensity,
          description: trait?.description ?? '',
        }
      })
    : []
  const view: AgentStaticView = {
    configuredTraits,
    effectiveDimensions: character ? deriveEffectiveDimensions(character, config) : [],
    capabilities: deriveAgentCapabilities(rawId, config),
  }
  cache.set(rawId, view)
  return view
}

export function deriveSelectedAgentFromParts(
  runId: SimulationClientState['runId'],
  tick: number,
  snapshot: Snapshot | null,
  events: readonly Event[],
  config: Configuration,
  agentId: AgentId | null,
): SelectedAgentView | null {
  if (!agentId || !snapshot) return null
  const snapAgent = snapshot.agents.find((agent) => agent.id === agentId)
  if (!snapAgent) return null

  const indexes = buildConfigIndexes(config)
  const eventIndex = getEventIndex(events)
  const rawId = stripAgentPrefix(agentId)
  const character = indexes.characters.get(rawId)
  const firstCrossing = eventIndex.firstCrossingsByAgent.get(agentId) ?? null

  const staticView = getAgentStaticView(config, indexes, rawId, character)
  const { configuredTraits, effectiveDimensions, capabilities } = staticView

  const decisions = collectAgentDecisions(eventIndex, agentId, snapAgent.lastDecision)
  const allDecisions = collectAllDecisions(eventIndex, snapshot)
  const goals = deriveAgentGoals(events, snapshot, config, agentId, indexes)
  const actions = deriveAgentActions(config, snapAgent.lastDecision)
  const memory = deriveAgentMemory(tick, indexes, decisions)
  const relationships = deriveAgentRelationships(config, indexes, agentId, rawId, decisions, allDecisions)

  return {
    agentId,
    qualifiedKey: `${runId ?? 'run:none'}:${agentId}`,
    name: character?.name ?? rawId,
    color: character?.color ?? '#475569',
    radius: snapAgent.radius,
    position: { x: snapAgent.position.x, y: snapAgent.position.y },
    energy: snapAgent.energy,
    result: snapAgent.result,
    firstGoalCrossing: firstCrossing
      ? {
          tick: firstCrossing.tick,
          time: formatSimTime(firstCrossing.tick),
          objectiveId: firstCrossing.objectiveId,
          objectiveName: indexes.objectiveNames.get(firstCrossing.objectiveId) ?? firstCrossing.objectiveId,
        }
      : null,
    configuredTraits,
    effectiveDimensions,
    goals,
    actions,
    memory,
    memoryDecisionCount: decisions.length,
    relationships,
    capabilities,
    lastDecision: snapAgent.lastDecision,
    unavailableRuntimeFields: UNAVAILABLE_RUNTIME_FIELDS,
  }
}

export function deriveSelectedAgent(
  state: SimulationClientState,
  config: Configuration,
  agentId: AgentId | null,
): SelectedAgentView | null {
  return deriveSelectedAgentFromParts(state.runId, state.tick, state.snapshot, state.events, config, agentId)
}

export function formatSubjectLabel(subject: string, config: Configuration): string {
  return formatSubjectLabelWithIndex(subject, buildConfigIndexes(config))
}

function eventToFeedItem(
  event: Event,
  indexes: ReturnType<typeof buildConfigIndexes>,
): EventFeedItem {
  switch (event.type) {
    case 'goalCrossed': {
      const agentName = indexes.characters.get(stripAgentPrefix(event.agentId))?.name ?? stripAgentPrefix(event.agentId)
      const objectiveName = indexes.objectiveNames.get(event.objectiveId) ?? event.objectiveId
      return {
        id: `ev:${event.runId}:${event.sequence}`,
        kind: 'goalCrossed',
        tick: event.tick,
        time: formatSimTime(event.tick),
        sequence: event.sequence,
        agentId: event.agentId,
        title: `${agentName} crossed objective`,
        detail: `${objectiveName} (${event.objectiveId})`,
        tone: 'emerald',
      }
    }
    case 'ended': {
      const label =
        event.reason === 'completed'
          ? 'All agents finished'
          : event.reason === 'stopped'
            ? 'Stopped early by command'
            : 'Reached scenario tick limit'
      return {
        id: `ev:${event.runId}:${event.sequence}`,
        kind: 'ended',
        tick: event.tick,
        time: formatSimTime(event.tick),
        sequence: event.sequence,
        agentId: null,
        title: event.reason === 'completed' ? 'Run completed' : 'Run ended incomplete',
        detail: label,
        tone: event.reason === 'completed' ? 'emerald' : 'amber',
      }
    }
    case 'commandApplied':
      return {
        id: `ev:${event.runId}:${event.sequence}`,
        kind: 'commandApplied',
        tick: event.tick,
        time: formatSimTime(event.tick),
        sequence: event.sequence,
        agentId: null,
        title: 'Command applied',
        detail: `Command sequence #${event.commandSequence} committed.`,
        tone: 'sky',
      }
    case 'decision': {
      const agentName = indexes.characters.get(stripAgentPrefix(event.decision.agentId))?.name
        ?? stripAgentPrefix(event.decision.agentId)
      const actionLabel = event.decision.selected === null
        ? 'No feasible action'
        : (indexes.actionNames.get(event.decision.selected) ?? event.decision.selected)
      return {
        id: `ev:${event.runId}:${event.sequence}`,
        kind: 'decision',
        tick: event.tick,
        time: formatSimTime(event.tick),
        sequence: event.sequence,
        agentId: event.decision.agentId,
        title: `${agentName} decided: ${actionLabel}`,
        detail: `${event.decision.observations.length} observations · ${event.decision.alternatives.length} alternatives`,
        tone: 'slate',
      }
    }
  }
}

function rejectionToFeedItem(rejection: CommandRejection, index: number): EventFeedItem {
  return {
    id: `rej:${rejection.runId}:${rejection.requestId}:${index}`,
    kind: 'rejection',
    tick: rejection.tick,
    time: formatSimTime(rejection.tick),
    sequence: rejection.commandSequence,
    agentId: null,
    title: `Command rejected (${rejection.code})`,
    detail: rejection.message,
    tone: 'rose',
  }
}

function failureToFeedItem(failure: WorkerFailure, index: number): EventFeedItem {
  return {
    id: `err:${failure.runId ?? 'none'}:${failure.receivedAtMs}:${index}`,
    kind: 'error',
    tick: failure.tick ?? 0,
    time: failure.tick !== null ? formatSimTime(failure.tick) : '—',
    sequence: null,
    agentId: null,
    title: failure.source === 'lag' ? 'Scheduler lag reported' : `Worker ${failure.source} error (${failure.code})`,
    detail: failure.message,
    tone: failure.source === 'lag' ? 'amber' : 'rose',
  }
}

export function deriveEventFeedFromLists(
  events: readonly Event[],
  rejections: readonly CommandRejection[],
  errors: readonly WorkerFailure[],
  config: Configuration,
  filters: EventFeedFilters,
  maxItems = 200,
): readonly EventFeedItem[] {
  const indexes = buildConfigIndexes(config)
  const items: EventFeedItem[] = []

  if (filters.showLifecycle || filters.showDecisions) {
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i]
      if (!event) continue
      if (event.type === 'decision' && !filters.showDecisions) continue
      if (event.type !== 'decision' && !filters.showLifecycle) continue
      items.push(eventToFeedItem(event, indexes))
      if (items.length >= maxItems) break
    }
  }

  if (filters.showErrors) {
    for (let i = rejections.length - 1; i >= 0; i--) {
      const rejection = rejections[i]
      if (!rejection) continue
      items.push(rejectionToFeedItem(rejection, i))
    }
    for (let i = errors.length - 1; i >= 0; i--) {
      const failure = errors[i]
      if (!failure) continue
      items.push(failureToFeedItem(failure, i))
    }
  }

  items.sort((a, b) => {
    if (b.tick !== a.tick) return b.tick - a.tick
    const seqA = a.sequence ?? Number.MAX_SAFE_INTEGER
    const seqB = b.sequence ?? Number.MAX_SAFE_INTEGER
    return seqB - seqA
  })

  return items.slice(0, maxItems)
}

export function deriveEventFeed(
  state: SimulationClientState,
  config: Configuration,
  filters: EventFeedFilters,
  maxItems = 200,
): readonly EventFeedItem[] {
  return deriveEventFeedFromLists(state.events, state.rejections, state.errors, config, filters, maxItems)
}
