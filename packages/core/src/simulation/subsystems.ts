import { buildActionContextKey } from '../decision/adaptation'
import type { AgentId, Configuration, ObjectId, RunId, WorldObject } from '@traitverse/schema/index'
import { createActionRegistry } from '../actions/registry'
import type { RegisteredAction } from '../actions/registry'
import { SOCIAL_ACTION_IDS, SOCIAL_ACTION_KINDS, defineSocialAction } from '../actions/social'
import type { SocialActionEntry, SocialActionKind } from '../actions/social'
import { teamSwitchPrefix } from '../interactions/puzzle'
import { recordLearningEpisode, restoreAgentLearning, serializeAgentLearning, snapshotAgentLearning } from '../learning'
import type { AgentLearningSnapshot, LearningEpisodeInput, SerializedAgentLearningState } from '../learning'
import { restoreBeliefState, serializeBeliefState } from '../memory/beliefs'
import type { SerializedBeliefState } from '../memory/beliefs'
import { isLineOccludedByObstacles } from '../perception/authoritative'
import { solid } from '../physics/movement'
import type { PlanningDecision, PlanningGoal } from '../planning'
import { getActiveDialogueBubbles, restoreSocialRuntime, serializeSocialRuntime } from '../social'
import type {
  AllianceRecord,
  DialogueEvent,
  DirectionalRelationship,
  MessageWorldView,
  SerializedSocialRuntimeState,
  SocialRuntimeConfig,
  SocialRuntimeState,
  SynchronizedPositionCommitment,
} from '../social'
import type { Actor } from './model'

const SOCIAL_ID_TO_KIND = new Map<string, SocialActionKind>(
  SOCIAL_ACTION_KINDS.map((kind) => [SOCIAL_ACTION_IDS[kind], kind]),
)

export interface ScenarioCapabilities {
  readonly hasSocialActions: boolean
  readonly hasCoopSwitch: boolean
  readonly hasTimedPassage: boolean
  readonly hasPuzzleChain: boolean
  readonly planningEnabled: boolean
  readonly socialEnabled: boolean
}

export function detectScenarioCapabilities(config: Configuration): ScenarioCapabilities {
  let hasSocialActions = false
  let hasCoopSwitch = config.environment?.objects.some(o => o.mechanic?.kind === 'coopSwitch') ?? false
  let hasTimedPassage = false
  const activatedObjects = new Set<string>()

  for (const action of config.actions) {
    if (SOCIAL_ID_TO_KIND.has(action.id)) hasSocialActions = true
    if (action.id.startsWith(teamSwitchPrefix)) hasCoopSwitch = true
    if (action.id.startsWith('timed-passage--')) hasTimedPassage = true
    for (const effect of action.effects) {
      if (effect.op === 'setObjectActive' && effect.value === true) {
        activatedObjects.add(effect.objectId)
      }
    }
  }

  // Detect multi-step clue/key/unlock chains where an action depends on a fact flipped by another action.
  let hasPuzzleChain = false
  for (const action of config.actions) {
    const check = (pred: Configuration['actions'][number]['precondition']): boolean => {
      if (pred.op === 'objectActive' && pred.value === true && activatedObjects.has(pred.objectId)) {
        return true
      }
      if ('children' in pred) return pred.children.some(check)
      if (pred.op === 'not') return check(pred.child)
      return false
    }
    if (check(action.precondition)) {
      hasPuzzleChain = true
      break
    }
  }

  const planningEnabled = !!config.environment || hasCoopSwitch || hasTimedPassage || hasPuzzleChain
  const socialEnabled = config.environment ? !!config.runtime?.v3?.experiments?.socialKnowledge : hasSocialActions || hasCoopSwitch
  return {
    hasSocialActions,
    hasCoopSwitch,
    hasTimedPassage,
    hasPuzzleChain,
    planningEnabled,
    socialEnabled,
  }
}

