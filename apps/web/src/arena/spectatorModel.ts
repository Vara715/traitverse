import type { AgentId, Configuration, Event, Snapshot } from '@traitverse/schema/index'
import type { ArenaViewMode, DialogueBubble } from '@traitverse/renderer/index'
import type { SimulationTelemetry } from '../worker/telemetry'
import { readable, traitName } from '../results/story'
import { getObjectiveCrossings } from './deriveViewModel'

export type ArenaDisplayMode = 'game' | 'analysis'

export type AgentMood =
  | 'focused'
  | 'happy'
  | 'tired'
  | 'curious'
  | 'social'
  | 'urgent'
  | 'evolving'
  | 'victory'
  | 'dnf'

export interface AgentEvolutionBadge {
  readonly traitId: string
  readonly traitName: string
  readonly transition: string
  readonly nextIntensity: number
  readonly tick: number
  readonly recent: boolean
}

export interface AgentExpressiveState {
  readonly agentId: AgentId
  readonly name: string
  readonly color: string
  readonly status: 'active' | 'finished' | 'dnf'
  readonly mood: AgentMood
  readonly stateLabel: string
  readonly actionLabel: string
  readonly goalLabel: string | null
  readonly energy: number
  readonly isLowEnergy: boolean
  readonly hasRecentSetback: boolean
  readonly hasRecentDiscovery: boolean
  readonly evolution: AgentEvolutionBadge | null
  readonly progressRatio: number
  readonly progressSource: 'rankings' | 'objectives' | 'position'
  readonly finishTick: number | null
}

export type ObjectKindKey = Snapshot['objects'][number]['kind']

export interface WorldObjectSummaryRow {
  readonly kind: ObjectKindKey
  readonly label: string
  readonly activeLabel: string
  readonly inactiveLabel: string
  readonly activeCount: number
  readonly inactiveCount: number
  readonly total: number
}

export interface RunProgressView {
  readonly tick: number
  readonly tickLimit: number | null
  readonly timeProgressRatio: number | null
  readonly completionRatio: number
  readonly finishedCount: number
  readonly dnfCount: number
  readonly activeCount: number
  readonly totalAgents: number
  readonly objectivesCrossed: number
  readonly totalObjectives: number
}

export interface SpectatorNotification {
  readonly id: string
  readonly tick: number
  readonly tone: 'emerald' | 'amber' | 'indigo' | 'rose' | 'teal'
  readonly kind: 'goal' | 'evolution' | 'alliance' | 'conflict' | 'discovery' | 'setback' | 'ended'
  readonly title: string
  readonly detail: string
  readonly agentId: AgentId | null
  readonly createdAtMs: number
}

export interface DisplayBubble extends DialogueBubble {
  readonly speakerName: string
  readonly speakerColor: string
  readonly recipientName: string | null
  readonly glyph: string
  readonly kindLabel: string
  readonly x: number
  readonly y: number
  readonly radius: number
}

