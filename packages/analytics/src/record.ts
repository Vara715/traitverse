import type {
  Configuration,
  DecisionRecord,
  Event,
  Snapshot,
  WorldObject,
} from '../../schema/src/index'
import type {
  ActionBucket,
  ActionCatalogEntry,
  ActionCategory,
  ActionCategoryCounts,
  AgentActionSummary,
  AgentRunMetrics,
  AgentRunStatus,
  AllianceEdge,
  CreateRunRecordInput,
  Point2D,
  ResourceRunState,
  RunActionMetrics,
  RunAllianceMetrics,
  RunMetrics,
  RunRecord,
  RunStatus,
  StartAssignment,
  TieGroup,
  TrajectoryAgentSample,
  TrajectorySample,
  TrajectorySummaryPoint,
} from './types'
import { safeRatio } from './uncertainty'

type MutableCategoryCounts = { -readonly [K in keyof ActionCategoryCounts]: ActionCategoryCounts[K] }

interface MutableBucket {
  index: number
  startTick: number
  endTick: number
  decisions: number
  selections: number
  nullSelections: number
  resourceActions: number
  moveActions: number
  restActions: number
}

interface MutableAgentAction {
  decisions: number
  selections: number
  nullSelections: number
  counts: Record<string, number>
  categoryCounts: MutableCategoryCounts
}

interface MutableEdge {
  from: string
  to: string
  count: number
  firstTick: number
  lastTick: number
  aboutAgents: number
}

const ACTION_BUCKETS = 10

export function emptyCategoryCounts(): ActionCategoryCounts {
  return {
    move: 0,
    wait: 0,
    rest: 0,
    resource: 0,
    puzzle: 0,
    switch: 0,
    interact: 0,
    other: 0,
  }
}

function mutableCategoryCounts(): MutableCategoryCounts {
  return emptyCategoryCounts() as MutableCategoryCounts
}

function incrementCategory(counts: MutableCategoryCounts, category: ActionCategory): void {
  counts[category] += 1
}

function buildActionCatalog(config: Configuration): {
  readonly catalog: readonly ActionCatalogEntry[]
  readonly categoryById: ReadonlyMap<string, ActionCategory>
  readonly nameById: ReadonlyMap<string, string>
} {
  const boundKinds = new Map<string, Set<string>>()
  for (const object of config.scenario.objects) {
    for (const actionId of object.actionIds) {
      let kinds = boundKinds.get(actionId)
      if (!kinds) {
        kinds = new Set<string>()
        boundKinds.set(actionId, kinds)
      }
      kinds.add(object.kind)
    }
  }
  const categoryById = new Map<string, ActionCategory>()
  const nameById = new Map<string, string>()
  const catalog: ActionCatalogEntry[] = []
  for (const action of config.actions) {
    const kinds = boundKinds.get(action.id)
    let category: ActionCategory
    if (action.handler === 'move') category = 'move'
    else if (action.handler === 'wait') category = 'wait'
    else if (action.handler === 'rest') category = 'rest'
    else if (kinds?.has('resource')) category = 'resource'
    else if (kinds?.has('puzzle')) category = 'puzzle'
    else if (kinds?.has('switch') || kinds?.has('gate')) category = 'switch'
    else if (action.handler === 'interact') category = 'interact'
    else category = 'other'
    categoryById.set(action.id, category)
    nameById.set(action.id, action.name)
    catalog.push({ id: action.id, name: action.name, handler: action.handler, category })
  }
  return { catalog, categoryById, nameById }
}

function fallbackAssignments(config: Configuration): StartAssignment[] {
  const characterById = new Map(config.characters.map(character => [character.id, character]))
  const assignments: StartAssignment[] = []
  for (let index = 0; index < config.scenario.starts.length; index += 1) {
    const start = config.scenario.starts[index]
    if (!start) continue
    const character = characterById.get(start.templateId)
    if (!character) continue
    assignments.push({
      templateId: character.id,
      agentId: `agent:${character.id}`,
      name: character.name,
      color: character.color,
      startIndex: index,
      slot: index,
      baselineStartIndex: index,
      baselineTemplateId: character.id,
      position: { x: start.position.x, y: start.position.y },
    })
  }
  return assignments
}

