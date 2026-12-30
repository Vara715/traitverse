import { V3OptionsSchema } from './v3/options'
import { TraitDefinitionSchema } from './traits'
import { z } from 'zod'
import { PredicateSchema, EffectSchema } from './rules'
import { ContentIdSchema as id, NameSchema as name, TickSchema as tick, LIMITS, integer, UnitSchema } from './shared'

const flag = z.boolean()
const positive = tick.min(1)
const mode = z.enum(['completionOrder', 'progress', 'score', 'lastActive', 'teamObjective'])
const objective = z.object({
  id, name, mode, required: flag, terminal: flag, completeWhen: PredicateSchema,
  points: z.number().finite().min(0).max(100000), repeatable: flag,
  maxCompletionsPerParticipant: integer(1000).min(1), cooldownTicks: tick,
  progressStages: z.array(z.object({
    id, label: name, weight: z.number().finite().positive(), when: PredicateSchema,
  }).strict()).max(16),
  teamRule: z.object({
    aggregation: z.enum(['allMembers', 'anyMember', 'quorum']),
    quorumCount: integer(LIMITS.agents).min(1).nullable(), requireActiveOnly: flag,
  }).strict().nullable(),
  eliminationWhen: PredicateSchema.nullable(),
  lastActiveRule: z.object({
    minSurvivors: integer(LIMITS.agents).min(1), winOnZeroActive: z.enum(['draw', 'latestEliminated']),
  }).strict().nullable(),
}).strict()

const ruleset = z.object({
  kind: z.literal('ruleset'), rulesetVersion: z.literal(1), id, name, primaryMode: mode,
  objectives: z.array(objective).min(1).max(LIMITS.objectives),
  teams: z.array(z.object({
    id, name, memberTemplateIds: z.array(id).min(1).max(LIMITS.agents),
  }).strict()).max(LIMITS.agents),
  recoveryPolicy: z.object({
    enabled: flag, maxRecoveriesPerParticipant: integer(16), windowTicks: positive.nullable(),
    cooldownTicks: tick, preserveProgress: flag, preserveScore: flag, blocksCompletion: flag,
    recoverWhen: PredicateSchema.nullable(),
  }).strict(),
  endConditions: z.object({
    tickLimit: positive.nullable(), allowManualStop: flag,
    completionCondition: z.enum(['allActiveFinished', 'firstFinished', 'teamCompleted', 'allTeamsCompleted', 'lastActive', 'never']),
    tiePolicy: z.enum(['competition', 'dense']),
    scoreTieBreaker: z.enum(['tie', 'earlierLastScoreTick', 'higherProgress']),
    progressTieBreaker: z.enum(['tie', 'earlierTick']),
  }).strict(),
}).strict()

const extensions = z.object({
  kind: z.literal('scenarioExtensions'), extensionsVersion: z.literal(1),
  modeId: z.enum(['obstacle-course', 'coop-gate', 'maze-puzzle', 'resource-survival',
    'resource-competition', 'long-term-progression', 'custom-sandbox']),
  unlimitedRunPolicy: z.string().max(1024).nullable(),
  timedObjects: z.array(z.object({
    objectId: id, actionId: id.nullable(), kind: z.enum(['passage', 'gate', 'resource', 'hazard']),
    periodTicks: positive, openTicks: positive, phaseOffsetTicks: tick, respawnCooldownTicks: tick,
  }).strict().refine(t => t.openTicks <= t.periodTicks)).max(LIMITS.objects),
  zoneRules: z.array(z.object({
    id, name, kind: z.enum(['effect', 'eliminate', 'recover']), priority: z.number().int(),
    when: PredicateSchema, effects: z.array(EffectSchema).max(LIMITS.effects), targetObjectId: id.nullable(),
    reason: z.string().max(256), maxRecoveries: integer(16), recoveryWindowTicks: positive.nullable(),
    recoveryCooldownTicks: tick,
  }).strict()).max(64),
  teamStrategies: z.array(z.object({
    id, name, teamId: id, strategyId: z.enum(['cooperative', 'balanced', 'competitive', 'opportunistic', 'solo', 'teamFirst']),
    preferTeamObjectives: flag, shareCluesWithAllies: flag, shareCluesWithRivals: flag,
    yieldToTeammates: flag, fallbackToSolo: flag, cooperationBias: UnitSchema, rivalryTolerance: UnitSchema,
  }).strict()).max(LIMITS.agents),
  customEmergenceRules: z.array(z.object({
    id, traitId: id, name, description: z.string().max(512), enabled: flag,
    minEpisodeCount: tick, minDistinctTicks: tick, minSpanTicks: tick, activationThreshold: z.number().finite(),
    deactivationThreshold: z.number().finite(), evidenceWindowTicks: positive, cooldownTicks: tick,
    stepDelta: UnitSchema, maxIntensity: UnitSchema,
  }).strict()).max(LIMITS.traits),
  longDuration: z.object({
    enabled: flag, tickLimit: positive.nullable(), unlimited: flag, checkpointIntervalTicks: integer(7200).min(30),
    maxRecordedEvents: integer(200000).min(256), maxCheckpoints: integer(LIMITS.checkpoints).min(1), maxHistoryEntries: integer(1024).min(32),
    maxMessageHistory: integer(1024).min(32), maxEpisodesPerAgent: integer(112).min(16), allowManualStop: flag, recoverySummary: z.string().max(1024),
  }).strict(),
}).strict()