export interface BubbleRect {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

/** Reserve space for a header and three lines without measuring the DOM every tick. */
export function placeSpeechBubble(
  speaker: { x: number; y: number; radius: number },
  viewport: { width: number; height: number; inset: number },
  occupied: readonly BubbleRect[],
): BubbleRect | null {
  const { x, y, radius } = speaker
  const { width, height, inset } = viewport
  const gap = 8
  const boxWidth = Math.min(232, width - 2 * gap)
  const boxHeight = 84
  if (x < 0 || x > width || y < 0 || y > height || boxWidth < 100) return null
  const left = Math.round(Math.max(gap, Math.min(width - gap - boxWidth, x - boxWidth / 2)))
  const above = Math.floor(y - radius - 22 - boxHeight)
  const below = Math.ceil(y + radius + gap)
  const candidates = [above, below, ...occupied.flatMap(box => [
    box.top - boxHeight - gap, box.top + box.height + gap,
  ])]
  for (const top of candidates) {
    if (top < inset || top + boxHeight > height - inset) continue
    if (top < y + radius && top + boxHeight > y - radius) continue
    if (occupied.some(box =>
      left < box.left + box.width + gap && left + boxWidth + gap > box.left &&
      top < box.top + box.height + gap && top + boxHeight + gap > box.top
    )) continue
    return { left, top, width: boxWidth, height: boxHeight }
  }
  return null
}

const RECENT_EVOLUTION_TICKS = 110
const RECENT_EPISODE_TICKS = 90
const MAX_DISPLAY_BUBBLES = 3
const MAX_NOTIFICATIONS = 3
const MAX_SEEN_NOTIFICATIONS = 400

const OBJECT_ORDER: readonly ObjectKindKey[] = [
  'goal',
  'checkpoint',
  'resource',
  'switch',
  'gate',
  'puzzle',
  'rest',
  'wall',
]

const OBJECT_LABELS: Readonly<Record<ObjectKindKey, {
  readonly label: string
  readonly activeLabel: string
  readonly inactiveLabel: string
}>> = {
  goal: { label: 'Goal', activeLabel: 'open', inactiveLabel: 'off' },
  checkpoint: { label: 'Checkpoint', activeLabel: 'active', inactiveLabel: 'idle' },
  resource: { label: 'Resource', activeLabel: 'ready', inactiveLabel: 'taken' },
  switch: { label: 'Switch', activeLabel: 'on', inactiveLabel: 'off' },
  gate: { label: 'Gate', activeLabel: 'closed', inactiveLabel: 'open' },
  puzzle: { label: 'Puzzle', activeLabel: 'active', inactiveLabel: 'solved' },
  rest: { label: 'Rest', activeLabel: 'ready', inactiveLabel: 'idle' },
  wall: { label: 'Wall', activeLabel: 'solid', inactiveLabel: 'clear' },
}

const SPEECH_KIND_META: Readonly<Record<string, { readonly glyph: string; readonly label: string }>> = {
  proposal: { glyph: '🤝', label: 'Proposal' },
  accept: { glyph: '✓', label: 'Accepted' },
  refuse: { glyph: '✕', label: 'Declined' },
  depart: { glyph: '↗', label: 'Departed' },
  clue: { glyph: '✦', label: 'Clue' },
  request: { glyph: '?', label: 'Request' },
  offer: { glyph: '★', label: 'Offer' },
  acknowledge: { glyph: '·', label: 'Reply' },
  syncReady: { glyph: '◎', label: 'Ready' },
  syncComplete: { glyph: '✓', label: 'Synced' },
  syncBroken: { glyph: '!', label: 'Broken sync' },
  expired: { glyph: '⏱', label: 'Expired' },
}

function stripAgent(agentId: string): string {
  return agentId.startsWith('agent:') ? agentId.slice('agent:'.length) : agentId
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(1, value))
}

function actionDisplay(
  config: Configuration,
  actionNames: ReadonlyMap<string, string>,
  actionId: string | null | undefined,
): { readonly label: string; readonly handler: string | null } {
  if (!actionId) return { label: 'Observing', handler: null }
  const def = config.actions.find((a) => a.id === actionId)
  return {
    label: actionNames.get(actionId) ?? def?.name ?? readable(actionId),
    handler: def?.handler ?? null,
  }
}

