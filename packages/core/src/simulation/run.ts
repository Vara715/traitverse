import { CommandEnvelopeSchema, LIMITS } from '@traitverse/schema/index'
import type { AgentId, CommandEnvelope, Configuration, Event, RunId, Snapshot, WorldObject } from '@traitverse/schema/index'
import { executeSocialAction } from '../actions/social'
import type { SocialActionExecutionPayload } from '../actions/social'
import { computeEffectiveDimensions } from '../personality/formula'
import { createTemporaryState } from '../personality/state'
import { getEffectiveCapabilities, ingestObservedEvidence, stepLearningDecay } from '../learning'
import type { RecordLearningEpisodeResult } from '../learning'
import { WorldLifecycle } from '../uncertainty/lifecycle'
import { evaluate } from '../world/rules'
import { distanceToRect, solid } from '../physics/movement'
import { defaultSensorConfig, perceiveWorld, headingFromVelocity } from '../perception/sensor'
import { integratePerception } from '../memory/beliefs/store'
import type { BeliefState } from '../memory/beliefs/types'
import { createSocialRuntime, registerSocialAgent, stepSocialRuntime } from '../social'
import { EnvironmentDirector } from './environment'
import { learnFromSocialPerception } from '../social/learning-bridge'
import { RunFeatures, transientState } from './features'
import { execute, steer } from './execution'
import { resolveRunPolicy, runtimeReferences } from './options'
import { isTimedObjectOpen } from '../interactions/puzzle'
import { ScenarioObjectives } from './objectives'
import { editError } from '../world/edits'
import { DECISION_INTERVAL, decide } from './decisions'
import type { DecisionContext, DecisionHook, Intention } from './decisions'
import { byId, copy, spawn } from './model'
import type { Actor } from './model'
import {
  buildMessageWorldView,
  buildPlanningGoals,
  buildScenarioRegistry,
  buildSimulationTelemetry,
  buildSocialRuntimeConfig,
  detectScenarioCapabilities,
  recordActionLearningEpisode,
  recordGoalLearningEpisode,
  recordSocialLearningEpisode,
  restoreSubsystems,
  serializeSubsystems,
} from './subsystems'
import type { SerializedSimulationSubsystems, SimulationTelemetry } from './subsystems'

export interface Rejection {
  type: 'commandRejected'
  runId: RunId
  tick: number
  sequence: number
  commandSequence: number | null
  reason: string
}
export type CoreEvent = Event | Rejection
type Payload<T> = T extends CoreEvent ? Omit<T, 'runId' | 'tick' | 'sequence'> : never

export const EVENT_CAPACITY = LIMITS.frameEvents

export class Run {
  readonly actors
  readonly features
  readonly environment: EnvironmentDirector | null
  readonly worldLifecycle: WorldLifecycle | null
  readonly registry
  readonly socialEntries
  readonly capabilities
  readonly planningGoals
  readonly objectives
  readonly objects: Map<string, WorldObject>
  social
  tick = 0
  ended = false
  mapRevision = 0
  commandSequence = 0
  eventSequence = 0
  pending: CommandEnvelope[] = []
  journal: CommandEnvelope[] = []
  journalFull = false
  hadRejection = false
  outbox: CoreEvent[] = []
  private readonly periodic: Snapshot[] = []
  private readonly periodicBytes: number[] = []
  private checkpointBytes = 0

  replaySnapshots(): Snapshot[] {
    return [...this.periodic.filter(s => s.tick < this.tick), this.snapshot()]
  }

