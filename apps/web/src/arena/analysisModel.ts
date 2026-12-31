import type { AgentId, Configuration, DecisionRecord, Snapshot } from '@traitverse/schema/index'
import type { ArenaViewMode } from '@traitverse/renderer/index'
import type { SimulationTelemetry } from '../worker/telemetry'
import { readable, traitName } from '../results/story'

export const DECISION_FACTOR_KEYS = [
  ['progress', 'Progress'],
  ['personality', 'Personality'],
  ['learned', 'Learned'],
  ['social', 'Social'],
  ['information', 'Information'],
  ['cost', 'Cost'],
  ['uncertainty', 'Uncertainty'],
  ['repeatedFailure', 'Repeated fail'],
  ['noise', 'Noise'],
] as const

export interface FactorContributionBar {
  readonly key: string
  readonly label: string
  readonly value: number
  readonly normalizedMagnitude: number
  readonly direction: 'positive' | 'negative' | 'neutral'
}

export interface AlternativeComparison {
  readonly actionId: string
  readonly actionName: string
  readonly selected: boolean
  readonly utility: number
  readonly gapFromBest: number
  readonly bars: readonly FactorContributionBar[]
}

export interface DecisionBreakdownSummary {
  readonly tick: number
  readonly selectedActionId: string | null
  readonly selectedActionName: string | null
  readonly bestUtility: number | null
  readonly runnerUpUtility: number | null
  readonly margin: number | null
  readonly isCloseConflict: boolean
  readonly alternatives: readonly AlternativeComparison[]
  readonly infeasibleCount: number
}

export type ConflictKind =
  | 'closeMargin'
  | 'perceptionDiscrepancy'
  | 'socialFriction'
  | 'brokenCommitment'
  | 'rejectedMessage'
  | 'contestedTarget'
  | 'recentSetback'

export interface ArenaConflictItem {
  readonly id: string
  readonly kind: ConflictKind
  readonly severity: 'low' | 'medium' | 'high'
  readonly tick: number
  readonly title: string
  readonly detail: string
  readonly agentIds: readonly AgentId[]
  readonly worldX: number | null
  readonly worldY: number | null
}

export interface DirectionalRelationshipRow {
  readonly key: string
  readonly from: AgentId
  readonly fromName: string
  readonly fromColor: string
  readonly to: AgentId
  readonly toName: string
  readonly toColor: string
  readonly trust: number
  readonly familiarity: number
  readonly respect: number
  readonly rivalry: number
  readonly cooperationPropensity: number
  readonly interactionCount: number
  readonly positiveCount: number
  readonly negativeCount: number
  readonly keptCommitments: number
  readonly brokenCommitments: number
  readonly lastUpdateTick: number
}

export interface LearningOverviewRow {
  readonly agentId: AgentId
  readonly name: string
  readonly color: string
  readonly episodeCount: number
  readonly totalRecorded: number
  readonly trackedActions: number
  readonly practiceGainsCount: number
  readonly totalPracticeGainPct: number
  readonly activeEmergentCount: number
  readonly topEmergent: {
    readonly traitName: string
    readonly status: 'active' | 'inactive'
    readonly score: number
    readonly threshold: number
  } | null
}

export interface PlannedTargetVector {
  readonly agentId: AgentId
  readonly fromX: number
  readonly fromY: number
  readonly toX: number
  readonly toY: number
  readonly targetId: string
  readonly actionLabel: string
  readonly goalLabel: string | null
}

function stripAgent(agentId: string): string {
  return agentId.startsWith('agent:') ? agentId.slice('agent:'.length) : agentId
}

function stripObject(objectId: string): string {
  return objectId.startsWith('object:') ? objectId.slice('object:'.length) : objectId
}

export const CLOSE_MARGIN_THRESHOLD = 0.15
const PERCEPTION_GAP_THRESHOLD = 3.5