export function deriveAgentExpressiveStates(input: {
  readonly snapshot: Snapshot | null
  readonly config: Configuration
  readonly actionNames: ReadonlyMap<string, string>
  readonly telemetry: SimulationTelemetry | null
  readonly events: readonly Event[]
  readonly viewMode: ArenaViewMode
  readonly selectedAgentId: AgentId | null
}): readonly AgentExpressiveState[] {
  const { snapshot, config, actionNames, telemetry, events, viewMode, selectedAgentId } = input
  if (!snapshot) return []

  const chars = new Map(config.characters.map((c) => [`agent:${c.id}` as AgentId, c]))
  const objectives = new Map(config.scenario.objectives.map((o) => [o.id, o.name]))
  const totalObjectives = Math.max(1, config.scenario.objectives.length)
  const worldWidth = Math.max(1, config.scenario.width)
  const rankingsById = new Map(telemetry?.rankings?.rankings.map((r) => [r.agentId, r]) ?? [])

  const crossingsByAgent = getObjectiveCrossings(events)

  const recentSpeakers = new Set<AgentId>()
  if (telemetry) {
    for (const bubble of telemetry.activeBubbles) {
      if (snapshot.tick >= bubble.tick && snapshot.tick < bubble.expiresAtTick) {
        recentSpeakers.add(bubble.speakerId)
      }
    }
  }

  const agents =
    viewMode === 'knowledge'
      ? snapshot.agents.filter((a) => a.id === selectedAgentId)
      : snapshot.agents

  return agents.map((agent) => {
    const meta = chars.get(agent.id)
    const name = meta?.name ?? stripAgent(agent.id)
    const color = meta?.color ?? '#0f766e'
    const learning = telemetry?.learningByAgent[agent.id] ?? null
    const planning = telemetry?.planningByAgent[agent.id] ?? null
    const rankRow = rankingsById.get(agent.id) ?? null
    const actionId = agent.lastDecision?.selected ?? null
    const action = actionDisplay(config, actionNames, actionId)
    const goalLabel = planning?.goalId
      ? (objectives.get(planning.goalId) ?? readable(planning.goalId))
      : null

    let evolution: AgentEvolutionBadge | null = null
    const latestEvo = learning?.emergence.provenance.at(-1)
    if (latestEvo) {
      evolution = {
        traitId: latestEvo.traitId,
        traitName: traitName(config, latestEvo.traitId),
        transition: latestEvo.transition === 'steppedDown' ? 'weakened' : latestEvo.transition,
        nextIntensity: latestEvo.nextIntensity,
        tick: latestEvo.tick,
        recent: snapshot.tick - latestEvo.tick <= RECENT_EVOLUTION_TICKS && snapshot.tick >= latestEvo.tick,
      }
    }

    let hasRecentSetback = false
    let hasRecentDiscovery = false
    if (learning) {
      const episodes = learning.episodicMemory.episodes
      for (let i = episodes.length - 1; i >= Math.max(0, episodes.length - 10); i -= 1) {
        const ep = episodes[i]
        if (!ep) continue
        const age = snapshot.tick - ep.tick
        if (age < 0 || age > RECENT_EPISODE_TICKS) continue
        if (ep.kind === 'setback') hasRecentSetback = true
        if (ep.kind === 'discovery') hasRecentDiscovery = true
      }
    }

    const isLowEnergy = agent.energy <= 0.25
    const crossedCount = crossingsByAgent.get(agent.id)?.size ?? 0

    let progressRatio = 0
    let progressSource: AgentExpressiveState['progressSource'] = 'position'
    if (agent.result.status === 'finished') {
      progressRatio = 1
      progressSource = rankRow ? 'rankings' : 'objectives'
    } else if (rankRow && Number.isFinite(rankRow.progress)) {
      progressRatio = clamp01(rankRow.progress)
      progressSource = 'rankings'
    } else if (crossedCount > 0) {
      progressRatio = clamp01(crossedCount / totalObjectives)
      progressSource = 'objectives'
    } else {
      progressRatio = clamp01(agent.position.x / worldWidth)
      progressSource = 'position'
    }

    let mood: AgentMood = 'focused'
    let stateLabel = action.label
    if (agent.result.status === 'finished') {
      mood = 'victory'
      stateLabel = 'Finished'
    } else if (agent.result.status === 'dnf') {
      mood = 'dnf'
      stateLabel = 'Did not finish'
    } else if (evolution?.recent) {
      mood = 'evolving'
      stateLabel = `${evolution.traitName} ${evolution.transition}`
    } else if (hasRecentSetback) {
      mood = 'urgent'
      stateLabel = 'Recovering'
    } else if (isLowEnergy) {
      mood = 'tired'
      stateLabel = action.handler === 'rest' ? 'Resting' : 'Low energy'
    } else if (recentSpeakers.has(agent.id)) {
      mood = 'social'
      stateLabel = 'Coordinating'
    } else if (action.handler === 'rest') {
      mood = 'tired'
      stateLabel = 'Resting'
    } else if (hasRecentDiscovery || action.handler === 'explore') {
      mood = 'curious'
      stateLabel = action.handler === 'explore' ? 'Exploring' : 'Discovery!'
    } else if (action.handler === 'interact') {
      mood = 'happy'
      stateLabel = action.label
    } else if (action.handler === 'replan') {
      mood = 'urgent'
      stateLabel = 'Replanning'
    }

    return {
      agentId: agent.id,
      name,
      color,
      status: agent.result.status,
      mood,
      stateLabel,
      actionLabel: action.label,
      goalLabel,
      energy: clamp01(agent.energy),
      isLowEnergy,
      hasRecentSetback,
      hasRecentDiscovery,
      evolution,
      progressRatio,
      progressSource,
      finishTick: agent.result.status === 'finished' ? agent.result.finishTick : null,
    }
  })
}