  private checkpoint() {
    const bounds = this.config.runtime?.extensions?.longDuration
    if (!bounds?.enabled || this.ended || this.tick > LIMITS.replayTicks ||
        this.tick % bounds.checkpointIntervalTicks !== 0) return
    const frame = this.snapshot()
    const frameBytes = JSON.stringify(frame).length
    this.periodic.push(frame)
    this.periodicBytes.push(frameBytes)
    // Snapshots contain only ASCII identifiers. Reserve room for commands,
    // configuration and a final checkpoint even on dense ten-agent maps.
    this.checkpointBytes += frameBytes
    while (this.periodic.length >= Math.min(bounds.maxCheckpoints, LIMITS.checkpoints) ||
           this.checkpointBytes > LIMITS.replayBytes / 2) {
      this.periodic.shift()
      this.checkpointBytes -= this.periodicBytes.shift() ?? 0
    }
  }
  private staged: Payload<CoreEvent>[] | null = null

  readonly config: Configuration
  readonly id: RunId
  private readonly hook: DecisionHook | undefined

  constructor(config: Configuration, id: RunId, hook?: DecisionHook) {
    this.config = config
    this.id = id
    if (hook && config.runtime?.policy) throw new Error('Cannot override a recorded policy')
    this.hook = hook ?? resolveRunPolicy(config).hook
    this.features = RunFeatures.create(config, id)
    this.actors = spawn(config, id)
    this.capabilities = detectScenarioCapabilities(config)
    const built = buildScenarioRegistry(config)
    this.registry = built.registry
    this.socialEntries = built.socialEntries
    this.planningGoals = this.capabilities.planningEnabled ? buildPlanningGoals(config) : []
    this.social = createSocialRuntime(buildSocialRuntimeConfig(config, id))
    for (const actor of this.actors) registerSocialAgent(this.social, actor.id)
    this.objectives = new ScenarioObjectives(config, id, this.actors)
    this.objects = new Map(config.scenario.objects.map(obj => [obj.id, obj]))
    this.environment = config.environment && this.features
      ? new EnvironmentDirector({ ...config.environment, seed: config.seed }, this.actors, this.features) : null
    this.features?.initialize(this.actors)
    const options = this.features?.options
    this.worldLifecycle = !this.environment && options?.experiments.uncertainty && options.uncertainty.environmentVariability &&
      options.uncertainty.world?.mode !== 'disabled' ? new WorldLifecycle(this) : null
  }

  private emit(payload: Payload<CoreEvent>) {
    if (this.staged) this.staged.push(payload)
    else this.publish(payload)
  }

  private publish(payload: Payload<CoreEvent>) {
    if (this.outbox.length === EVENT_CAPACITY) {
      // Reserve delivery of first crossings and the termination tick even
      // when a consumer stops polling. Evict inspection samples first.
      let index = this.outbox.findIndex(e => e.type === 'decision')
      if (index < 0) index = this.outbox.findIndex(e => e.type !== 'goalCrossed' && e.type !== 'ended')
      this.outbox.splice(index, 1)
    }
    this.outbox.push({ ...payload, runId: this.id, tick: this.tick, sequence: ++this.eventSequence })
  }

  reject(commandSequence: number | null, reason: string) {
    this.hadRejection = true
    this.emit({ type: 'commandRejected', commandSequence, reason })
  }