export function deriveDecisionBreakdown(
  decision: DecisionRecord | null,
  actionNames: ReadonlyMap<string, string>,
): DecisionBreakdownSummary | null {
  if (!decision) return null

  const feasible = decision.alternatives
    .filter((alt) => alt.feasible)
    .sort((a, b) => b.utility - a.utility)
  const infeasibleCount = decision.alternatives.length - feasible.length
  const best = feasible[0] ?? null
  const runnerUp = feasible[1] ?? null
  const margin = best && runnerUp ? best.utility - runnerUp.utility : null

  const alternatives: AlternativeComparison[] = feasible.map((alt) => {
    const entries = new Map<string, number>(Object.entries(alt.factors))
    let maxMag = 0.01
    for (const [key] of DECISION_FACTOR_KEYS) {
      const value = entries.get(key) ?? 0
      const mag = Math.abs(value)
      if (mag > maxMag) maxMag = mag
    }
    const bars: FactorContributionBar[] = DECISION_FACTOR_KEYS.map(([key, label]) => {
      const value = entries.get(key) ?? 0
      return {
        key,
        label,
        value,
        normalizedMagnitude: Math.min(1, Math.abs(value) / maxMag),
        direction: value > 0.0005 ? 'positive' : value < -0.0005 ? 'negative' : 'neutral',
      }
    })
    return {
      actionId: alt.actionId,
      actionName: actionNames.get(alt.actionId) ?? readable(alt.actionId),
      selected: alt.actionId === decision.selected,
      utility: alt.utility,
      gapFromBest: best ? alt.utility - best.utility : 0,
      bars,
    }
  })

  return {
    tick: decision.tick,
    selectedActionId: decision.selected,
    selectedActionName: decision.selected ? (actionNames.get(decision.selected) ?? readable(decision.selected)) : null,
    bestUtility: best?.utility ?? null,
    runnerUpUtility: runnerUp?.utility ?? null,
    margin,
    isCloseConflict: margin !== null && margin <= CLOSE_MARGIN_THRESHOLD,
    alternatives,
    infeasibleCount,
  }
}