export function deriveWorldObjectSummary(
  snapshot: Snapshot | null,
  config: Configuration,
  viewMode: ArenaViewMode,
  selectedAgentId: AgentId | null,
): readonly WorldObjectSummaryRow[] {
  let objects = snapshot?.objects ?? config.scenario.objects.map((obj) => ({
    id: `object:${obj.id}` as const,
    kind: obj.kind,
    position: obj.position,
    width: obj.width,
    height: obj.height,
    active: obj.active,
  }))

  // Never reveal unobserved world object mutations in Agent Knowledge view.
  if (viewMode === 'knowledge' && snapshot) {
    const selected = selectedAgentId
      ? snapshot.agents.find((a) => a.id === selectedAgentId) ?? null
      : null
    const seen = new Set<string>()
    if (selected?.lastDecision) {
      for (const obs of selected.lastDecision.observations) {
        if (obs.source.type === 'sight' && obs.subject.startsWith('object:')) {
          seen.add(obs.subject)
        }
      }
    }
    objects = objects.filter((o) => seen.has(o.id))
  }

  const counts = new Map<ObjectKindKey, { active: number; inactive: number }>()
  for (const obj of objects) {
    const existing = counts.get(obj.kind) ?? { active: 0, inactive: 0 }
    if (obj.active) existing.active += 1
    else existing.inactive += 1
    counts.set(obj.kind, existing)
  }

  const rows: WorldObjectSummaryRow[] = []
  for (const kind of OBJECT_ORDER) {
    const c = counts.get(kind)
    if (!c || c.active + c.inactive === 0) continue
    const meta = OBJECT_LABELS[kind]
    rows.push({
      kind,
      label: meta.label,
      activeLabel: meta.activeLabel,
      inactiveLabel: meta.inactiveLabel,
      activeCount: c.active,
      inactiveCount: c.inactive,
      total: c.active + c.inactive,
    })
  }
  return rows
}

export function deriveRunProgress(input: {
  readonly tick: number
  readonly tickLimit: number | null
  readonly finishedCount: number
  readonly dnfCount: number
  readonly activeCount: number
  readonly totalAgents: number
  readonly events: readonly Event[]
  readonly config: Configuration
}): RunProgressView {
  const { tick, tickLimit, finishedCount, dnfCount, activeCount, totalAgents, events, config } = input
  const timeProgressRatio =
    tickLimit !== null && tickLimit > 0 ? clamp01(tick / tickLimit) : null
  const completionRatio =
    totalAgents > 0 ? clamp01(finishedCount / totalAgents) : 0
  const crossedObjectives = new Set<string>()
  for (const crossings of getObjectiveCrossings(events).values()) {
    for (const objectiveId of crossings.keys()) crossedObjectives.add(objectiveId)
  }
  return {
    tick,
    tickLimit,
    timeProgressRatio,
    completionRatio,
    finishedCount,
    dnfCount,
    activeCount,
    totalAgents,
    objectivesCrossed: crossedObjectives.size,
    totalObjectives: config.scenario.objectives.length,
  }
}