const digest = z.string().regex(/^[0-9a-f]{8}$/)
const identifier = z.string().regex(/^[a-zA-Z0-9._/-]{1,80}$/)
// Only non-secret provenance fields. Never embed prompts, destinations with URLs or credentials.
const generation = z.object({
  version: z.literal(1), task: z.enum(['map', 'scenario', 'traits']),
  source: z.enum(['local-template', 'provider']), providerId: identifier, model: identifier.nullable(),
  destination: z.enum(['local-template', 'desktop-secret-store', 'ai-proxy']),
  fallbackReason: identifier.nullable(), payloadFingerprint: digest, outputFingerprint: digest,
  configFingerprint: digest, consentFingerprint: digest.nullable(), createdAt: z.string().datetime(),
}).strict()

// Persist the resolved template values, so replay and headless workers never
// depend on a workshop's current selection or local settings.
const characterCapabilities = z.object({
  moveSpeed: UnitSchema, maxEnergy: UnitSchema, perceptionRange: UnitSchema,
  puzzleProficiency: UnitSchema, interactionSkill: UnitSchema, planningCapacity: UnitSchema,
  learningCapacity: UnitSchema, memoryCapacity: UnitSchema,
}).strict()

const options = z.object({
  version: z.literal(1), ruleset: ruleset.optional(), extensions: extensions.optional(),
  capabilitiesByCharacterId: z.record(id, characterCapabilities).optional(),
  adaptive: flag.optional(),
  v3: V3OptionsSchema.optional(),
  generation: generation.optional(),
  emergence: z.array(z.object({
    trait: TraitDefinitionSchema,
    match: z.object({
      kinds: z.array(z.string().min(1).max(48)).max(16).optional(), outcomes: z.array(id).max(8).optional(),
      anyTags: z.array(id).max(32).optional(), minReward: z.number().finite().optional(),
      minSalience: UnitSchema.optional(), minConfidence: UnitSchema.optional(), requireCounterpart: flag.optional(),
      evidenceWeight: z.number().finite(), useSalienceConfidenceWeight: flag,
    }).strict(),
    minDistinctCounterparts: integer(LIMITS.agents), decayPerTick: UnitSchema,
    deactivationStepDelta: UnitSchema, maxActivationsPerRun: integer(32), maxDeactivationsPerRun: integer(32),
  }).strict()).max(LIMITS.traits).optional(),
  procedural: z.object({
    template: z.enum(['lanes', 'gauntlet', 'courtyard']), fingerprint: z.string().max(80), usedFallback: flag,
  }).strict().optional(),
  policy: z.object({
    id: z.literal('tabular-q-learning'), version: z.string().min(1).max(48),
    baseline: z.literal('heuristic-utility@1.0.0'), artifactChecksum: digest,
    artifact: z.string().min(1).max(LIMITS.configBytes),
  }).strict().optional(),
}).strict()

export type RunOptions = z.infer<typeof options>
export const RunOptionsSchema: z.ZodType<RunOptions, z.ZodTypeDef, unknown> = options