export function deriveConflicts(input: {
  readonly snapshot: Snapshot | null
  readonly telemetry: SimulationTelemetry | null
  readonly config: Configuration
  readonly actionNames: ReadonlyMap<string, string>
  readonly viewMode: ArenaViewMode
  readonly selectedAgentId: AgentId | null
}): readonly ArenaConflictItem[] {
  const { snapshot, telemetry, config, actionNames, viewMode, selectedAgentId } = input
  if (!snapshot) return []

  const chars = new Map(config.characters.map((c) => [`agent:${c.id}` as AgentId, c.name]))
  const nameOf = (id: AgentId) => chars.get(id) ?? stripAgent(id)
  const visibleAgents =
    viewMode === 'knowledge'
      ? snapshot.agents.filter((a) => a.id === selectedAgentId)
      : snapshot.agents
  const visibleSet = new Set(visibleAgents.map((a) => a.id))
  const conflicts: ArenaConflictItem[] = []

  // 1) Close utility margin (internal decision conflict) & perception/report disagreements.
  const targetClaims = new Map<string, { agentId: AgentId; x: number; y: number; actionName: string }[]>()
  for (const agent of visibleAgents) {
    const decision = agent.lastDecision
    if (decision) {
      const breakdown = deriveDecisionBreakdown(decision, actionNames)
      if (breakdown?.isCloseConflict && breakdown.alternatives.length >= 2) {
        const top = breakdown.alternatives[0]!
        const second = breakdown.alternatives[1]!
        conflicts.push({
          id: `margin:${agent.id}:${decision.tick}`,
          kind: 'closeMargin',
          severity: (breakdown.margin ?? 1) <= 0.05 ? 'high' : 'medium',
          tick: decision.tick,
          title: `${nameOf(agent.id)}: close choice (Δu=${(breakdown.margin ?? 0).toFixed(3)})`,
          detail: `${top.actionName} (${top.utility.toFixed(2)}) vs ${second.actionName} (${second.utility.toFixed(2)})`,
          agentIds: [agent.id],
          worldX: agent.position.x,
          worldY: agent.position.y,
        })
      }

      // Sight vs report discrepancies for the same subject.
      const sightBySubject = new Map<string, { x: number; y: number; tick: number }>()
      const reportBySubject = new Map<string, { x: number; y: number; tick: number; from: AgentId }>()
      for (const obs of decision.observations) {
        if (obs.source.type === 'sight') {
          const prev = sightBySubject.get(obs.subject)
          if (!prev || obs.tick >= prev.tick) sightBySubject.set(obs.subject, { x: obs.position.x, y: obs.position.y, tick: obs.tick })
        } else {
          const prev = reportBySubject.get(obs.subject)
          if (!prev || obs.tick >= prev.tick) {
            reportBySubject.set(obs.subject, { x: obs.position.x, y: obs.position.y, tick: obs.tick, from: obs.source.from })
          }
        }
      }
      for (const [subject, sight] of sightBySubject) {
        const report = reportBySubject.get(subject)
        if (!report) continue
        const dist = Math.hypot(sight.x - report.x, sight.y - report.y)
        if (dist >= PERCEPTION_GAP_THRESHOLD) {
          const subjectLabel = subject.startsWith('agent:') ? nameOf(subject as AgentId) : stripObject(subject)
          conflicts.push({
            id: `mismatch:${agent.id}:${subject}:${decision.tick}`,
            kind: 'perceptionDiscrepancy',
            severity: dist >= 8 ? 'high' : 'medium',
            tick: decision.tick,
            title: `${nameOf(agent.id)}: sight vs report on ${subjectLabel}`,
            detail: `Differs by ${dist.toFixed(1)} units (report from ${nameOf(report.from)})`,
            agentIds: [agent.id, report.from],
            worldX: sight.x,
            worldY: sight.y,
          })
        }
      }
    }

    // Track contested planned target objects (only outside knowledge mode).
    const planning = telemetry?.planningByAgent[agent.id]
    const targetId = planning?.steps[0]?.targetId
    if (viewMode !== 'knowledge' && targetId && agent.result.status === 'active') {
      const list = targetClaims.get(targetId) ?? []
      const actionId = planning?.steps[0]?.actionId ?? agent.lastDecision?.selected
      list.push({
        agentId: agent.id,
        x: agent.position.x,
        y: agent.position.y,
        actionName: actionId ? (actionNames.get(actionId) ?? readable(actionId)) : 'Target',
      })
      targetClaims.set(targetId, list)
    }
  }

  for (const [targetId, claims] of targetClaims) {
    if (claims.length < 2) continue
    const obj = snapshot.objects.find((o) => o.id === `object:${targetId}` || o.id === targetId)
    conflicts.push({
      id: `contested:${targetId}:${snapshot.tick}`,
      kind: 'contestedTarget',
      severity: claims.length >= 3 ? 'medium' : 'low',
      tick: snapshot.tick,
      title: `Contested target: ${stripObject(targetId)} (${claims.length} agents)`,
      detail: claims.map((c) => nameOf(c.agentId)).join(', '),
      agentIds: claims.map((c) => c.agentId),
      worldX: obj ? obj.position.x + obj.width / 2 : (claims[0]?.x ?? null),
      worldY: obj ? obj.position.y + obj.height / 2 : (claims[0]?.y ?? null),
    })
  }

  // 2) Social friction, broken commitments, rejected messages, and setbacks from telemetry.
  if (telemetry) {
    for (const edge of telemetry.socialSummary.relationships) {
      if (!visibleSet.has(edge.from) && !(viewMode === 'knowledge' && edge.from === selectedAgentId)) continue
      if (viewMode === 'knowledge' && edge.from !== selectedAgentId) continue
      if (edge.brokenCommitments > 0) {
        const fromAgent = snapshot.agents.find((a) => a.id === edge.from)
        conflicts.push({
          id: `broken:${edge.from}->${edge.to}:${edge.lastUpdateTick}`,
          kind: 'brokenCommitment',
          severity: 'high',
          tick: edge.lastUpdateTick,
          title: `${nameOf(edge.from)} → ${nameOf(edge.to)}: ${edge.brokenCommitments} broken commitment(s)`,
          detail: `Trust ${edge.trust.toFixed(2)} · rivalry ${edge.rivalry.toFixed(2)}`,
          agentIds: [edge.from, edge.to],
          worldX: fromAgent?.position.x ?? null,
          worldY: fromAgent?.position.y ?? null,
        })
      } else if (edge.rivalry >= 0.3 || edge.negativeCount >= 2) {
        const fromAgent = snapshot.agents.find((a) => a.id === edge.from)
        conflicts.push({
          id: `friction:${edge.from}->${edge.to}:${edge.lastUpdateTick}`,
          kind: 'socialFriction',
          severity: edge.rivalry >= 0.55 || edge.negativeCount >= 3 ? 'high' : 'medium',
          tick: edge.lastUpdateTick,
          title: `Friction: ${nameOf(edge.from)} → ${nameOf(edge.to)}`,
          detail: `Rivalry ${edge.rivalry.toFixed(2)} · ${edge.negativeCount} negative · trust ${edge.trust.toFixed(2)}`,
          agentIds: [edge.from, edge.to],
          worldX: fromAgent?.position.x ?? null,
          worldY: fromAgent?.position.y ?? null,
        })
      }
    }

    if (viewMode !== 'knowledge' && telemetry.socialSummary.messagesRejected > 0) {
      conflicts.push({
        id: `rejected:${snapshot.tick}:${telemetry.socialSummary.messagesRejected}`,
        kind: 'rejectedMessage',
        severity: 'low',
        tick: snapshot.tick,
        title: `${telemetry.socialSummary.messagesRejected} rejected message(s)`,
        detail: 'Blocked by range, cooldown, line-of-sight, or cooperation rules.',
        agentIds: [],
        worldX: null,
        worldY: null,
      })
    }

    for (const agent of visibleAgents) {
      const learning = telemetry.learningByAgent[agent.id]
      if (!learning) continue
      const latestSetback = [...learning.episodicMemory.episodes]
        .reverse()
        .find((ep) => ep.kind === 'setback' && snapshot.tick - ep.tick <= 120)
      if (!latestSetback) continue
      conflicts.push({
        id: `setback:${agent.id}:${latestSetback.id}`,
        kind: 'recentSetback',
        severity: 'medium',
        tick: latestSetback.tick,
        title: `${nameOf(agent.id)} setback`,
        detail: latestSetback.detail,
        agentIds: [agent.id],
        worldX: agent.position.x,
        worldY: agent.position.y,
      })
    }
  }

  const severityScore: Record<ArenaConflictItem['severity'], number> = {
    high: 3,
    medium: 2,
    low: 1,
  }
  return conflicts
    .sort((a, b) => severityScore[b.severity] - severityScore[a.severity] || b.tick - a.tick)
    .slice(0, 24)
}

