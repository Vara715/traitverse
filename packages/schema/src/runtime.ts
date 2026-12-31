import { z } from 'zod'
import { parseBoundary } from './boundary'
import { DecisionInfluencesSchema, FeatureSnapshotSchema, UtilityFactorsSchema } from './v3/views'
import { ObjectKindSchema, WorldObjectSchema } from '@traitverse/schema/content'
import { AgentIdSchema, ContentIdSchema, ExtentSchema, LIMITS, ObjectIdSchema, PointSchema, RunIdSchema,
  TickSchema, UnitSchema, issue, uniqueIds } from '@traitverse/schema/shared'

export const SimulationCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('addObject'), object: WorldObjectSchema }).strict(),
  z.object({ type: z.literal('removeObject'), objectId: ObjectIdSchema }).strict(),
  z.object({ type: z.literal('stop') }).strict(),
])
export type SimulationCommand = z.infer<typeof SimulationCommandSchema>

export const CommandEnvelopeSchema = z.object({
  runId: RunIdSchema, tick: TickSchema.min(1), sequence: TickSchema.min(1), command: SimulationCommandSchema,
}).strict()
export type CommandEnvelope = z.infer<typeof CommandEnvelopeSchema>

export const ObservationSchema = z.object({
  subject: z.union([AgentIdSchema, ObjectIdSchema]), position: PointSchema, tick: TickSchema, confidence: UnitSchema,
  source: z.discriminatedUnion('type', [
    z.object({ type: z.literal('sight') }).strict(),
    z.object({ type: z.literal('report'), from: AgentIdSchema }).strict(),
  ]),
}).strict()
export type Observation = z.infer<typeof ObservationSchema>

const feasible = z.object({
  feasible: z.literal(true), actionId: ContentIdSchema, utility: z.number().finite().min(-16).max(16),
  factors: UtilityFactorsSchema, influences: DecisionInfluencesSchema.optional(),
}).strict()
export const DecisionRecordSchema = z.object({
  tick: TickSchema, agentId: AgentIdSchema, observations: z.array(ObservationSchema).max(LIMITS.observations),
  selected: ContentIdSchema.nullable(),
  alternatives: z.array(z.discriminatedUnion('feasible', [
    feasible, z.object({ feasible: z.literal(false), actionId: ContentIdSchema, reason: z.enum(['precondition', 'cost', 'cooldown', 'noTarget']) }).strict(),
  ])).max(LIMITS.actions),
}).strict().superRefine((decision, ctx) => {
  uniqueIds(decision.alternatives.map(a => a.actionId), ctx, ['alternatives'], 'actionId')
  if (decision.selected !== null && !decision.alternatives.some(a => a.feasible && a.actionId === decision.selected)) {
    issue(ctx, ['selected'], 'Expected a feasible recorded alternative')
  }
  decision.observations.forEach((o, i) => {
    if (o.tick > decision.tick) issue(ctx, ['observations', i, 'tick'], 'Observation is later than the decision')
  })
})
export type DecisionRecord = z.infer<typeof DecisionRecordSchema>

const stamp = { runId: RunIdSchema, tick: TickSchema, sequence: TickSchema.min(1) }
export const EventSchema = z.discriminatedUnion('type', [
  z.object({ ...stamp, type: z.literal('goalCrossed'), agentId: AgentIdSchema, objectiveId: ContentIdSchema }).strict(),
  z.object({ ...stamp, type: z.literal('decision'), decision: DecisionRecordSchema }).strict(),
  z.object({ ...stamp, type: z.literal('commandApplied'), commandSequence: TickSchema.min(1) }).strict(),
  z.object({ ...stamp, type: z.literal('ended'), reason: z.enum(['completed', 'tickLimit', 'stopped']) }).strict(),
]).superRefine((event, ctx) => {
  if (event.type === 'decision' && event.tick !== event.decision.tick) issue(ctx, ['decision', 'tick'], 'Decision must match event tick')
})
export type Event = z.infer<typeof EventSchema>

