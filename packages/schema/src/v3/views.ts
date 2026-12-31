import { z } from 'zod'
import { AgentIdSchema, ContentIdSchema as id, LIMITS, ObjectIdSchema, RunIdSchema,
  SignedSchema, TickSchema, UnitSchema, integer, issue, uniqueIds } from '../shared'
import { ActionKnowledgeSchema, TraitValuesSchema, TransientStateSchema } from './options'
import { UncertaintyKindSchema } from './world'
import { STREAM_NAMES, V3_LIMITS, V3_VERSION } from './keys'

export const UtilityFactorsSchema = z.object({
  progress: SignedSchema, personality: SignedSchema, learned: SignedSchema, social: SignedSchema,
  information: SignedSchema, cost: SignedSchema, uncertainty: SignedSchema, repeatedFailure: SignedSchema, noise: SignedSchema,
}).strict()
const subject = z.union([AgentIdSchema, ObjectIdSchema])
export const SocialKnowledgeSchema = z.object({
  subject, from: AgentIdSchema, observedTick: TickSchema, receivedTick: TickSchema,
  confidence: UnitSchema, hops: integer(8),
}).strict().refine(row => row.observedTick <= row.receivedTick, 'Report precedes observation')
export type SocialKnowledge = z.infer<typeof SocialKnowledgeSchema>

// Sub-contributions already included in the nine compatibility factors.
export const DecisionInfluencesSchema = z.object({
  personality: SignedSchema, interactions: SignedSchema, state: SignedSchema,
  choice: SignedSchema, learned: SignedSchema,
}).strict()

export const DecisionExplanationSchema = z.object({
  selected: z.object({
    actionId: id, utility: z.number().finite().min(-16).max(16), factors: UtilityFactorsSchema,
    influences: DecisionInfluencesSchema.optional(),
  }).strict().nullable(),
  observedSubjects: z.array(subject).max(V3_LIMITS.evidence),
  alternativesConsidered: integer(LIMITS.actions),
}).strict()
export type DecisionExplanation = z.infer<typeof DecisionExplanationSchema>

const disturbance = z.object({
  kind: UncertaintyKindSchema, target: ObjectIdSchema, startTick: TickSchema,
  expiresAt: z.number().int().nonnegative().safe(),
  category: z.enum(['environmental', 'personal', 'shared']), probability: UnitSchema, draw: UnitSchema,
  recipients: z.array(AgentIdSchema).max(LIMITS.agents),
}).strict()

// A separate sequence keeps optional diagnostics out of the V1 event and learning order.
const change = z.discriminatedUnion('type', [
  z.object({ type: z.literal('uncertaintySampled'), stream: z.enum(STREAM_NAMES), value: UnitSchema }).strict(),
  disturbance.extend({ type: z.literal('uncertaintyLifecycle'),
    phase: z.enum(['started', 'expired', 'superseded', 'ended']) }),
  z.object({ type: z.literal('executionFailed'), actionId: id, probability: UnitSchema, draw: UnitSchema }).strict(),
  z.object({ type: z.literal('traitChanged'), traitId: id, before: UnitSchema, after: UnitSchema,
    cause: z.enum(['drift', 'emergence', 'evolution', 'carryover']) }).strict(),
  z.object({ type: z.literal('stateChanged'), state: TransientStateSchema.keyof(), before: UnitSchema, after: UnitSchema }).strict(),
  z.object({ type: z.literal('actionLearned'), actionId: id, reward: SignedSchema, value: SignedSchema }).strict(),
  z.object({ type: z.literal('knowledgeReceived'), report: SocialKnowledgeSchema }).strict(),
  z.object({ type: z.literal('worldAction'), actionId: id, target: ObjectIdSchema,
    outcome: z.enum(['applied', 'failed', 'blocked']) }).strict(),
  z.object({ type: z.literal('decisionExplained'), explanation: DecisionExplanationSchema }).strict(),
  z.object({ type: z.literal('roundCompleted'), tournamentId: id, round: integer(V3_LIMITS.rounds).min(1) }).strict(),
])
export type FeatureChange = z.infer<typeof change>
export const FeatureChangeSchema: z.ZodType<FeatureChange, z.ZodTypeDef, unknown> = change
const event = z.object({
  runId: RunIdSchema, tick: TickSchema, sequence: z.number().int().positive().safe(),
  agentId: AgentIdSchema, change: FeatureChangeSchema,
}).strict().superRefine((value, ctx) => {
  if (value.change.type === 'knowledgeReceived' && value.change.report.receivedTick !== value.tick) {
    issue(ctx, ['change', 'report'], 'Report must match event tick')
  }
})
export type FeatureEvent = z.infer<typeof event>
export const FeatureEventSchema: z.ZodType<FeatureEvent, z.ZodTypeDef, unknown> = event