export function buildScenarioRegistry(config: Configuration): {
  readonly registry: readonly RegisteredAction[]
  readonly socialEntries: ReadonlyMap<string, SocialActionEntry>
} {
  const socialEntries = new Map<string, SocialActionEntry>()
  const overrides = new Map<string, RegisteredAction['kind']>()
  for (const def of config.actions) {
    const socialKind = SOCIAL_ID_TO_KIND.get(def.id)
    if (!socialKind) continue
    const entry = defineSocialAction(socialKind, {
      id: def.id,
      name: def.name,
      energyCost: def.energyCost,
      durationTicks: def.durationTicks,
      interruptible: def.interruptible,
      precondition: def.precondition,
      effects: def.effects,
    })
    socialEntries.set(def.id, entry)
    overrides.set(def.id, entry.kind)
  }
  const registry = createActionRegistry(config.actions, overrides)
  return { registry, socialEntries }
}

export function buildSocialRuntimeConfig(config: Configuration, runId: RunId): SocialRuntimeConfig {
  const { width, height } = config.scenario
  const diagonal = Math.hypot(width, height)
  const hasPropose = config.actions.some((a) => a.id === SOCIAL_ACTION_IDS.proposeAlliance)
  const hasAccept = config.actions.some((a) => a.id === SOCIAL_ACTION_IDS.acceptProposal)
  const hasTeamSwitch = config.actions.some((a) => a.id.startsWith(teamSwitchPrefix))
  const cooperationAllowed = config.environment ? !!config.runtime?.v3?.experiments?.socialKnowledge
    : hasPropose || hasAccept || hasTeamSwitch
  const knowledge = config.runtime?.v3?.experiments?.socialKnowledge ? config.runtime.v3.socialKnowledge : null
  const maxRange = Math.max(24, Math.min(72, Math.round(diagonal * 0.5)))
  const maxMessageHistory = config.runtime?.extensions?.longDuration.enabled
    ? config.runtime.extensions.longDuration.maxMessageHistory : 256

  return {
    runId,
    messaging: {
      maxRange,
      requireLineOfSight: false,
      globalCooldownTicks: 2,
      pairCooldownTicks: 12,
      maxMessagesPerTickPerSender: 2,
      defaultTtlTicks: 48,
      maxTtlTicks: 240,
      deliveryLatencyTicks: 0,
      enforceRangeOnDelivery: true,
      maxClueHops: knowledge?.maxHops ?? 2,
      maxClueAgeTicks: knowledge?.ttlTicks ?? 240,
      maxMessageHistory,
      perTypeCooldownTicks: {
        acknowledgment: 0,
        allianceProposal: 24,
        clue: 12,
        request: 18,
        offer: 18,
      },
    },
    coordination: {
      cooperationAllowed,
      defaultProposalTtlTicks: 60,
      defaultCommitmentTtlTicks: 240,
      defaultToleranceRadius: 2.25,
      defaultRequiredHoldTicks: 1,
      minEnergyForCommitment: 0.12,
      acceptThreshold: -0.05,
      deferMargin: 0.06,
      deferMinRemainingTicks: 12,
    },
    dialogue: {
      defaultDisplayDurationTicks: 54,
      maxBufferSize: 128,
      maxHistorySize: maxMessageHistory,
      maxTextLength: 140,
    },
  }
}

export function buildPlanningGoals(config: Configuration): PlanningGoal[] {
  const goals: PlanningGoal[] = []
  for (const objective of config.scenario.objectives) {
    const isFinish = objective.id === 'finish'
    const isUnlockOrClue =
      objective.id.includes('clue') ||
      objective.id.includes('key') ||
      objective.id.includes('unlock') ||
      objective.id.includes('gate') ||
      objective.id.includes('switch')
    goals.push({
      id: objective.id,
      completeWhen: objective.completeWhen,
      utility: isUnlockOrClue ? 0.92 : isFinish ? 0.7 : 0.8,
    })
  }
  return goals
}

export function buildMessageWorldView(
  actors: readonly Actor[],
  objects: readonly WorldObject[],
  requireLos = false,
  isActive: (actor: Actor) => boolean = (actor) => actor.result.status === 'active',
): MessageWorldView {
  const positions = new Map<AgentId, { x: number; y: number }>()
  const activeAgents = new Set<AgentId>()
  for (const actor of actors) {
    positions.set(actor.id, { x: actor.position.x, y: actor.position.y })
    if (isActive(actor)) activeAgents.add(actor.id)
  }
  const obstacles = requireLos ? objects.filter(solid) : []
  return {
    positions,
    activeAgents,
    ...(requireLos
      ? {
          isLineOfSightClear: (from: { x: number; y: number }, to: { x: number; y: number }) =>
            !isLineOccludedByObstacles(from, to, obstacles),
        }
      : {}),
  }
}