function distanceToGoals(point: Point2D, goals: readonly WorldObject[], config: Configuration): number {
  if (goals.length === 0) {
    return Math.abs(config.scenario.width - point.x)
  }
  let best = Number.POSITIVE_INFINITY
  for (const goal of goals) {
    const minX = goal.position.x
    const maxX = goal.position.x + goal.width
    const minY = goal.position.y
    const maxY = goal.position.y + goal.height
    const dx = point.x < minX ? minX - point.x : point.x > maxX ? point.x - maxX : 0
    const dy = point.y < minY ? minY - point.y : point.y > maxY ? point.y - maxY : 0
    const distance = Math.hypot(dx, dy)
    if (distance < best) best = distance
  }
  return best
}

function snapshotAgentSample(agent: Snapshot['agents'][number]): TrajectoryAgentSample {
  const status = agent.result.status === 'finished' ? 'finished' : agent.result.status === 'dnf' ? 'dnf' : 'active'
  return {
    agentId: agent.id,
    x: agent.position.x,
    y: agent.position.y,
    energy: agent.energy,
    status,
  }
}

function makeMean(values: readonly number[]): number | null {
  if (values.length === 0) return null
  let sum = 0
  for (const value of values) sum += value
  return sum / values.length
}

function makeMin(values: readonly number[]): number | null {
  if (values.length === 0) return null
  let min = values[0]!
  for (const value of values) if (value < min) min = value
  return min
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

export function createRunRecord(input: CreateRunRecordInput): RunRecord {
  const config = input.config
  const events = input.events ?? []
  const finalSnapshot = input.finalSnapshot ?? null
  const startAssignments =
    input.startAssignments && input.startAssignments.length > 0
      ? input.startAssignments
      : fallbackAssignments(config)
  const assignmentByAgent = new Map(startAssignments.map(assignment => [assignment.agentId, assignment]))
  const { catalog, categoryById } = buildActionCatalog(config)
  const goals = config.scenario.objects.filter(object => object.kind === 'goal' && object.active)

  let maxEventTick = 0
  const eventCounts: Record<string, number> = {}
  let endedEvent: Extract<Event, { type: 'ended' }> | null = null
  const firstGoalByAgent = new Map<string, number>()
  let firstGoalTick: number | null = null
  let lastGoalTick: number | null = null
  const decisionEntries: { readonly tick: number; readonly decision: DecisionRecord }[] = []

  for (const event of events) {
    eventCounts[event.type] = (eventCounts[event.type] ?? 0) + 1
    if (event.tick > maxEventTick) maxEventTick = event.tick
    if (event.type === 'ended') {
      endedEvent = event
    } else if (event.type === 'goalCrossed') {
      const previous = firstGoalByAgent.get(event.agentId)
      if (previous === undefined || event.tick < previous) firstGoalByAgent.set(event.agentId, event.tick)
      if (firstGoalTick === null || event.tick < firstGoalTick) firstGoalTick = event.tick
      if (lastGoalTick === null || event.tick > lastGoalTick) lastGoalTick = event.tick
    } else if (event.type === 'decision') {
      decisionEntries.push({ tick: event.tick, decision: event.decision })
    }
  }

  const rawTrajectory = input.trajectory ?? []
  let maxTrajectoryTick = 0
  for (const sample of rawTrajectory) {
    if (sample.tick > maxTrajectoryTick) maxTrajectoryTick = sample.tick
  }

  const derivedEnded = endedEvent !== null || finalSnapshot?.status === 'ended'
  const endReason = input.endReason ?? endedEvent?.reason ?? null
  let status: RunStatus
  if (input.status !== undefined) {
    status = input.status
  } else if (derivedEnded) {
    const snapshotAgents = finalSnapshot?.agents ?? []
    const allFinished =
      endReason === 'completed' ||
      (endReason === null &&
        snapshotAgents.length > 0 &&
        snapshotAgents.every(agent => agent.result.status === 'finished'))
    status = allFinished ? 'completed' : 'incomplete'
  } else {
    status = 'incomplete'
  }

  const ticksSimulated = Math.max(
    0,
    Math.floor(
      input.ticksSimulated ??
        Math.max(finalSnapshot?.tick ?? 0, input.terminalTick ?? 0, maxEventTick, maxTrajectoryTick),
    ),
  )
  const started =
    input.started ??
    (ticksSimulated > 0 ||
      events.length > 0 ||
      (finalSnapshot !== null && (finalSnapshot.tick > 0 || finalSnapshot.status === 'ended')))
  const terminal = status === 'completed' || status === 'incomplete'
  const terminalTick = terminal
    ? Math.max(0, Math.floor(input.terminalTick ?? endedEvent?.tick ?? finalSnapshot?.tick ?? ticksSimulated))
    : null
  const partial = !terminal && (started || ticksSimulated > 0)
  const cancelledAtTick =
    status === 'cancelled' ? (input.cancelledAtTick ?? (started ? ticksSimulated : null)) : null
  const durationMs = Math.max(
    0,
    input.durationMs ??
      (input.startedAtMs !== null && input.startedAtMs !== undefined && input.finishedAtMs !== null && input.finishedAtMs !== undefined
        ? input.finishedAtMs - input.startedAtMs
        : 0),
  )

  const snapshotAgents = new Map<string, Snapshot['agents'][number]>()
  if (finalSnapshot) {
    for (const agent of finalSnapshot.agents) snapshotAgents.set(agent.id, agent)
  }
  const snapshotObjects = new Map<string, Snapshot['objects'][number]>()
  if (finalSnapshot) {
    for (const object of finalSnapshot.objects) snapshotObjects.set(object.id, object)
  }

  const finishTicks = new Map<string, number>()
  const initialDistances = new Map<string, number>()
  for (const character of config.characters) {
    const agentId = `agent:${character.id}`
    const assignment = assignmentByAgent.get(agentId)
    const startPosition = assignment?.position ?? { x: 0, y: 0 }
    initialDistances.set(agentId, distanceToGoals(startPosition, goals, config))
    const crossing = firstGoalByAgent.get(agentId)
    const snapshotAgent = snapshotAgents.get(agentId)
    const snapshotFinish =
      snapshotAgent?.result.status === 'finished' ? snapshotAgent.result.finishTick : null
    const finishTick = crossing ?? snapshotFinish
    if (finishTick !== undefined && finishTick !== null) finishTicks.set(agentId, finishTick)
  }

  const agentStatuses = new Map<string, AgentRunStatus>()
  for (const character of config.characters) {
    const agentId = `agent:${character.id}`
    const finishTick = finishTicks.get(agentId)
    const snapshotAgent = snapshotAgents.get(agentId)
    let agentStatus: AgentRunStatus
    if (!started) {
      agentStatus = finishTick !== undefined ? 'finished' : 'notStarted'
    } else if (finishTick !== undefined) {
      agentStatus = 'finished'
    } else if (snapshotAgent?.result.status === 'dnf') {
      agentStatus = 'dnf'
    } else if (snapshotAgent?.result.status === 'active') {
      agentStatus = terminal ? 'dnf' : 'active'
    } else if (terminal) {
      agentStatus = 'dnf'
    } else {
      agentStatus = 'active'
    }
    agentStatuses.set(agentId, agentStatus)
    if (agentStatus === 'finished' && !finishTicks.has(agentId) && terminalTick !== null) {
      finishTicks.set(agentId, terminalTick)
    }
  }

  const finishedEntries = [...finishTicks.entries()].sort((a, b) =>
    a[1] !== b[1] ? a[1] - b[1] : compareStrings(a[0], b[0]),
  )
  const rankByAgent = new Map<string, number>()
  const tiedByAgent = new Map<string, boolean>()
  const tieGroups: TieGroup[] = []
  for (let index = 0; index < finishedEntries.length; ) {
    const entry = finishedEntries[index]!
    let end = index + 1
    while (end < finishedEntries.length && finishedEntries[end]![1] === entry[1]) end += 1
    const group = finishedEntries.slice(index, end)
    const rank = index + 1
    for (const [agentId] of group) {
      rankByAgent.set(agentId, rank)
      tiedByAgent.set(agentId, group.length > 1)
    }
    if (group.length > 1) {
      tieGroups.push({ finishTick: entry[1], agentIds: group.map(([agentId]) => agentId), rank })
    }
    index = end
  }
  const winners = finishedEntries.filter(([agentId]) => rankByAgent.get(agentId) === 1).map(([agentId]) => agentId)

  const rawSamples: TrajectorySample[] = []
  const sortedInput = [...rawTrajectory].sort((a, b) => a.tick - b.tick)
  for (const sample of sortedInput) {
    rawSamples.push({ tick: sample.tick, agents: sample.agents.map(agent => ({ ...agent })) })
  }
  if (started && (rawSamples.length === 0 || rawSamples[0]!.tick > 0)) {
    const tickZeroAgents: TrajectoryAgentSample[] = []
    for (const character of config.characters) {
      const agentId = `agent:${character.id}`
      const assignment = assignmentByAgent.get(agentId)
      tickZeroAgents.push({
        agentId,
        x: assignment?.position.x ?? 0,
        y: assignment?.position.y ?? 0,
        energy: 1,
        status: agentStatuses.get(agentId) === 'finished' && (finishTicks.get(agentId) ?? 1) <= 0 ? 'finished' : 'active',
      })
    }
    rawSamples.unshift({ tick: 0, agents: tickZeroAgents })
  }
  if (started && finalSnapshot) {
    const finalSample: TrajectorySample = {
      tick: finalSnapshot.tick,
      agents: finalSnapshot.agents.map(snapshotAgentSample),
    }
    const last = rawSamples[rawSamples.length - 1]
    if (!last || last.tick < finalSample.tick) {
      rawSamples.push(finalSample)
    } else if (last.tick === finalSample.tick) {
      rawSamples[rawSamples.length - 1] = finalSample
    }
  }
  rawSamples.sort((a, b) => a.tick - b.tick)
  const samples = rawSamples
  const totalCharacters = config.characters.length

  const progressAt = (sample: TrajectorySample, agent: TrajectoryAgentSample): number => {
    if (agent.status === 'finished') return 1
    const finishTick = finishTicks.get(agent.agentId)
    if (finishTick !== undefined && sample.tick >= finishTick) return 1
    const initial = initialDistances.get(agent.agentId) ?? 0
    if (initial <= 1e-9) return 0
    const current = distanceToGoals({ x: agent.x, y: agent.y }, goals, config)
    return Math.min(1, Math.max(0, (initial - current) / initial))
  }

  interface TrajectoryAccumulator {
    firstTick: number | null
    lastTick: number | null
    prevProgress: number
    progressArea: number
    prevX: number | null
    prevY: number | null
    distance: number
    firstEnergy: number | null
    lastEnergy: number | null
    energySum: number
    energyCount: number
    energyMin: number | null
    lastProgress: number | null
  }
  const accumulators = new Map<string, TrajectoryAccumulator>()
  for (const character of config.characters) {
    accumulators.set(`agent:${character.id}`, {
      firstTick: null,
      lastTick: null,
      prevProgress: 0,
      progressArea: 0,
      prevX: null,
      prevY: null,
      distance: 0,
      firstEnergy: null,
      lastEnergy: null,
      energySum: 0,
      energyCount: 0,
      energyMin: null,
      lastProgress: null,
    })
  }

  const trajectorySummary: TrajectorySummaryPoint[] = []
  for (const sample of samples) {
    const presentAgentIds = new Set<string>()
    const progressValues: number[] = []
    const energyValues: number[] = []
    let finishedCount = 0
    let activeCount = 0
    for (const agent of sample.agents) {
      const acc = accumulators.get(agent.agentId)
      if (!acc) continue
      presentAgentIds.add(agent.agentId)
      const progress = progressAt(sample, agent)
      progressValues.push(progress)
      energyValues.push(agent.energy)
      if (agent.status === 'finished') finishedCount += 1
      else if (agent.status === 'active') activeCount += 1
      if (acc.firstTick === null) acc.firstTick = sample.tick
      if (acc.lastTick !== null) {
        const deltaTick = Math.max(0, sample.tick - acc.lastTick)
        acc.progressArea += ((acc.prevProgress + progress) / 2) * deltaTick
      }
      if (acc.prevX !== null && acc.prevY !== null) {
        acc.distance += Math.hypot(agent.x - acc.prevX, agent.y - acc.prevY)
      }
      acc.prevX = agent.x
      acc.prevY = agent.y
      acc.lastTick = sample.tick
      acc.prevProgress = progress
      acc.lastProgress = progress
      if (acc.firstEnergy === null) acc.firstEnergy = agent.energy
      acc.lastEnergy = agent.energy
      acc.energySum += agent.energy
      acc.energyCount += 1
      if (acc.energyMin === null || agent.energy < acc.energyMin) acc.energyMin = agent.energy
    }
    trajectorySummary.push({
      tick: sample.tick,
      progressMean: makeMean(progressValues),
      energyMean: makeMean(energyValues),
      finishedShare: totalCharacters > 0 ? finishedCount / totalCharacters : 0,
      activeShare: totalCharacters > 0 ? activeCount / totalCharacters : 0,
    })
    void presentAgentIds
  }

  const actionByAgent = new Map<string, MutableAgentAction>()
  for (const character of config.characters) {
    actionByAgent.set(`agent:${character.id}`, {
      decisions: 0,
      selections: 0,
      nullSelections: 0,
      counts: Object.fromEntries(catalog.map(entry => [entry.id, 0])),
      categoryCounts: mutableCategoryCounts(),
    })
  }
  const actionCounts: Record<string, number> = Object.fromEntries(catalog.map(entry => [entry.id, 0]))
  const categoryCounts = mutableCategoryCounts()
  let totalDecisions = 0
  let totalSelections = 0
  let totalNullSelections = 0
  let resourceActions = 0
  let moveActions = 0
  let restActions = 0
  let waitActions = 0
  let switchActions = 0
  let puzzleActions = 0
  let interactActions = 0
  let otherActions = 0
  let alternativeEvaluations = 0
  let feasibleAlternatives = 0
  let selectedUtilitySum = 0
  let selectedUtilityN = 0
  let socialUtilitySum = 0
  let positiveSocialSelections = 0
  let reportObservations = 0
  const givenByAgent: Record<string, number> = {}
  const receivedByAgent: Record<string, number> = {}
  for (const character of config.characters) {
    givenByAgent[`agent:${character.id}`] = 0
    receivedByAgent[`agent:${character.id}`] = 0
  }
  const edgeMap = new Map<string, MutableEdge>()

  const bucketDuration = Math.max(1, terminalTick ?? ticksSimulated ?? maxEventTick ?? 1)
  const buckets: MutableBucket[] = []
  for (let index = 0; index < ACTION_BUCKETS; index += 1) {
    buckets.push({
      index,
      startTick: Math.floor((bucketDuration * index) / ACTION_BUCKETS),
      endTick: Math.floor((bucketDuration * (index + 1)) / ACTION_BUCKETS),
      decisions: 0,
      selections: 0,
      nullSelections: 0,
      resourceActions: 0,
      moveActions: 0,
      restActions: 0,
    })
  }
  const bucketAt = (tick: number): MutableBucket => {
    const clamped = Math.min(bucketDuration, Math.max(0, tick))
    const index =
      clamped >= bucketDuration ? ACTION_BUCKETS - 1 : Math.min(ACTION_BUCKETS - 1, Math.floor((clamped / bucketDuration) * ACTION_BUCKETS))
    return buckets[index]!
  }

  for (const entry of decisionEntries) {
    const decision = entry.decision
    const bucket = bucketAt(entry.tick)
    let agentAcc = actionByAgent.get(decision.agentId)
    if (!agentAcc) {
      agentAcc = {
        decisions: 0,
        selections: 0,
        nullSelections: 0,
        counts: Object.fromEntries(catalog.map(catalogEntry => [catalogEntry.id, 0])),
        categoryCounts: mutableCategoryCounts(),
      }
      actionByAgent.set(decision.agentId, agentAcc)
    }
    totalDecisions += 1
    bucket.decisions += 1
    agentAcc.decisions += 1
    alternativeEvaluations += decision.alternatives.length
    for (const alternative of decision.alternatives) {
      if (alternative.feasible) feasibleAlternatives += 1
    }

    if (decision.selected === null) {
      totalNullSelections += 1
      bucket.nullSelections += 1
      agentAcc.nullSelections += 1
    } else {
      const selectedId = decision.selected
      const category = categoryById.get(selectedId) ?? 'other'
      totalSelections += 1
      bucket.selections += 1
      agentAcc.selections += 1
      actionCounts[selectedId] = (actionCounts[selectedId] ?? 0) + 1
      agentAcc.counts[selectedId] = (agentAcc.counts[selectedId] ?? 0) + 1
      incrementCategory(categoryCounts, category)
      incrementCategory(agentAcc.categoryCounts, category)
      if (category === 'resource') {
        resourceActions += 1
        bucket.resourceActions += 1
      } else if (category === 'move') {
        moveActions += 1
        bucket.moveActions += 1
      } else if (category === 'rest') {
        restActions += 1
        bucket.restActions += 1
      } else if (category === 'wait') waitActions += 1
      else if (category === 'switch') switchActions += 1
      else if (category === 'puzzle') puzzleActions += 1
      else if (category === 'interact') interactActions += 1
      else otherActions += 1

      const selected = decision.alternatives.find(
        alternative => alternative.feasible && alternative.actionId === selectedId,
      )
      if (selected && selected.feasible) {
        selectedUtilitySum += selected.utility
        selectedUtilityN += 1
        socialUtilitySum += selected.factors.social
        if (selected.factors.social > 0) positiveSocialSelections += 1
      }
    }

    for (const observation of decision.observations) {
      if (observation.source.type !== 'report') continue
      reportObservations += 1
      const from = observation.source.from
      const to = decision.agentId
      givenByAgent[from] = (givenByAgent[from] ?? 0) + 1
      receivedByAgent[to] = (receivedByAgent[to] ?? 0) + 1
      if (from === to) continue
      const key = `${from}\u0000${to}`
      const existing = edgeMap.get(key)
      if (existing) {
        existing.count += 1
        if (entry.tick < existing.firstTick) existing.firstTick = entry.tick
        if (entry.tick > existing.lastTick) existing.lastTick = entry.tick
        if (observation.subject.startsWith('agent:')) existing.aboutAgents += 1
      } else {
        edgeMap.set(key, {
          from,
          to,
          count: 1,
          firstTick: entry.tick,
          lastTick: entry.tick,
          aboutAgents: observation.subject.startsWith('agent:') ? 1 : 0,
        })
      }
    }
  }

  const actionEdges: AllianceEdge[] = [...edgeMap.values()]
    .map(edge => ({ ...edge }))
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : compareStrings(a.from, b.from) || compareStrings(a.to, b.to)))
  const unorderedPairs = new Set<string>()
  for (const edge of actionEdges) {
    unorderedPairs.add([edge.from, edge.to].sort(compareStrings).join('|'))
  }
  const allianceMetrics: RunAllianceMetrics = {
    reportObservations,
    edges: actionEdges,
    receivedByAgent,
    givenByAgent,
    uniquePairs: unorderedPairs.size,
  }

  const agentMetrics: AgentRunMetrics[] = []
  for (const character of config.characters) {
    const agentId = `agent:${character.id}`
    const assignment = assignmentByAgent.get(agentId)
    const acc = accumulators.get(agentId)
    const actionAcc = actionByAgent.get(agentId)
    const energyFinal = acc?.lastEnergy ?? null
    const energyDelta =
      acc && acc.firstEnergy !== null && acc.lastEnergy !== null ? acc.lastEnergy - acc.firstEnergy : null
    const span = acc && acc.firstTick !== null && acc.lastTick !== null ? acc.lastTick - acc.firstTick : 0
    const progressArea = acc && acc.firstTick !== null ? (span > 0 ? acc.progressArea / span : 0) : null
    const agentStatus = agentStatuses.get(agentId) ?? 'notStarted'
    const finishTick = finishTicks.get(agentId) ?? null
    const finishRecord = finishTicks.get(agentId)
    agentMetrics.push({
      agentId,
      templateId: character.id,
      name: character.name,
      color: character.color,
      startIndex: assignment?.startIndex ?? 0,
      status: agentStatus,
      finishTick: agentStatus === 'finished' ? (finishTick ?? finishRecord ?? null) : null,
      rank: rankByAgent.get(agentId) ?? null,
      tied: tiedByAgent.get(agentId) ?? false,
      energyFinal,
      energyMin: acc?.energyMin ?? null,
      energyMean: acc && acc.energyCount > 0 ? acc.energySum / acc.energyCount : null,
      energyDelta,
      progressFinal: acc?.lastProgress ?? null,
      progressArea,
      distanceTraveled: acc && acc.firstTick !== null ? acc.distance : null,
      decisions: actionAcc?.decisions ?? 0,
      selections: actionAcc?.selections ?? 0,
      nullSelections: actionAcc?.nullSelections ?? 0,
      actionCounts: actionAcc?.counts ?? {},
      categoryCounts: actionAcc?.categoryCounts ?? emptyCategoryCounts(),
      resourceActions: actionAcc?.categoryCounts.resource ?? 0,
    })
  }

  const byAgent: AgentActionSummary[] = agentMetrics.map(agent => ({
    agentId: agent.agentId,
    decisions: agent.decisions,
    selections: agent.selections,
    nullSelections: agent.nullSelections,
    counts: agent.actionCounts,
    categoryCounts: agent.categoryCounts,
  }))

  const actionMetrics: RunActionMetrics = {
    decisions: totalDecisions,
    selections: totalSelections,
    nullSelections: totalNullSelections,
    selectionRate: safeRatio(totalSelections, totalDecisions),
    catalog,
    counts: actionCounts,
    categoryCounts,
    byAgent,
    resourceActions,
    moveActions,
    restActions,
    waitActions,
    switchActions,
    puzzleActions,
    interactActions,
    otherActions,
    alternativeEvaluations,
    feasibleAlternatives,
    selectedUtilitySum,
    selectedUtilityMean: selectedUtilityN > 0 ? selectedUtilitySum / selectedUtilityN : null,
    socialUtilitySum,
    positiveSocialSelections,
    reportObservations,
  }

  const resources: ResourceRunState[] = []
  for (const object of config.scenario.objects) {
    if (object.kind !== 'resource') continue
    let activeFinal: boolean | null = null
    let observed = false
    if (started && finalSnapshot) {
      const snapshotObject = snapshotObjects.get(`object:${object.id}`)
      if (snapshotObject) {
        activeFinal = snapshotObject.active
        observed = true
      }
    }
    resources.push({
      id: object.id,
      activeInitial: object.active,
      activeFinal,
      consumed: observed ? object.active && activeFinal === false : null,
      observed,
    })
  }
  const resourcesConsumed = resources.filter(resource => resource.consumed === true).length
  const resourcesObserved = resources.filter(resource => resource.observed).length

  const finishedCount = agentMetrics.filter(agent => agent.status === 'finished').length
  const dnfCount = agentMetrics.filter(agent => agent.status === 'dnf').length
  const activeCount = agentMetrics.filter(agent => agent.status === 'active').length
  const notStartedCount = agentMetrics.filter(agent => agent.status === 'notStarted').length

  const progressFinalValues = agentMetrics
    .map(agent => agent.progressFinal)
    .filter((value): value is number => value !== null)
  const progressAreaValues = agentMetrics
    .map(agent => agent.progressArea)
    .filter((value): value is number => value !== null)
  const energyFinalValues = agentMetrics
    .map(agent => agent.energyFinal)
    .filter((value): value is number => value !== null)
  const energyMinValues = agentMetrics
    .map(agent => agent.energyMin)
    .filter((value): value is number => value !== null)
  const energyDeltaValues = agentMetrics
    .map(agent => agent.energyDelta)
    .filter((value): value is number => value !== null)

  const metrics: RunMetrics = {
    progressFinalMean: makeMean(progressFinalValues),
    progressFinalMin: makeMin(progressFinalValues),
    progressAreaMean: makeMean(progressAreaValues),
    energyFinalMean: makeMean(energyFinalValues),
    energyFinalMin: makeMin(energyFinalValues),
    energyMinAcrossAgents: makeMin(energyMinValues),
    energyDeltaMean: makeMean(energyDeltaValues),
    totalEnergyDelta: energyDeltaValues.length > 0 ? energyDeltaValues.reduce((sum, value) => sum + value, 0) : null,
    finishRate: totalCharacters > 0 ? finishedCount / totalCharacters : 0,
    resourcesTotal: resources.length,
    resourcesConsumed,
    resourcesObserved,
  }

  const outputBuckets: ActionBucket[] = buckets.map(bucket => ({ ...bucket }))
  const finishTicksRecord: Record<string, number | null> = {}
  const rankRecord: Record<string, number | null> = {}
  for (const character of config.characters) {
    const agentId = `agent:${character.id}`
    finishTicksRecord[agentId] = finishTicks.get(agentId) ?? null
    rankRecord[agentId] = rankByAgent.get(agentId) ?? null
  }

  return {
    id: input.recordId ?? input.runId,
    runId: input.runId,
    index: input.index ?? null,
    seed: input.seed,
    rotation: input.rotation,
    scenario: {
      id: config.scenario.id,
      name: config.scenario.name,
      tickLimit: config.scenario.tickLimit,
    },
    status,
    endReason,
    started,
    terminal,
    partial,
    completed: status === 'completed',
    incomplete: status === 'incomplete',
    cancelled: status === 'cancelled',
    failed: status === 'failed',
    error: input.error ?? null,
    ticksSimulated,
    terminalTick,
    durationMs,
    startedAtMs: input.startedAtMs ?? null,
    finishedAtMs: input.finishedAtMs ?? null,
    cancelledAtTick,
    startAssignments,
    agents: agentMetrics,
    winners,
    topTie: winners.length > 1,
    tieGroups,
    finishedCount,
    dnfCount,
    activeCount,
    notStartedCount,
    rankByAgent: rankRecord,
    finishTicks: finishTicksRecord,
    actionCatalog: catalog,
    actionCounts,
    categoryCounts,
    actions: actionMetrics,
    alliances: allianceMetrics,
    resources,
    actionBuckets: outputBuckets,
    trajectory: trajectorySummary,
    metrics,
    eventCounts,
    firstGoalTick,
    lastGoalTick,
    createdAtMs: input.createdAtMs ?? Date.now(),
  }
}

export const buildRunRecord = createRunRecord