const agent = z.object({
  agentId: AgentIdSchema, traits: TraitValuesSchema.optional(), transientStates: TransientStateSchema.optional(),
  strain: z.object({ mentalFatigue: UnitSchema, perceivedUrgency: UnitSchema }).strict().optional(),
  learning: ActionKnowledgeSchema.optional(), knowledge: z.array(SocialKnowledgeSchema).max(V3_LIMITS.knowledge).optional(),
}).strict()
export type FeatureAgentView = z.infer<typeof agent>
const environment = z.object({
  checksum: z.string().regex(/^[0-9a-f]{8}$/),
  agents: z.array(z.object({
    agentId: AgentIdSchema, plan: z.array(z.object({ actionId: id, target: id.nullable() }).strict()).max(16),
    strategy: id.nullable(), role: z.enum(['coordinator', 'anchor']).nullable(), partner: AgentIdSchema.nullable(),
    phase: z.enum(['proposed', 'accepted', 'fulfilled', 'fallback']).nullable(),
    replans: TickSchema, nodes: integer(512), invalidation: id.nullable(),
    inventory: z.array(z.object({ itemId: id, quantity: TickSchema }).strict()).max(32),
    clues: z.array(id).max(64),
    relationships: z.array(z.object({ peer: AgentIdSchema, trust: UnitSchema, reliability: UnitSchema }).strict()).max(LIMITS.agents),
  }).strict()).max(LIMITS.agents),
}).strict()
const view = z.object({
  environment: environment.optional(),
  version: z.literal(V3_VERSION), agents: z.array(agent).min(2).max(LIMITS.agents),
  uncertainty: z.object({ lifecycleChecksum: z.string().regex(/^[0-9a-f]{8}$/),
    active: disturbance.extend({ agentId: AgentIdSchema }).nullable() }).strict().optional(),
  history: z.array(FeatureEventSchema).max(V3_LIMITS.history),
}).strict().superRefine((value, ctx) => {
  uniqueIds(value.agents.map(a => a.agentId), ctx, ['agents'], 'agentId')
  const roster = new Set<string>(value.agents.map(a => a.agentId))
  if (value.environment) {
    const rows = value.environment.agents
    uniqueIds(rows.map(a => a.agentId), ctx, ['environment', 'agents'], 'agentId')
    if (rows.length !== roster.size || rows.some(a => !roster.has(a.agentId) ||
        (a.partner && (a.partner === a.agentId || !roster.has(a.partner))) ||
        a.relationships.some(r => r.peer === a.agentId || !roster.has(r.peer)))) {
      issue(ctx, ['environment'], 'Invalid environment participants')
    }
  }
  const active = value.uncertainty?.active
  if (active && (!roster.has(active.agentId) || active.recipients.some(id => !roster.has(id)))) {
    issue(ctx, ['uncertainty', 'active'], 'Unknown uncertainty participant')
  }
  function checkReport(report: SocialKnowledge, owner: string, path: (string | number)[]) {
    if (owner === report.from || !roster.has(report.from) ||
        (report.subject.startsWith('agent:') && !roster.has(report.subject))) {
      issue(ctx, path, 'Invalid report participants')
    }
  }
  value.agents.forEach((a, i) => a.knowledge?.forEach((row, j) =>
    checkReport(row, a.agentId, ['agents', i, 'knowledge', j])))
  value.history.forEach((entry, i) => {
    const previous = value.history[i - 1]
    if (!roster.has(entry.agentId)) issue(ctx, ['history', i], 'Unknown agent')
    if (previous && (entry.tick < previous.tick || entry.sequence <= previous.sequence)) {
      issue(ctx, ['history', i], 'Expected ordered feature events')
    }
    if (entry.change.type === 'uncertaintyLifecycle' && entry.change.recipients.some(id => !roster.has(id))) {
      issue(ctx, ['history', i], 'Unknown uncertainty recipient')
    }
    if (entry.change.type === 'decisionExplained' && entry.change.explanation.observedSubjects.some(
      subject => subject.startsWith('agent:') && !roster.has(subject))) {
      issue(ctx, ['history', i], 'Unknown observed agent')
    }
    if (entry.change.type === 'knowledgeReceived') checkReport(entry.change.report, entry.agentId, ['history', i])
  })
})
export type FeatureSnapshot = z.infer<typeof view>
export const FeatureSnapshotSchema: z.ZodType<FeatureSnapshot, z.ZodTypeDef, unknown> = view