export function selectDisplayBubbles(input: {
  readonly bubbles: readonly DialogueBubble[]
  readonly snapshot: Snapshot | null
  readonly config: Configuration
  readonly viewMode: ArenaViewMode
  readonly selectedAgentId: AgentId | null
  readonly maxBubbles?: number | undefined
}): readonly DisplayBubble[] {
  const { bubbles, snapshot, config, viewMode, selectedAgentId } = input
  const maxBubbles = input.maxBubbles ?? MAX_DISPLAY_BUBBLES
  if (!snapshot || bubbles.length === 0 || maxBubbles <= 0) return []

  const chars = new Map(config.characters.map((c) => [`agent:${c.id}` as AgentId, c]))
  const agentMap = new Map(snapshot.agents.map((a) => [a.id, a]))

  // Keep only the latest active bubble per speaker, respecting knowledge mode privacy.
  const latestBySpeaker = new Map<AgentId, DialogueBubble>()
  for (const bubble of bubbles) {
    if (snapshot.tick < bubble.tick || snapshot.tick >= bubble.expiresAtTick) continue
    if (viewMode === 'knowledge' && bubble.speakerId !== selectedAgentId) continue
    const prev = latestBySpeaker.get(bubble.speakerId)
    if (!prev || bubble.tick >= prev.tick) latestBySpeaker.set(bubble.speakerId, bubble)
  }

  const prioritized = [...latestBySpeaker.values()].sort((a, b) => {
    const aSelected = a.speakerId === selectedAgentId ? 1 : 0
    const bSelected = b.speakerId === selectedAgentId ? 1 : 0
    if (bSelected !== aSelected) return bSelected - aSelected
    const aUrgent = a.tone === 'urgent' || a.tone === 'cooperative' ? 1 : 0
    const bUrgent = b.tone === 'urgent' || b.tone === 'cooperative' ? 1 : 0
    if (bUrgent !== aUrgent) return bUrgent - aUrgent
    return b.tick - a.tick
  })

  const out: DisplayBubble[] = []
  for (const bubble of prioritized) {
    if (out.length >= maxBubbles) break
    const agent = agentMap.get(bubble.speakerId)
    if (!agent) continue
    const speaker = chars.get(bubble.speakerId)
    const recipient = bubble.recipientId ? chars.get(bubble.recipientId) : undefined
    const kindMeta = SPEECH_KIND_META[bubble.speechKind] ?? { glyph: '💬', label: readable(bubble.speechKind) }
    out.push({
      ...bubble,
      text: bubble.text.length > 96 ? `${bubble.text.slice(0, 93)}…` : bubble.text,
      speakerName: speaker?.name ?? stripAgent(bubble.speakerId),
      speakerColor: speaker?.color ?? '#0f766e',
      recipientName: recipient?.name ?? (bubble.recipientId ? stripAgent(bubble.recipientId) : null),
      glyph: kindMeta.glyph,
      kindLabel: kindMeta.label,
      x: agent.position.x,
      y: agent.position.y,
      radius: agent.radius,
    })
  }
  return out
}

export interface NotificationTracker {
  runId: string | null
  readonly seenIds: Set<string>
  readonly seenOrder: string[]
}

export function createNotificationTracker(): NotificationTracker {
  return {
    runId: null,
    seenIds: new Set<string>(),
    seenOrder: [],
  }
}

function rememberId(tracker: NotificationTracker, id: string): boolean {
  if (tracker.seenIds.has(id)) return false
  tracker.seenIds.add(id)
  tracker.seenOrder.push(id)
  if (tracker.seenOrder.length > MAX_SEEN_NOTIFICATIONS) {
    const oldest = tracker.seenOrder.shift()
    if (oldest) tracker.seenIds.delete(oldest)
  }
  return true
}