export { buildActionContextKey }

export function recordActionLearningEpisode(
  actor: Actor,
  params: {
    readonly tick: number
    readonly actionId: string
    readonly actionKind: RegisteredAction['kind']
    readonly targetId: string | null
    readonly targetKind: string | null
    readonly outcome: 'success' | 'failure' | 'neutral' | 'partial'
    readonly eventSequence: number | null
    readonly detail: string
    readonly isCooperative?: boolean
    readonly adaptive?: boolean
    readonly discovery?: boolean
    readonly penalizeFailures?: boolean
  },
) {
  const tags: string[] = []
  let kind: LearningEpisodeInput['kind'] = 'actionOutcome'
  let reward = params.outcome === 'success' ? 0.35 : params.outcome === 'failure' ? -0.35 : 0.05
  let traitEvidence: LearningEpisodeInput['traitEvidence'] = undefined

  if (params.actionKind === 'explore') {
    const discovery = params.outcome === 'success' && (!params.adaptive || params.discovery)
    kind = discovery ? 'discovery' : 'actionOutcome'
    if (discovery || !params.adaptive) tags.push('exploration', 'route')
    else tags.push('travel')
    if (params.outcome === 'success') reward = discovery ? 0.4 : 0.1
  } else if (params.actionKind === 'rest') {
    kind = 'rest'
    tags.push('rest', 'recovery', 'caution')
    reward = params.outcome === 'success' ? 0.3 : 0
    if (params.outcome === 'success' && actor.learning.runtimeConfig.catalog.some(t => t.id === 'hard_work')) {
      traitEvidence = [{ traitId: 'hard_work', signedStrength: 0.04, reason: 'sustained pacing rest' }]
    }
  } else if (params.actionKind === 'collect') {
    kind = 'interaction'
    tags.push('planning', 'route')
    if (params.outcome === 'success') reward = 0.5
  } else if (params.actionKind === 'inspect') {
    kind = 'interaction'
    if (params.targetKind === 'puzzle') tags.push('puzzle', 'planning')
    else if (params.targetKind === 'switch') tags.push('switch', 'planning')
    else tags.push('planning')
    if (params.isCooperative) tags.push('cooperative', 'alliance')
    if (params.outcome === 'success') reward = 0.6
  } else if (params.actionKind === 'replan') {
    kind = 'actionOutcome'
    tags.push('recovery', 'setback-recovered')
    reward = 0.25
  } else if (params.actionKind === 'navigate') {
    if (!params.adaptive) tags.push('route', 'solo')
    else if (params.discovery) {
      kind = 'discovery'
      tags.push('route')
    } else tags.push('travel')
    reward = params.outcome === 'success' ? 0.2 : params.outcome === 'failure' ? -0.3 : 0.05
  }

  if (params.outcome === 'failure') {
    kind = 'setback'
    if (params.penalizeFailures && reward >= 0) reward = -0.35
    tags.push('setback')
  }

  const subjectId = params.targetId ? (`object:${params.targetId}` as ObjectId) : null
  return recordLearningEpisode(actor.learning, {
    tick: params.tick,
    kind,
    contextKey: buildActionContextKey(params.actionId,
      params.adaptive ? actor.lastEvidence?.stats.energy ?? actor.stats.energy : actor.stats.energy, params.targetKind),
    ...(params.adaptive && (params.actionKind === 'inspect' || params.actionKind === 'collect')
      ? { practiceCapability: params.targetKind === 'puzzle' ? 'puzzleProficiency' as const : 'interactionSkill' as const }
      : {}),
    actionId: params.actionId,
    subjectId,
    position: { x: actor.position.x, y: actor.position.y },
    outcome: params.outcome,
    reward,
    salience: params.outcome === 'failure' ? 0.75 : params.actionKind === 'inspect' ? 0.8 : 0.5,
    confidence: 1,
    tags,
    source: 'self',
    evidenceRef: {
      decisionTick: actor.lastDecision?.tick ?? params.tick,
      eventSequence: params.eventSequence !== null && params.eventSequence > 0 ? params.eventSequence : null,
      detail: params.detail.slice(0, 200),
    },
    detail: params.detail.slice(0, 200),
    ...(traitEvidence ? { traitEvidence } : {}),
  })
}

