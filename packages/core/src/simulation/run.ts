import { CommandEnvelopeSchema, LIMITS } from '@traitverse/schema/index'
import type { CommandEnvelope, Configuration, Event, RunId, Snapshot, WorldObject } from '@traitverse/schema/index'
import { solid } from '../physics/movement'
import { createActionRegistry } from '../actions/registry'
import { perceiveWorld, headingFromVelocity } from '../perception/sensor'
import { integratePerception } from '../memory/beliefs/store'
import { execute, steer } from './execution'
import { ScenarioObjectives } from './objectives'
import { editError } from '../world/edits'
import { DECISION_INTERVAL, decide } from './decisions'
import type { DecisionHook } from './decisions'
import { byId, copy, spawn } from './model'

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
  readonly registry
  readonly objectives
  readonly objects: Map<string, WorldObject>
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
  private staged: Payload<CoreEvent>[] | null = null

  readonly config: Configuration
  readonly id: RunId
  private readonly hook: DecisionHook | undefined

  constructor(config: Configuration, id: RunId, hook?: DecisionHook) {
    this.config = config
    this.id = id
    this.hook = hook
    this.actors = spawn(config)
    this.registry = createActionRegistry(config.actions)
    this.objectives = new ScenarioObjectives(config, id, this.actors)
    this.objects = new Map(config.scenario.objects.map(obj => [obj.id, obj]))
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
      const reason = stopped ? 'Run has stopped' : editError(command, this.config, this.objects, this.actors)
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

  step() {
    if (this.ended) return
    this.staged = []
    try {
      this.advance()
      for (const payload of this.staged) this.publish(payload)
    } finally {
      this.staged = null
    }
  }

  private advance() {
    this.tick++
    if (this.applyCommands()) { this.end('stopped'); return }
    for (const actor of this.actors) actor.remaining = Math.max(0, actor.remaining - 1)
    const objects = [...this.objects.values()].sort(byId)
    let walls = objects.filter(solid)
    const active = this.actors.filter(a => a.result.status === 'active')
    const { width, height, tickLimit } = this.config.scenario
    const offset = (this.tick - 1) % this.actors.length
    const priority = this.actors.slice(offset).concat(this.actors.slice(0, offset)).filter(a => a.result.status === 'active')
    if ((this.tick - 1) % DECISION_INTERVAL === 0) {
      const world = { width, height, objects, agents: this.actors }
      const offers = new Map(active.map(actor => {
        const frame = perceiveWorld({ id: actor.id, position: actor.position, radius: actor.radius,
          heading: headingFromVelocity(actor.velocity) }, world, this.tick)
        integratePerception(actor.memory, frame, actor.radius)
        const { record, evidence, intention } = decide(actor, this.registry, this.tick, this.hook)
        actor.lastDecision = record
        actor.lastEvidence = evidence
        return [actor, intention]
      }))
      const reserved = new Set<string>()
      // Use decision-round rotation for interactions. A cadence divisible by
      // the agent count would otherwise always select the same first actor.
      const round = Math.floor((this.tick - 1) / DECISION_INTERVAL) % this.actors.length
      let changed = false
      for (const actor of this.actors.slice(round).concat(this.actors.slice(0, round))) {
        if (offers.has(actor) && execute(actor, offers.get(actor)!, this.tick, this.objects, this.actors, reserved)) {
          this.mapRevision++
          changed = true
        }
      }
      if (changed) walls = [...this.objects.values()].filter(solid)
    }
    const paths = new Map(priority.map(a => [a, steer(a, this.tick, walls, this.actors)]))
    for (const actor of active) {
      if (actor.lastDecision?.tick === this.tick) this.emit({ type: 'decision', decision: actor.lastDecision })
    }
    for (const crossing of this.objectives.advance(this.tick, paths, [...this.objects.values()])) {
      this.emit({ type: 'goalCrossed', agentId: crossing.agentId, objectiveId: crossing.objectiveId })
    }
    if (this.actors.every(a => a.result.status === 'finished')) this.end('completed')
    else if (this.tick === (tickLimit ?? LIMITS.tick)) this.end('tickLimit')
  }

  snapshot(): Snapshot {
    return copy({ runId: this.id, tick: this.tick, status: this.ended ? 'ended' : 'running',
      agents: this.actors.map(a => ({ id: a.id, position: a.position, radius: a.radius, energy: a.stats.energy,
        result: a.result, lastDecision: a.lastDecision })),
      objects: [...this.objects.values()].sort(byId).map(o => ({
        id: `object:${o.id}` as const, kind: o.kind, position: o.position, width: o.width, height: o.height, active: o.active,
      })) })
  }

  drain() {
    const result = this.outbox
    this.outbox = []
    return copy(result)
  }
}