export function extractNewNotifications(
  tracker: NotificationTracker,
  input: {
    readonly runId: string | null
    readonly tick: number
    readonly events: readonly Event[]
    readonly telemetry: SimulationTelemetry | null
    readonly config: Configuration
    readonly viewMode: ArenaViewMode
    readonly selectedAgentId: AgentId | null
    readonly nowMs: number
  },
): SpectatorNotification[] {
  const { runId, tick, events, telemetry, config, viewMode, selectedAgentId, nowMs } = input
  if (!runId) {
    tracker.runId = null
    tracker.seenIds.clear()
    tracker.seenOrder.length = 0
    return []
  }

  const chars = new Map(config.characters.map((c) => [`agent:${c.id}` as AgentId, c.name]))
  const objectives = new Map(config.scenario.objectives.map((o) => [o.id, o.name]))
  const nameOf = (id: AgentId) => chars.get(id) ?? stripAgent(id)
  const allowAgent = (id: AgentId | null) =>
    viewMode !== 'knowledge' || id === null || id === selectedAgentId

  const isSeedPass = tracker.runId !== runId
  if (isSeedPass) {
    tracker.runId = runId
    tracker.seenIds.clear()
    tracker.seenOrder.length = 0
  }

  const created: SpectatorNotification[] = []
  const push = (item: Omit<SpectatorNotification, 'createdAtMs'>) => {
    if (!rememberId(tracker, item.id)) return
    if (isSeedPass) return
    if (!allowAgent(item.agentId)) return
    created.push({ ...item, createdAtMs: nowMs })
  }

  for (const event of events) {
    if (event.type === 'goalCrossed') {
      const objName = objectives.get(event.objectiveId) ?? readable(event.objectiveId)
      push({
        id: `goal:${event.runId}:${event.sequence}`,
        tick: event.tick,
        tone: 'emerald',
        kind: 'goal',
        title: `${nameOf(event.agentId)} reached ${objName}`,
        detail: `Tick ${event.tick}`,
        agentId: event.agentId,
      })
    } else if (event.type === 'ended') {
      push({
        id: `ended:${event.runId}:${event.sequence}`,
        tick: event.tick,
        tone: event.reason === 'completed' ? 'emerald' : 'amber',
        kind: 'ended',
        title: event.reason === 'completed' ? 'Run completed!' : 'Run ended early',
        detail: event.reason === 'completed'
          ? `Finished at tick ${event.tick}`
          : `${event.reason} at tick ${event.tick}`,
        agentId: null,
      })
    }
  }

  if (telemetry) {
    for (const alliance of telemetry.socialSummary.activeAlliances) {
      const members = alliance.memberIds.map((m) => nameOf(m))
      if (viewMode === 'knowledge' && (!selectedAgentId || !alliance.memberIds.includes(selectedAgentId))) {
        rememberId(tracker, `alliance:${alliance.id}`)
        continue
      }
      push({
        id: `alliance:${alliance.id}`,
        tick: alliance.createdTick,
        tone: 'teal',
        kind: 'alliance',
        title: `Alliance formed: ${members.join(' + ')}`,
        detail: alliance.objectiveId ? `Goal: ${objectives.get(alliance.objectiveId) ?? readable(alliance.objectiveId)}` : `Scope: ${alliance.scope}`,
        agentId: alliance.memberIds[0] ?? null,
      })
    }

    for (const [agentKey, learning] of Object.entries(telemetry.learningByAgent)) {
      const agentId = agentKey as AgentId
      for (const rec of learning.emergence.provenance) {
        const label = rec.transition === 'steppedDown' ? 'weakened' : rec.transition
        push({
          id: `evo:${agentId}:${rec.tick}:${rec.traitId}:${rec.transition}`,
          tick: rec.tick,
          tone: 'indigo',
          kind: 'evolution',
          title: `${nameOf(agentId)} evolved: ${traitName(config, rec.traitId)}`,
          detail: `${label} → ${Math.round(rec.nextIntensity * 100)}%`,
          agentId,
        })
      }
      for (const ep of learning.episodicMemory.episodes) {
        if (ep.kind !== 'discovery' && ep.kind !== 'setback') continue
        if (tick - ep.tick > 180) {
          rememberId(tracker, `ep:${agentId}:${ep.id}`)
          continue
        }
        push({
          id: `ep:${agentId}:${ep.id}`,
          tick: ep.tick,
          tone: ep.kind === 'discovery' ? 'teal' : 'rose',
          kind: ep.kind,
          title: ep.kind === 'discovery'
            ? `${nameOf(agentId)} made a discovery`
            : `${nameOf(agentId)} hit a setback`,
          detail: ep.detail,
          agentId,
        })
      }
    }
  }

  return created
}

export function mergeNotifications(
  existing: readonly SpectatorNotification[],
  incoming: readonly SpectatorNotification[],
  maxVisible = MAX_NOTIFICATIONS,
): readonly SpectatorNotification[] {
  if (incoming.length === 0) return existing
  const byId = new Map<string, SpectatorNotification>()
  for (const item of existing) byId.set(item.id, item)
  for (const item of incoming) byId.set(item.id, item)
  return [...byId.values()]
    .sort((a, b) => b.tick - a.tick || b.createdAtMs - a.createdAtMs)
    .slice(0, maxVisible)
}