  dispatch(input: CommandEnvelope) {
    const parsed = CommandEnvelopeSchema.safeParse(input)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!
      this.reject(null, issue.path.join('.') + ' ' + issue.message)
      return
    }
    const envelope = parsed.data
    let reason: string | undefined
    if (envelope.runId !== this.id) reason = 'Command belongs to another run'
    else if (this.ended) reason = 'Run has ended'
    else if (envelope.tick !== this.tick + 1) reason = 'Expected a command for the next tick'
    else if (envelope.sequence <= this.commandSequence) reason = 'Sequence must increase'
    else if (this.environment && envelope.command.type !== 'stop') reason = 'Environment geometry is scenario-owned'
    else if (this.pending.length >= LIMITS.commands) reason = 'Command queue is full'
    if (reason) this.reject(envelope.sequence, reason)
    else {
      this.commandSequence = envelope.sequence
      this.pending.push(envelope)
    }
  }

  private applyCommands() {
    let stopped = false
    for (const envelope of this.pending) {
      const command = envelope.command
      const reason = stopped ? 'Run has stopped'
        : command.type === 'stop' && !this.objectives.rules.endConditions.allowManualStop ? 'Manual stop disabled by scenario'
        : command.type === 'addObject' && this.worldLifecycle?.world.obstructsExit(command.object)
          ? 'Object obstructs a temporary barrier exit'
        : command.type === 'removeObject' && runtimeReferences(this.config, command.objectId.slice('object:'.length))
          ? 'Object is required by runtime rules' : editError(command, this.config, this.objects, this.actors)
      if (reason) {
        this.reject(envelope.sequence, reason)
        continue
      }
      if (command.type === 'stop') stopped = true
      else {
        if (command.type === 'addObject') this.objects.set(command.object.id, command.object)
        else {
          this.objects.delete(command.objectId.slice('object:'.length))
        }
        this.mapRevision++
      }
      if (this.journal.length < LIMITS.commands) this.journal.push(envelope)
      else this.journalFull = true
      this.emit({ type: 'commandApplied', commandSequence: envelope.sequence })
    }
    this.pending = []
    return stopped
  }

  private end(reason: 'stopped' | 'completed' | 'tickLimit') {
    this.ended = true
    for (const actor of this.actors) if (actor.result.status === 'active') actor.result = { status: 'dnf' }
    this.emit({ type: 'ended', reason })
  }

  private feedback(actor: Actor, result: RecordLearningEpisodeResult) {
    this.features?.feedback(actor, result)
  }

  private runSocialAction(
    actor: Actor,
    intention: Intention,
    worldView: ReturnType<typeof buildMessageWorldView>,
    beliefStates: ReadonlyMap<AgentId, BeliefState>,
  ): boolean {
    const spec = intention.social
    if (!spec) return false
    const action = intention.entry.definition
    const actorsById = new Map(this.actors.map(a => [a.id, a]))
    let payload: SocialActionExecutionPayload | null = null

    switch (spec.socialKind) {
      case 'proposeAlliance':
        if (spec.targetAgentId && spec.commitmentSpec) {
          payload = {
            socialKind: 'proposeAlliance',
            actorId: actor.id,
            targetAgentId: spec.targetAgentId,
            scope: 'objective',
            objectiveId: spec.gateId ?? null,
            commitmentSpec: spec.commitmentSpec,
            expectedCooperationGain: 0.9,
            expectedCost: Math.min(1, action.energyCost * 2 + action.durationTicks / 60),
            terms: spec.gateId ? `Coordinate on ${spec.gateId}` : 'Team objective',
            ttlTicks: 90,
          }
        }
        break
      case 'acceptProposal':
        if (spec.proposalId) {
          payload = {
            socialKind: 'acceptProposal',
            actorId: actor.id,
            proposalId: spec.proposalId,
            reason: spec.reason ?? 'accepted',
          }
        }
        break
      case 'refuseProposal':
        if (spec.proposalId) {
          payload = {
            socialKind: 'refuseProposal',
            actorId: actor.id,
            proposalId: spec.proposalId,
            reason: spec.reason ?? 'solo preference',
          }
        }
        break
      case 'departAlliance':
        if (spec.allianceId) {
          payload = {
            socialKind: 'departAlliance',
            actorId: actor.id,
            allianceId: spec.allianceId,
            reason: spec.reason ?? 'replan',
          }
        }
        break
      case 'shareClue':
        if (spec.targetAgentId && spec.clueSubject) {
          payload = {
            socialKind: 'shareClue',
            actorId: actor.id,
            targetAgentId: spec.targetAgentId,
            subject: spec.clueSubject,
            senderBeliefs: actor.memory,
            recipientBeliefs: beliefStates.get(spec.targetAgentId),
          }
        }
        break
      case 'request':
        if (spec.targetAgentId) {
          payload = {
            socialKind: 'request',
            actorId: actor.id,
            targetAgentId: spec.targetAgentId,
            requestKind: spec.gateId ? 'syncPosition' : 'shareClue',
            note: spec.gateId ? `help ${spec.gateId}` : 'request assistance',
          }
        }
        break
      case 'offer':
        if (spec.targetAgentId) {
          payload = {
            socialKind: 'offer',
            actorId: actor.id,
            targetAgentId: spec.targetAgentId,
            offerKind: 'helpSwitch',
            note: 'ready to assist',
          }
        }
        break
      case 'acknowledge': {
        const inbox = this.social.messaging.inboxByAgent.get(actor.id) ?? []
        const latest = inbox[0]
        if (latest) {
          payload = {
            socialKind: 'acknowledge',
            actorId: actor.id,
            targetAgentId: latest.from,
            inReplyTo: latest.id,
            status: 'received',
            reason: 'acknowledged',
          }
        }
        break
      }
      case 'syncPosition':
        payload = { socialKind: 'syncPosition', actorId: actor.id }
        break
      case 'syncHold':
        payload = { socialKind: 'syncHold', actorId: actor.id }
        break
    }

    if (!payload) return false
    const invalid = this.features?.intelligenceEnabled && (actor.stats.energy < action.energyCost ||
      !evaluate(action.precondition, actor.stats, this.objects, o => distanceToRect(actor.position, o) <= actor.radius))
    const result = invalid ? { status: 'rejected' as const, reason: 'precondition' }
      : this.features?.fails(actor, this.tick, action.id) ? { status: 'rejected' as const, reason: 'uncertainty' }
      : executeSocialAction(this.social, payload, this.tick, worldView)
    if (result.status === 'rejected') {
      actor.lastFailure = { tick: this.tick, actionId: action.id, reason: result.reason ?? 'socialRejected' }
      if (this.config.runtime?.adaptive || this.features?.learningEnabled) {
        const failures = Math.min(3, (actor.failures.get(action.id) ?? 0) + 1)
        actor.failures.set(action.id, failures)
        actor.cooldown.set(action.id, this.tick + DECISION_INTERVAL * (1 + failures))
      }
      this.feedback(actor, recordSocialLearningEpisode(actor, {
        tick: this.tick,
        actionId: action.id,
        counterpartId: spec.targetAgentId,
        outcome: 'failure',
        cooperative: spec.socialKind !== 'refuseProposal' && spec.socialKind !== 'departAlliance',
        tags: ['solo', 'setback'],
        eventSequence: this.eventSequence,
        detail: `${spec.socialKind} rejected: ${result.reason ?? 'unknown'}`,
      }))
      return false
    }

    // Apply authored action cost, duration, cooldown, and route (for syncPosition).
    if (this.config.runtime?.adaptive || this.features?.learningEnabled) actor.failures.delete(action.id)
    if (spec.socialKind === 'acknowledge') {
      const inbox = this.social.messaging.inboxByAgent.get(actor.id)
      if (inbox && inbox.length > 0) inbox.shift()
    }
    actor.stats = {
      ...actor.stats,
      energy: Math.max(0, Math.min(1, actor.stats.energy - action.energyCost)),
    }
    actor.lastAction = action
    actor.lastActionTargetId = null
    actor.remaining = action.durationTicks
    actor.cooldown.set(action.id, this.tick + Math.max(action.durationTicks, intention.social?.socialKind === 'shareClue' ? 12 : 0))
    if (spec.socialKind === 'syncPosition') {
      actor.route = intention.route
    } else if (spec.socialKind === 'syncHold') {
      actor.route = null
      actor.velocity = { x: 0, y: 0 }
    }

    const cooperative = spec.socialKind !== 'refuseProposal' && spec.socialKind !== 'departAlliance'
    const tags = spec.socialKind === 'shareClue'
      ? ['cooperative', 'shared-info']
      : cooperative
        ? ['cooperative', 'alliance']
        : ['solo', 'competitive']
    this.feedback(actor, recordSocialLearningEpisode(actor, {
      tick: this.tick,
      actionId: action.id,
      counterpartId: spec.targetAgentId,
      outcome: 'success',
      cooperative,
      tags,
      eventSequence: this.eventSequence,
      detail: result.dialogue?.text ?? `${spec.socialKind} applied`,
    }))
    if (spec.socialKind === 'acceptProposal' && spec.targetAgentId) {
      const proposer = actorsById.get(spec.targetAgentId)
      if (proposer) {
        this.feedback(proposer, recordSocialLearningEpisode(proposer, {
          tick: this.tick,
          actionId: action.id,
          counterpartId: actor.id,
          outcome: 'success',
          cooperative: true,
          tags: ['cooperative', 'alliance'],
          eventSequence: this.eventSequence,
          detail: result.dialogue?.text ?? 'Proposal accepted',
        }))
      }
    }
    return false
  }

  step() {
    if (this.ended) return
    this.staged = []
    try {
      this.advance()
      this.worldLifecycle?.settle(this)
      this.checkpoint()
      for (const payload of this.staged) this.publish(payload)
    } finally {
      this.staged = null
    }
  }

  private readonly respawnAt = new Map<string, number>()

  private updateTimedResources() {
    for (const spec of this.config.runtime?.extensions?.timedObjects ?? []) {
      const object = this.objects.get(spec.objectId)
      if (spec.kind !== 'resource' || object?.kind !== 'resource') continue
      const active = isTimedObjectOpen(spec, this.tick) && this.tick >= (this.respawnAt.get(object.id) ?? 0)
      if (object.active !== active) {
        this.objects.set(object.id, { ...object, active })
        this.mapRevision++
      }
    }
  }

  private advance() {
    // 1. Tick increment & queued authoritative commands
    this.tick++
    if (this.applyCommands()) {
      this.objectives.evaluateRoster(this.tick, this.actors, this.objects, true)
      this.end('stopped')
      return
    }
    if (this.environment) {
      const { changed, crossings } = this.environment.advance(this.social, this.objects)
      if (changed) this.mapRevision++
      for (const actor of this.actors) {
        if (actor.lastDecision?.tick !== this.tick) continue
        this.features?.decision(actor.lastDecision)
        this.emit({ type: 'decision', decision: actor.lastDecision })
      }
      for (const crossing of crossings) this.emit({ type: 'goalCrossed', ...crossing })
      if (this.actors.every(a => a.result.status === 'finished')) this.end('completed')
      else if (this.tick === (this.config.scenario.tickLimit ?? LIMITS.tick)) this.end('tickLimit')
      return
    }
    this.updateTimedResources()
    const decisionTick = (this.tick - 1) % DECISION_INTERVAL === 0
    if (decisionTick && this.features?.options.experiments.uncertainty) {
      for (const actor of this.actors) {
        if (this.objectives.isActive(actor)) actor.sightScale = this.features.sightScale(actor, this.tick)
      }
    }
    this.worldLifecycle?.advance(this, DECISION_INTERVAL)
    for (const actor of this.actors) actor.remaining = Math.max(0, actor.remaining - 1)
    const objects = [...this.objects.values()].sort(byId)
    let walls = objects.filter(solid)
    const active = this.actors.filter(a => this.objectives.isActive(a))
    const { width, height, tickLimit } = this.config.scenario
    const offset = (this.tick - 1) % this.actors.length
    const priority = this.actors.slice(offset).concat(this.actors.slice(0, offset)).filter(a => this.objectives.isActive(a))

    // 2. Social runtime tick (decay, message delivery, clue integration, proposal/sync checks)
    const beliefStates = new Map<AgentId, BeliefState>(this.actors.map(a => [a.id, a.memory]))
    const worldView = buildMessageWorldView(
      this.actors,
      objects,
      this.social.messaging.config.requireLineOfSight,
      (actor) => this.objectives.isActive(actor),
    )
    const socialStep = stepSocialRuntime(this.social, this.tick, worldView, { beliefStates })
    if (socialStep.fulfilledCommitments.length > 0) {
      const actorsById = new Map(this.actors.map(a => [a.id, a]))
      for (const commitment of socialStep.fulfilledCommitments) {
        for (const agentId of commitment.participantIds) {
          const participant = actorsById.get(agentId)
          if (!participant) continue
          const partnerId = commitment.participantIds.find(id => id !== agentId) ?? null
          this.feedback(participant, recordSocialLearningEpisode(participant, {
            tick: this.tick,
            actionId: 'social_sync_hold',
            counterpartId: partnerId,
            outcome: 'success',
            cooperative: true,
            tags: ['cooperative', 'alliance'],
            eventSequence: this.eventSequence,
            detail: `Synchronized commitment ${commitment.id} fulfilled`,
          }))
        }
      }
    }

    // 3. Learning decay & emergence hysteresis check
    for (const actor of this.actors) {
      const transitions = stepLearningDecay(actor.learning, this.tick)
      this.features?.emergence(actor, transitions)
    }

    this.features?.decay(this.tick, tickLimit)
    const adaptive = this.config.runtime?.adaptive === true
    const contextualLearning = adaptive || this.features?.learningEnabled === true
    const confirmMovement = contextualLearning || Boolean(this.features?.options.experiments.transientStates &&
      this.features.options.transientStates.maxChange)
    // 4. Decision cadence: perception -> belief update -> decision/planning/social -> execution
    if (decisionTick) {
      const world = { width, height, objects, agents: this.actors }
      const useExtended = this.capabilities.socialEnabled || this.capabilities.planningEnabled
      const decisionContext: DecisionContext | undefined = useExtended
        ? {
            socialRuntime: this.social,
            socialEntries: this.socialEntries,
            worldView,
            planningGoals: this.planningGoals,
          }
        : undefined
      const offers = new Map(active.map(actor => {
        // Apply only prior experience at the decision boundary. The resulting
        // profile stays fixed until the next round, including steering ticks.
        if (contextualLearning) {
          const { runtimeConfig, traitChanges, practice } = actor.learning
          actor.abilities = getEffectiveCapabilities(actor.personalityConfig.capabilities, practice).values
          if (adaptive && !this.features?.options.experiments.traits) {
            const state = createTemporaryState(transientState(actor, this.tick))
            actor.dimensions = computeEffectiveDimensions(runtimeConfig, { traitChanges, context: { state } }).values
          }
        }
        const modifiers = this.features?.modifiers(actor, this.tick)
        const sensor = defaultSensorConfig(actor.radius)
        const range = sensor.range * (0.5 + actor.abilities.perceptionRange) * actor.sightScale
        const frame = perceiveWorld({ id: actor.id, position: actor.position, radius: actor.radius,
          heading: headingFromVelocity(actor.velocity) }, world, this.tick, { ...sensor, range })
        if (this.features?.learningEnabled) {
          for (const { object, observation } of frame.objects) {
            const prior = actor.memory.objects.get(`object:${object.id}`)
            if (!prior || prior.object.active === object.active) continue
            ingestObservedEvidence(actor.learning, {
              tick: this.tick, observedTick: observation.tick, subjectId: observation.subject,
              source: 'sight', eventType: 'stateChange', rawConfidence: observation.confidence,
            })
          }
        }
        if (this.features?.options.experiments.socialKnowledge && this.features.learningEnabled) {
          learnFromSocialPerception(this.social, actor.learning, frame, this.tick)
        }
        integratePerception(actor.memory, frame, actor.radius)
        const worldActions = this.features?.options.experiments.worldActions ? this.features.options.worldActions : undefined
        const ctx = { ...decisionContext, worldActions, modifiers, learning: actor.learning, adaptive, contextualLearning, abilities: actor.abilities }
        const { record, evidence, intention, planning } = decide(actor, this.registry, this.tick, this.hook, ctx)
        actor.lastDecision = record
        actor.lastEvidence = evidence
        actor.lastPlanning = planning
        return [actor, intention]
      }))
      const reserved = new Set<string>()
      // Use decision-round rotation for interactions. A cadence divisible by
      // the agent count would otherwise always select the same first actor.
      const round = Math.floor((this.tick - 1) / DECISION_INTERVAL) % this.actors.length
      let changed = false
      for (const actor of this.actors.slice(round).concat(this.actors.slice(0, round))) {
        if (!offers.has(actor)) continue
        const intention = offers.get(actor)!
        if (intention?.social) {
          this.runSocialAction(actor, intention, worldView, beliefStates)
          continue
        }
        const features = this.features
        const override = features?.options.experiments.worldActions && intention?.target
          ? features.options.worldActions.find(row => row.actionId === intention.entry.definition.id &&
            row.targetObjectId === intention.target?.id) : undefined
        const fails = features && intention && (features.options.experiments.uncertainty || override)
          ? () => features.fails(actor, this.tick, intention.entry.definition.id) ||
            (!!override && override.successProbability < 1 && actor.streams.get('world').next() >= override.successProbability)
          : undefined
        if (execute(actor, intention, this.tick, this.objects, this.actors, reserved, summary => {
          if (override && features) {
            const failed = summary.reason === 'uncertainty'
            if (summary.applied || failed) actor.cooldown.set(override.actionId, Math.max(
              actor.cooldown.get(override.actionId) ?? 0, this.tick + override.cooldownTicks))
            features.record(this.tick, actor.id, { type: 'worldAction', actionId: override.actionId,
              target: `object:${override.targetObjectId}`, outcome: summary.applied ? 'applied' : failed ? 'failed' : 'blocked' })
          }
          if (summary.actionId && summary.actionKind) {
            // Selecting a destination does not prove that movement succeeded.
            if (confirmMovement && summary.applied && (summary.actionKind === 'navigate' || summary.actionKind === 'explore')) return
            this.feedback(actor, recordActionLearningEpisode(actor, {
              adaptive: contextualLearning,
              penalizeFailures: this.features?.learningEnabled === true,
              tick: this.tick,
              actionId: summary.actionId,
              actionKind: summary.actionKind,
              targetId: summary.targetId,
              targetKind: summary.targetKind,
              outcome: summary.applied ? 'success' : 'failure',
              eventSequence: this.eventSequence,
              detail: summary.applied
                ? `Applied ${summary.actionId}${summary.targetId ? ` on ${summary.targetId}` : ''}`
                : `Rejected ${summary.actionId}: ${summary.reason ?? 'unknown'}`,
              isCooperative: summary.actionId.startsWith('team-switch--'),
            }))
          }
        }, (entryActor) => this.objectives.actorView(entryActor), fails)) {
          this.mapRevision++
          changed = true
        }
      }
      if (changed) walls = [...this.objects.values()].filter(solid)
    }

    // 5. Physics & steering
    const paths = new Map(priority.map(a => [a, steer(a, this.tick, walls, this.actors, actionId => {
      this.feedback(a, recordActionLearningEpisode(a, {
        tick: this.tick,
        actionId,
        actionKind: 'navigate',
        adaptive: contextualLearning,
        targetId: a.lastActionTargetId,
        targetKind: contextualLearning ? a.lastEvidence?.knownObjects.find(o => o.id === a.lastActionTargetId)?.kind ?? null : null,
        outcome: 'failure',
        eventSequence: this.eventSequence,
        detail: `Stuck while executing ${actionId}`,
      }))
    })]))

    if (confirmMovement) {
      for (const actor of active) {
        if (actor.lastDecision?.tick !== this.tick || actor.lastAction?.handler !== 'move' ||
            actor.lastDecision.selected !== actor.lastAction.id || actor.lastFailure?.tick === this.tick) continue
        const origin = paths.get(actor)?.[0]
        if (!origin || Math.hypot(actor.position.x - origin.x, actor.position.y - origin.y) <= actor.radius * 0.05) continue
        const actionId = actor.lastAction.id
        const targetId = actor.lastActionTargetId
        const discovery = this.tick > 1 && actor.lastDecision.observations.some(o =>
          o.subject.startsWith('object:') && actor.memory.objects.get(o.subject as `object:${string}`)?.firstSeenTick === this.tick)
        this.feedback(actor, recordActionLearningEpisode(actor, {
          adaptive: true, discovery, tick: this.tick, actionId, targetId,
          actionKind: this.registry.find(entry => entry.definition.id === actionId)?.kind ?? 'navigate',
          targetKind: actor.lastEvidence?.knownObjects.find(o => o.id === targetId)?.kind ?? null,
          outcome: 'success', eventSequence: this.eventSequence,
          detail: `Moved with ${actionId}${targetId ? ` toward ${targetId}` : ''}`,
        }))
      }
    }

    // 6. Emit decision events
    for (const actor of active) {
      if (actor.lastDecision?.tick === this.tick) {
        this.features?.decision(actor.lastDecision)
        this.emit({ type: 'decision', decision: actor.lastDecision })
      }
    }

    // 7. Objectives & goal crossings
    const actorsById = new Map(this.actors.map(a => [a.id, a]))
    for (const spec of this.config.runtime?.extensions?.timedObjects ?? []) {
      if (spec.kind === 'resource' && objects.some(o => o.id === spec.objectId && o.active) &&
          !this.objects.get(spec.objectId)?.active) this.respawnAt.set(spec.objectId, this.tick + spec.respawnCooldownTicks)
    }
    const crossings = this.config.runtime?.ruleset
      ? this.objectives.evaluateRoster(
          this.tick,
          this.actors,
          this.objects,
          false,
          this.tick === (tickLimit ?? LIMITS.tick),
          () => { this.mapRevision++ },
        )
      : this.objectives.advance(this.tick, paths, [...this.objects.values()])
    for (const crossing of crossings) {
      this.emit({ type: 'goalCrossed', agentId: crossing.agentId, objectiveId: crossing.objectiveId })
      const finisher = actorsById.get(crossing.agentId)
      if (finisher) {
        this.feedback(finisher, recordGoalLearningEpisode(finisher, {
          tick: this.tick,
          objectiveId: crossing.objectiveId,
          eventSequence: this.eventSequence,
          isFinish: crossing.objectiveId === 'finish',
        }))
      }
    }

    // 8. End conditions
    if (this.objectives.endReason) this.end(this.objectives.endReason)
    else if (!this.config.runtime?.ruleset && this.actors.every(a => a.result.status === 'finished')) this.end('completed')
    else if (this.tick === (tickLimit ?? LIMITS.tick)) this.end('tickLimit')
  }

  snapshot(): Snapshot {
    return copy({ runId: this.id, tick: this.tick, status: this.ended ? 'ended' : 'running',
      ...(this.features ? { v3: {
        ...this.features.snapshot(this.tick, this.actors, this.social),
        ...(this.environment ? { environment: this.environment.snapshot(this.social) } : {}),
        ...(this.worldLifecycle ? { uncertainty: this.worldLifecycle.snapshot() } : {}),
      } } : {}),
      agents: this.actors.map(a => ({ id: a.id, position: a.position, radius: a.radius, energy: a.stats.energy,
        result: a.result, lastDecision: a.lastDecision })),
      objects: [...this.objects.values()].sort(byId).map(o => ({
        id: `object:${o.id}` as const, kind: o.kind, position: o.position, width: o.width, height: o.height, active: o.active,
      })) })
  }

  telemetry(): SimulationTelemetry {
    const data = buildSimulationTelemetry(this.id, this.tick, this.capabilities, this.social, this.actors)
    return this.objectives.report ? { ...data, rankings: this.objectives.report } : data
  }

  serializeSubsystems(): SerializedSimulationSubsystems {
    return serializeSubsystems(this.id, this.tick, this.social, this.actors)
  }

  restoreSubsystems(data: SerializedSimulationSubsystems): void {
    this.social = restoreSubsystems(data, this.actors)
    this.tick = data.tick
  }

  drain() {
    const result = this.outbox
    this.outbox = []
    return copy(result)
  }
}