export function recordSocialLearningEpisode(
  actor: Actor,
  params: {
    readonly tick: number
    readonly actionId: string
    readonly counterpartId: AgentId | null
    readonly outcome: 'success' | 'failure' | 'neutral' | 'partial'
    readonly cooperative: boolean
    readonly tags: readonly string[]
    readonly eventSequence: number | null
    readonly detail: string
  },
) {
  return recordLearningEpisode(actor.learning, {
    tick: params.tick,
    kind: 'social',
    contextKey: buildActionContextKey(params.actionId, actor.stats.energy, 'agent'),
    actionId: params.actionId,
    counterpartAgentId: params.counterpartId,
    position: { x: actor.position.x, y: actor.position.y },
    outcome: params.outcome,
    reward: params.outcome === 'success' ? (params.cooperative ? 0.55 : 0.25) : params.outcome === 'failure' ? -0.25 : 0.1,
    salience: 0.75,
    confidence: 1,
    tags: params.tags,
    source: 'social',
    allianceInteraction: params.cooperative
      ? params.outcome === 'failure'
        ? 'conflict'
        : 'cooperation'
      : params.outcome === 'failure'
        ? 'conflict'
        : 'neutral',
    evidenceRef: {
      decisionTick: actor.lastDecision?.tick ?? params.tick,
      eventSequence: params.eventSequence !== null && params.eventSequence > 0 ? params.eventSequence : null,
      detail: params.detail.slice(0, 200),
    },
    detail: params.detail.slice(0, 200),
  })
}

export function recordGoalLearningEpisode(
  actor: Actor,
  params: {
    readonly tick: number
    readonly objectiveId: string
    readonly eventSequence: number | null
    readonly isFinish: boolean
  },
) {
  return recordLearningEpisode(actor.learning, {
    tick: params.tick,
    kind: 'milestone',
    contextKey: `objective|${params.objectiveId}`,
    actionId: actor.lastAction?.id ?? null,
    position: { x: actor.position.x, y: actor.position.y },
    outcome: 'success',
    reward: params.isFinish ? 1 : 0.65,
    salience: params.isFinish ? 1 : 0.85,
    confidence: 1,
    tags: params.isFinish ? ['route', 'planning', 'comeback'] : ['planning', 'puzzle'],
    source: 'self',
    evidenceRef: {
      decisionTick: actor.lastDecision?.tick ?? params.tick,
      eventSequence: params.eventSequence !== null && params.eventSequence > 0 ? params.eventSequence : null,
      detail: `Objective ${params.objectiveId} crossed at tick ${params.tick}`,
    },
    detail: `Objective ${params.objectiveId} crossed`,
  })
}

export interface SerializedActorSubsystems {
  readonly agentId: AgentId
  readonly beliefs: SerializedBeliefState
  readonly learning: SerializedAgentLearningState
  readonly lastPlanning: PlanningDecision | null
}

export interface SerializedSimulationSubsystems {
  readonly kind: 'simulationSubsystems'
  readonly version: 1
  readonly runId: RunId
  readonly tick: number
  readonly social: SerializedSocialRuntimeState
  readonly actors: readonly SerializedActorSubsystems[]
}

export function serializeSubsystems(
  runId: RunId,
  tick: number,
  social: SocialRuntimeState,
  actors: readonly Actor[],
): SerializedSimulationSubsystems {
  return {
    kind: 'simulationSubsystems',
    version: 1,
    runId,
    tick,
    social: serializeSocialRuntime(social),
    actors: actors.map((actor) => ({
      agentId: actor.id,
      beliefs: serializeBeliefState(actor.memory),
      learning: serializeAgentLearning(actor.learning),
      lastPlanning: actor.lastPlanning ? JSON.parse(JSON.stringify(actor.lastPlanning)) as PlanningDecision : null,
    })),
  }
}