export function deriveDirectionalRelationships(input: {
  readonly telemetry: SimulationTelemetry | null
  readonly config: Configuration
  readonly viewMode: ArenaViewMode
  readonly selectedAgentId: AgentId | null
}): readonly DirectionalRelationshipRow[] {
  const { telemetry, config, viewMode, selectedAgentId } = input
  if (!telemetry) return []

  const chars = new Map(config.characters.map((c) => [`agent:${c.id}` as AgentId, c]))
  const rows: DirectionalRelationshipRow[] = []
  for (const edge of telemetry.socialSummary.relationships) {
    if (viewMode === 'knowledge' && edge.from !== selectedAgentId) continue
    if (edge.interactionCount === 0 && Math.abs(edge.trust) < 0.01 && edge.rivalry < 0.01 && edge.familiarity < 0.01) {
      continue
    }
    const fromMeta = chars.get(edge.from)
    const toMeta = chars.get(edge.to)
    rows.push({
      key: `${edge.from}->${edge.to}`,
      from: edge.from,
      fromName: fromMeta?.name ?? stripAgent(edge.from),
      fromColor: fromMeta?.color ?? '#0f766e',
      to: edge.to,
      toName: toMeta?.name ?? stripAgent(edge.to),
      toColor: toMeta?.color ?? '#475569',
      trust: edge.trust,
      familiarity: edge.familiarity,
      respect: edge.respect,
      rivalry: edge.rivalry,
      cooperationPropensity: edge.cooperationPropensity,
      interactionCount: edge.interactionCount,
      positiveCount: edge.positiveCount,
      negativeCount: edge.negativeCount,
      keptCommitments: edge.keptCommitments,
      brokenCommitments: edge.brokenCommitments,
      lastUpdateTick: edge.lastUpdateTick,
    })
  }
  return rows.sort((a, b) => b.interactionCount - a.interactionCount || Math.abs(b.trust) - Math.abs(a.trust))
}