const AgentView = z.object({
  id: AgentIdSchema, position: PointSchema, radius: ExtentSchema, energy: UnitSchema,
  result: z.discriminatedUnion('status', [
    z.object({ status: z.literal('active') }).strict(),
    z.object({ status: z.literal('finished'), finishTick: TickSchema }).strict(),
    z.object({ status: z.literal('dnf') }).strict(),
  ]),
  lastDecision: DecisionRecordSchema.nullable(),
}).strict()
const ObjectView = z.object({
  id: ObjectIdSchema, kind: ObjectKindSchema, position: PointSchema,
  width: ExtentSchema, height: ExtentSchema, active: z.boolean(),
}).strict()

const snapshotView = z.object({
  runId: RunIdSchema, tick: TickSchema, status: z.enum(['running', 'ended']),
  v3: FeatureSnapshotSchema.optional(),
  agents: z.array(AgentView).min(2).max(LIMITS.agents), objects: z.array(ObjectView).max(LIMITS.objects),
}).strict().superRefine((snapshot, ctx) => {
  uniqueIds(snapshot.agents.map(a => a.id), ctx, ['agents'], 'id')
  uniqueIds(snapshot.objects.map(o => o.id), ctx, ['objects'], 'id')
  if (snapshot.v3) {
    const ids = new Set(snapshot.agents.map(a => a.id))
    if (snapshot.v3.agents.length !== ids.size || snapshot.v3.agents.some(a => !ids.has(a.agentId))) {
      issue(ctx, ['v3', 'agents'], 'Feature roster must match snapshot')
    }
    const active = snapshot.v3.uncertainty?.active
    if (active && (snapshot.status === 'ended' || active.startTick > snapshot.tick || active.expiresAt <= snapshot.tick)) {
      issue(ctx, ['v3', 'uncertainty'], 'Disturbance outside its active window')
    }
    snapshot.v3.agents.forEach((a, i) => {
      if (a.knowledge?.some(k => k.receivedTick > snapshot.tick)) issue(ctx, ['v3', 'agents', i], 'Future report')
    })
    snapshot.v3.history.forEach((e, i) => {
      if (e.runId !== snapshot.runId || e.tick > snapshot.tick) issue(ctx, ['v3', 'history', i], 'Event outside snapshot')
    })
  }
  snapshot.agents.forEach((agent, i) => {
    if (agent.result.status === 'finished' && agent.result.finishTick > snapshot.tick) {
      issue(ctx, ['agents', i, 'result', 'finishTick'], 'Finish is later than the snapshot')
    }
    if ((agent.result.status === 'dnf' && snapshot.status !== 'ended') ||
      (agent.result.status === 'active' && snapshot.status === 'ended')) issue(ctx, ['agents', i, 'result'], 'Result conflicts with run status')
    if (agent.lastDecision && (agent.lastDecision.agentId !== agent.id || agent.lastDecision.tick > snapshot.tick)) {
      issue(ctx, ['agents', i, 'lastDecision'], 'Decision must belong to this agent at or before the snapshot tick')
    }
  })
})
export type Snapshot = z.infer<typeof snapshotView>
export const SnapshotSchema: z.ZodType<Snapshot, z.ZodTypeDef, unknown> = snapshotView

export const parseSnapshot = (input: unknown): Snapshot => parseBoundary(SnapshotSchema, input, LIMITS.messageBytes)

/** For V1 consumers only. Always checksum the original, full snapshot before projecting. */
export function legacySnapshot(input: unknown): Snapshot {
  const snapshot = parseSnapshot(input)
  delete snapshot.v3
  for (const agent of snapshot.agents) {
    for (const option of agent.lastDecision?.alternatives ?? []) {
      if (option.feasible) delete option.influences
    }
  }
  return snapshot
}