export function restoreSubsystems(
  data: SerializedSimulationSubsystems,
  actors: readonly Actor[],
): SocialRuntimeState {
  if (data.kind !== 'simulationSubsystems' || data.version !== 1) {
    throw new Error('Unsupported serialized simulation subsystems payload')
  }
  const social = restoreSocialRuntime(data.social)
  const byActorId = new Map(actors.map((a) => [a.id, a]))
  if (data.actors.length !== actors.length) {
    throw new Error('Serialized actor subsystem count does not match active roster')
  }
  for (const entry of data.actors) {
    const actor = byActorId.get(entry.agentId)
    if (!actor) throw new Error(`Unknown actor in serialized subsystems: ${entry.agentId}`)
    actor.memory = restoreBeliefState(entry.beliefs)
    actor.learning = restoreAgentLearning(entry.learning, actor.personalityConfig, {
      emergenceRegistry: actor.learning.emergenceRegistry,
      config: actor.learning.config,
    })
    actor.lastPlanning = entry.lastPlanning
      ? JSON.parse(JSON.stringify(entry.lastPlanning)) as PlanningDecision
      : null
  }
  return social
}

export interface SocialTelemetrySummary {
  readonly cooperationAllowed: boolean
  readonly messagesSent: number
  readonly messagesDelivered: number
  readonly messagesRejected: number
  readonly activeAlliances: readonly AllianceRecord[]
  readonly activeCommitments: readonly SynchronizedPositionCommitment[]
  readonly relationships: readonly DirectionalRelationship[]
  readonly clueProvenanceCount: number
}

export interface SimulationTelemetry {
  readonly rankings?: import('../objectives').RankingReport
  readonly runId: RunId
  readonly tick: number
  readonly activeBubbles: readonly DialogueEvent[]
  readonly dialogueHistory: readonly DialogueEvent[]
  readonly socialSummary: SocialTelemetrySummary
  readonly planningByAgent: Readonly<Record<string, PlanningDecision | null>>
  readonly learningByAgent: Readonly<Record<string, AgentLearningSnapshot>>
  readonly capabilities: ScenarioCapabilities
}

export function buildSimulationTelemetry(
  runId: RunId,
  tick: number,
  capabilities: ScenarioCapabilities,
  social: SocialRuntimeState,
  actors: readonly Actor[],
): SimulationTelemetry {
  let messagesDelivered = 0
  for (const msg of social.messaging.history) {
    if (msg.provenance.status === 'delivered') messagesDelivered += 1
  }
  let clueProvenanceCount = 0
  for (const entries of social.sharedMemory.provenanceByAgent.values()) {
    clueProvenanceCount += entries.length
  }
  const activeAlliances = [...social.coordination.alliances.values()]
    .filter((a) => a.status === 'active')
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const activeCommitments = [...social.coordination.commitments.values()]
    .filter((c) => c.status === 'active' || c.status === 'synchronized')
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const relationships = [...social.relationships.edges.values()]
    .sort((a, b) => {
      const ak = `${a.from}->${a.to}`
      const bk = `${b.from}->${b.to}`
      return ak < bk ? -1 : ak > bk ? 1 : 0
    })

  const planningByAgent: Record<string, PlanningDecision | null> = {}
  const learningByAgent: Record<string, AgentLearningSnapshot> = {}
  for (const actor of actors) {
    planningByAgent[actor.id] = actor.lastPlanning
    learningByAgent[actor.id] = snapshotAgentLearning(actor.learning, undefined, tick)
  }

  // Plain JSON clone keeps telemetry detached and transferable across MessagePort.
  return JSON.parse(
    JSON.stringify({
      runId,
      tick,
      activeBubbles: getActiveDialogueBubbles(social, tick),
      dialogueHistory: social.dialogue.history.slice(-64),
      socialSummary: {
        cooperationAllowed: social.coordination.config.cooperationAllowed,
        messagesSent: social.messaging.history.length,
        messagesDelivered,
        messagesRejected: social.messaging.rejectedHistory.length,
        activeAlliances,
        activeCommitments,
        relationships,
        clueProvenanceCount,
      },
      planningByAgent,
      learningByAgent,
      capabilities,
    }),
  ) as SimulationTelemetry
}