export function deriveLearningOverview(input: {
  readonly telemetry: SimulationTelemetry | null
  readonly config: Configuration
  readonly viewMode: ArenaViewMode
  readonly selectedAgentId: AgentId | null
}): readonly LearningOverviewRow[] {
  const { telemetry, config, viewMode, selectedAgentId } = input
  if (!telemetry) return []

  const chars =
    viewMode === 'knowledge'
      ? config.characters.filter((c) => `agent:${c.id}` === selectedAgentId)
      : config.characters

  return chars.map((character) => {
    const agentId = `agent:${character.id}` as AgentId
    const learning = telemetry.learningByAgent[agentId]
    if (!learning) {
      return {
        agentId,
        name: character.name,
        color: character.color,
        episodeCount: 0,
        totalRecorded: 0,
        trackedActions: 0,
        practiceGainsCount: 0,
        totalPracticeGainPct: 0,
        activeEmergentCount: 0,
        topEmergent: null,
      }
    }
    const practiceGains = learning.practice.capabilities.filter((c) => c.cumulativeGain > 0)
    const totalPracticeGainPct = practiceGains.reduce((sum, c) => sum + c.cumulativeGain * 100, 0)
    const scoredRules = learning.emergence.rules
      .filter((r) => r.score > 0 || r.status === 'active')
      .sort((a, b) => b.score / Math.max(0.01, b.activationThreshold) - a.score / Math.max(0.01, a.activationThreshold))
    const top = scoredRules[0] ?? null
    return {
      agentId,
      name: character.name,
      color: character.color,
      episodeCount: learning.episodicMemory.count,
      totalRecorded: learning.episodicMemory.totalRecorded,
      trackedActions: learning.actionStats.aggregates.length,
      practiceGainsCount: practiceGains.length,
      totalPracticeGainPct,
      activeEmergentCount: learning.emergence.activeTraitCount,
      topEmergent: top
        ? {
            traitName: traitName(config, top.traitId),
            status: top.status,
            score: top.score,
            threshold: top.activationThreshold,
          }
        : null,
    }
  })
}

export function derivePlannedTargetVectors(input: {
  readonly snapshot: Snapshot | null
  readonly telemetry: SimulationTelemetry | null
  readonly config: Configuration
  readonly actionNames: ReadonlyMap<string, string>
  readonly viewMode: ArenaViewMode
  readonly selectedAgentId: AgentId | null
}): readonly PlannedTargetVector[] {
  const { snapshot, telemetry, config, actionNames, viewMode, selectedAgentId } = input
  if (!snapshot || !telemetry) return []

  const objectives = new Map(config.scenario.objectives.map((o) => [o.id, o.name]))
  const objectCenters = new Map<string, { x: number; y: number }>()
  for (const obj of snapshot.objects) {
    const cx = obj.position.x + obj.width / 2
    const cy = obj.position.y + obj.height / 2
    objectCenters.set(obj.id, { x: cx, y: cy })
    objectCenters.set(stripObject(obj.id), { x: cx, y: cy })
  }

  const agents =
    viewMode === 'knowledge'
      ? snapshot.agents.filter((a) => a.id === selectedAgentId)
      : snapshot.agents

  const vectors: PlannedTargetVector[] = []
  for (const agent of agents) {
    if (agent.result.status !== 'active') continue
    const planning = telemetry.planningByAgent[agent.id]
    if (!planning) continue
    const firstStep = planning.steps[0]
    if (!firstStep?.targetId) continue
    const targetId = firstStep.targetId
    const targetCenter = viewMode === 'knowledge'
      ? agent.lastDecision?.observations.find((obs) =>
          obs.source.type === 'sight' && obs.subject === `object:${stripObject(targetId)}`,
        )?.position
      : objectCenters.get(targetId)
    if (!targetCenter) continue
    vectors.push({
      agentId: agent.id,
      fromX: agent.position.x,
      fromY: agent.position.y,
      toX: targetCenter.x,
      toY: targetCenter.y,
      targetId,
      actionLabel: actionNames.get(firstStep.actionId) ?? readable(firstStep.actionId),
      goalLabel: planning.goalId ? (objectives.get(planning.goalId) ?? readable(planning.goalId)) : null,
    })
  }
  return vectors
}
