import { z } from 'zod'
import type { Immutable } from '@traitverse/schema/boundary'
import { ObjectKindSchema } from '@traitverse/schema/content'
import { PredicateSchema, StatSchema } from '@traitverse/schema/rules'
import {
  ColorSchema,
  ContentIdSchema,
  ExtentSchema,
  LIMITS,
  NameSchema,
  PointSchema,
  SeedSchema,
  SignedSchema,
  TickSchema,
  UnitSchema,
  integer,
  issue,
  uniqueIds,
} from '@traitverse/schema/shared'
import { containsExecutableText } from './security'

export const ENVIRONMENT_SCHEMA_VERSION = 1 as const

export const ENVIRONMENT_LIMITS = Object.freeze({
  items: 64,
  inventorySlots: 32,
  inventoryMaxWeight: 1000,
  stackSize: 99,
  durability: 100,
  waypoints: 16,
  puzzleSteps: 16,
  barrierSolutions: 8,
  coopPlates: 4,
  constructionStages: 8,
  exchangeOffers: 16,
  effectsPerOutcome: 16,
  itemRequirements: 8,
  toolRequirements: 4,
  supports: 8,
  templates: 32,
  dynamicObjects: 64,
  expiredTombstones: 64,
  events: 256,
  activeClues: 64,
  activeOpportunities: 32,
  tags: 8,
  planningDepth: 16,
  planningNodes: 512,
  planningOperators: 128,
  planningHorizonTicks: 3600,
  perceptionFacts: 64,
  descriptionLength: 240,
})

function safeText(max: number) {
  return z.string().min(1).max(max).superRefine((text, ctx) => {
    const hit = containsExecutableText(text)
    if (hit) issue(ctx, [], hit)
  })
}

export const SafeLabelSchema = safeText(80)
export const SafeDescriptionSchema = safeText(ENVIRONMENT_LIMITS.descriptionLength)
export const TagSchema = ContentIdSchema
export const TagListSchema = z.array(TagSchema).max(ENVIRONMENT_LIMITS.tags).superRefine((tags, ctx) => {
  if (new Set(tags).size !== tags.length) issue(ctx, [], 'Duplicate tag')
})

export const ItemCategorySchema = z.enum(['item', 'tool', 'key', 'material', 'token', 'clueItem', 'supply'])
export type ItemCategory = z.infer<typeof ItemCategorySchema>

export const ToolKindSchema = z.enum([
  'cutter',
  'wrench',
  'keycard',
  'scanner',
  'welder',
  'hammer',
  'rope',
  'prybar',
])
export type ToolKind = z.infer<typeof ToolKindSchema>

export const EnvironmentObjectKindSchema = z.enum([
  'wall',
  'gate',
  'barrier',
  'switch',
  'coopSwitch',
  'resource',
  'itemPickup',
  'container',
  'exchange',
  'temporaryPassage',
  'movingObstacle',
  'puzzle',
  'timedOpportunity',
  'constructionSite',
  'clue',
  'rest',
  'checkpoint',
  'goal',
  'bridge',
  'shelter',
])
export type EnvironmentObjectKind = z.infer<typeof EnvironmentObjectKindSchema>

export const EnvironmentActionKindSchema = z.enum([
  'navigate',
  'explore',
  'inspect',
  'pickup',
  'drop',
  'transfer',
  'useTool',
  'repairTool',
  'exchange',
  'crossPassage',
  'puzzleStep',
  'puzzleReset',
  'activateSwitch',
  'coopSwitch',
  'requestAssistance',
  'assistHold',
  'claimOpportunity',
  'buildStage',
  'dismantleSite',
  'unlockBarrier',
  'reroute',
  'rest',
  'wait',
  'replan',
])
export type EnvironmentActionKind = z.infer<typeof EnvironmentActionKindSchema>

export const BarrierStrategySchema = z.enum([
  'key',
  'tool',
  'puzzle',
  'coop',
  'exchange',
  'construct',
  'timed',
  'reroute',
  'switch',
])
export type BarrierStrategy = z.infer<typeof BarrierStrategySchema>

export const ItemQuantitySchema = z.object({
  itemId: ContentIdSchema,
  quantity: integer(ENVIRONMENT_LIMITS.stackSize).min(1),
}).strict()
export type ItemQuantity = Immutable<z.infer<typeof ItemQuantitySchema>>

export const ToolRequirementSchema = z.object({
  toolKind: ToolKindSchema,
  minDurability: integer(ENVIRONMENT_LIMITS.durability).min(1),
  durabilityCost: integer(ENVIRONMENT_LIMITS.durability).min(0),
  consumeOnUse: z.boolean().optional(),
}).strict().superRefine((tool, ctx) => {
  if (tool.durabilityCost > tool.minDurability) {
    issue(ctx, ['durabilityCost'], 'durabilityCost cannot exceed minDurability')
  }
})
export type ToolRequirement = Immutable<z.infer<typeof ToolRequirementSchema>>

export const ItemDefinitionSchema = z.object({
  id: ContentIdSchema,
  name: SafeLabelSchema,
  category: ItemCategorySchema,
  weight: z.number().finite().min(0).max(ENVIRONMENT_LIMITS.inventoryMaxWeight),
  stackable: z.boolean(),
  maxStack: integer(ENVIRONMENT_LIMITS.stackSize).min(1),
  tags: TagListSchema,
  toolKind: ToolKindSchema.nullable(),
  maxDurability: integer(ENVIRONMENT_LIMITS.durability).min(0),
  defaultDurability: integer(ENVIRONMENT_LIMITS.durability).min(0),
  ttlTicks: TickSchema.min(1).nullable(),
  value: z.number().finite().min(0).max(1000),
}).strict().superRefine((item, ctx) => {
  if (!item.stackable && item.maxStack !== 1) {
    issue(ctx, ['maxStack'], 'Non-stackable items must have maxStack === 1')
  }
  if (item.category === 'tool' && !item.toolKind) {
    issue(ctx, ['toolKind'], 'Tool items must declare a toolKind')
  }
  if (item.category === 'tool' && item.maxDurability < 1) {
    issue(ctx, ['maxDurability'], 'Tool items must have maxDurability >= 1')
  }
  if (item.category !== 'tool' && item.toolKind !== null) {
    issue(ctx, ['toolKind'], 'Only tool items may declare a toolKind')
  }
  if (item.defaultDurability > item.maxDurability) {
    issue(ctx, ['defaultDurability'], 'defaultDurability cannot exceed maxDurability')
  }
  if (item.toolKind !== null && item.stackable) {
    issue(ctx, ['stackable'], 'Tools with durability cannot be stackable')
  }
})
export type ItemDefinition = Immutable<z.infer<typeof ItemDefinitionSchema>>

export const InventoryLimitsSchema = z.object({
  maxSlots: integer(ENVIRONMENT_LIMITS.inventorySlots).min(1),
  maxWeight: z.number().finite().positive().max(ENVIRONMENT_LIMITS.inventoryMaxWeight),
}).strict()
export type InventoryLimits = Immutable<z.infer<typeof InventoryLimitsSchema>>

export const RetentionLimitsSchema = z.object({
  maxDynamicObjects: integer(ENVIRONMENT_LIMITS.dynamicObjects).min(0),
  maxExpiredTombstones: integer(ENVIRONMENT_LIMITS.expiredTombstones).min(0),
  maxEvents: integer(ENVIRONMENT_LIMITS.events).min(16),
  maxActiveClues: integer(ENVIRONMENT_LIMITS.activeClues).min(1),
  maxActiveOpportunities: integer(ENVIRONMENT_LIMITS.activeOpportunities).min(1),
}).strict()
export type RetentionLimits = Immutable<z.infer<typeof RetentionLimitsSchema>>

export const PlanningBudgetSchema = z.object({
  maxDepth: integer(ENVIRONMENT_LIMITS.planningDepth).min(1),
  maxNodes: integer(ENVIRONMENT_LIMITS.planningNodes).min(1),
  maxOperators: integer(ENVIRONMENT_LIMITS.planningOperators).min(1),
  maxHorizonTicks: integer(ENVIRONMENT_LIMITS.planningHorizonTicks).min(1),
}).strict()
export type PlanningBudget = Immutable<z.infer<typeof PlanningBudgetSchema>>

export const PeriodicWindowSchema = z.object({
  periodTicks: integer(LIMITS.tick).min(1),
  openTicks: integer(LIMITS.tick).min(1),
  phaseOffsetTicks: integer(LIMITS.tick).min(0),
}).strict().superRefine((win, ctx) => {
  if (win.openTicks > win.periodTicks) {
    issue(ctx, ['openTicks'], 'openTicks must be <= periodTicks')
  }
  if (win.phaseOffsetTicks >= win.periodTicks) {
    issue(ctx, ['phaseOffsetTicks'], 'phaseOffsetTicks must be < periodTicks')
  }
})
export type PeriodicWindow = Immutable<z.infer<typeof PeriodicWindowSchema>>

export const ExpirySpecSchema = z.object({
  startsAtTick: TickSchema,
  expiresAtTick: TickSchema.nullable(),
  ttlAfterActivationTicks: TickSchema.min(1).nullable(),
  window: PeriodicWindowSchema.nullable(),
}).strict().superRefine((exp, ctx) => {
  if (exp.expiresAtTick !== null && exp.expiresAtTick <= exp.startsAtTick) {
    issue(ctx, ['expiresAtTick'], 'expiresAtTick must be > startsAtTick')
  }
})
export type ExpirySpec = Immutable<z.infer<typeof ExpirySpecSchema>>

export const ActionCostSchema = z.object({
  energy: UnitSchema,
  focus: UnitSchema,
  morale: UnitSchema,
  durationTicks: integer(3600).min(1),
  cooldownTicks: integer(3600).min(0),
  consumeItems: z.array(ItemQuantitySchema).max(ENVIRONMENT_LIMITS.itemRequirements),
  tools: z.array(ToolRequirementSchema).max(ENVIRONMENT_LIMITS.toolRequirements),
}).strict().superRefine((cost, ctx) => {
  uniqueIds(cost.consumeItems.map(i => i.itemId), ctx, ['consumeItems'], 'itemId')
})
export type ActionCost = Immutable<z.infer<typeof ActionCostSchema>>

export const ActionPrerequisitesSchema = z.object({
  predicate: PredicateSchema,
  requiresContact: z.boolean(),
  requiredItems: z.array(ItemQuantitySchema).max(ENVIRONMENT_LIMITS.itemRequirements),
  requiredTools: z.array(ToolRequirementSchema).max(ENVIRONMENT_LIMITS.toolRequirements),
  requiredClues: z.array(ContentIdSchema).max(ENVIRONMENT_LIMITS.itemRequirements),
  requiredPuzzleSteps: z.array(z.object({
    puzzleObjectId: ContentIdSchema,
    stepId: ContentIdSchema,
  }).strict()).max(ENVIRONMENT_LIMITS.puzzleSteps),
  requiredSupports: z.array(ContentIdSchema).max(ENVIRONMENT_LIMITS.supports),
  requirePartnerNearby: z.boolean(),
  maxPartnerDistance: z.number().finite().positive().max(LIMITS.worldExtent).nullable(),
  minConfidence: UnitSchema,
}).strict().superRefine((pre, ctx) => {
  uniqueIds(pre.requiredItems.map(i => i.itemId), ctx, ['requiredItems'], 'itemId')
  uniqueIds(pre.requiredClues, ctx, ['requiredClues'], 'clueId')
  uniqueIds(pre.requiredSupports, ctx, ['requiredSupports'], 'supportId')
  if (pre.requirePartnerNearby && pre.maxPartnerDistance === null) {
    issue(ctx, ['maxPartnerDistance'], 'maxPartnerDistance required when requirePartnerNearby is true')
  }
})
export type ActionPrerequisites = Immutable<z.infer<typeof ActionPrerequisitesSchema>>

export const DynamicObjectBlueprintSchema = z.object({
  id: ContentIdSchema,
  kind: EnvironmentObjectKindSchema,
  position: PointSchema,
  width: ExtentSchema,
  height: ExtentSchema,
  active: z.boolean(),
  solid: z.boolean(),
  ttlTicks: TickSchema.min(1).nullable(),
  actionIds: z.array(ContentIdSchema).max(LIMITS.actions),
  tags: TagListSchema,
}).strict().superRefine((bp, ctx) => {
  if (new Set(bp.actionIds).size !== bp.actionIds.length) {
    issue(ctx, ['actionIds'], 'Duplicate action ID')
  }
})
export type DynamicObjectBlueprint = Immutable<z.infer<typeof DynamicObjectBlueprintSchema>>

export const EnvironmentEffectSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('changeStat'), stat: StatSchema, delta: SignedSchema }).strict(),
  z.object({ op: z.literal('setObjectActive'), objectId: ContentIdSchema, value: z.boolean() }).strict(),
  z.object({ op: z.literal('giveItem'), itemId: ContentIdSchema, quantity: integer(ENVIRONMENT_LIMITS.stackSize).min(1) }).strict(),
  z.object({ op: z.literal('consumeItem'), itemId: ContentIdSchema, quantity: integer(ENVIRONMENT_LIMITS.stackSize).min(1) }).strict(),
  z.object({ op: z.literal('damageTool'), toolKind: ToolKindSchema, amount: integer(ENVIRONMENT_LIMITS.durability).min(1) }).strict(),
  z.object({ op: z.literal('repairTool'), toolKind: ToolKindSchema, amount: integer(ENVIRONMENT_LIMITS.durability).min(1) }).strict(),
  z.object({ op: z.literal('openPassage'), objectId: ContentIdSchema, durationTicks: integer(3600).min(1) }).strict(),
  z.object({ op: z.literal('closePassage'), objectId: ContentIdSchema }).strict(),
  z.object({ op: z.literal('revealClue'), clueId: ContentIdSchema, revealsObjectId: ContentIdSchema.nullable() }).strict(),
  z.object({ op: z.literal('advancePuzzleStep'), puzzleObjectId: ContentIdSchema, stepId: ContentIdSchema }).strict(),
  z.object({ op: z.literal('resetPuzzle'), puzzleObjectId: ContentIdSchema }).strict(),
  z.object({ op: z.literal('completeConstructionStage'), siteObjectId: ContentIdSchema }).strict(),
  z.object({ op: z.literal('spawnDynamicObject'), blueprint: DynamicObjectBlueprintSchema }).strict(),
  z.object({ op: z.literal('removeDynamicObject'), objectId: ContentIdSchema }).strict(),
  z.object({ op: z.literal('claimOpportunity'), objectId: ContentIdSchema }).strict(),
  z.object({ op: z.literal('setCooldown'), actionId: ContentIdSchema, durationTicks: integer(3600).min(1) }).strict(),
])
export type EnvironmentEffect = Immutable<z.infer<typeof EnvironmentEffectSchema>>

export const UncertaintyProfileSchema = z.object({
  successProbability: UnitSchema,
  partialProbability: UnitSchema,
  consequenceSeverity: UnitSchema,
  seedOffset: integer(1_000_000).min(0),
}).strict().superRefine((u, ctx) => {
  if (u.successProbability + u.partialProbability > 1 + 1e-12) {
    issue(ctx, ['partialProbability'], 'successProbability + partialProbability must be <= 1')
  }
})
export type UncertaintyProfile = Immutable<z.infer<typeof UncertaintyProfileSchema>>

export const ActionConsequencesSchema = z.object({
  onSuccess: z.array(EnvironmentEffectSchema).max(ENVIRONMENT_LIMITS.effectsPerOutcome),
  onPartial: z.array(EnvironmentEffectSchema).max(ENVIRONMENT_LIMITS.effectsPerOutcome),
  onFailure: z.array(EnvironmentEffectSchema).max(ENVIRONMENT_LIMITS.effectsPerOutcome),
  onExpire: z.array(EnvironmentEffectSchema).max(ENVIRONMENT_LIMITS.effectsPerOutcome),
  refundCostOnFailure: z.boolean(),
  note: SafeDescriptionSchema.nullable(),
}).strict()
export type ActionConsequences = Immutable<z.infer<typeof ActionConsequencesSchema>>

export const EnvironmentActionSchema = z.object({
  id: ContentIdSchema,
  name: SafeLabelSchema,
  description: SafeDescriptionSchema,
  kind: EnvironmentActionKindSchema,
  v1Handler: z.enum(['move', 'interact', 'rest', 'wait']),
  targetObjectId: ContentIdSchema.nullable(),
  strategy: BarrierStrategySchema.nullable(),
  interruptible: z.boolean(),
  cost: ActionCostSchema,
  prerequisites: ActionPrerequisitesSchema,
  expectedEffects: z.array(EnvironmentEffectSchema).max(ENVIRONMENT_LIMITS.effectsPerOutcome),
  uncertainty: UncertaintyProfileSchema,
  consequences: ActionConsequencesSchema,
  expiry: ExpirySpecSchema,
  tags: TagListSchema,
}).strict()
export type EnvironmentAction = Immutable<z.infer<typeof EnvironmentActionSchema>>

export const BarrierSolutionSchema = z.object({
  id: ContentIdSchema,
  label: SafeLabelSchema,
  strategy: BarrierStrategySchema,
  actionId: ContentIdSchema,
  routeHintObjectIds: z.array(ContentIdSchema).max(ENVIRONMENT_LIMITS.supports),
  opensBarrier: z.boolean(),
  isBypassRoute: z.boolean(),
  estimatedRisk: UnitSchema,
  estimatedCostScore: UnitSchema,
}).strict()
export type BarrierSolution = Immutable<z.infer<typeof BarrierSolutionSchema>>

const barrierConfigBase = z.object({
  kind: z.literal('barrier'),
  solutions: z.array(BarrierSolutionSchema).min(1).max(ENVIRONMENT_LIMITS.barrierSolutions),
  allowReroute: z.boolean(),
}).strict()
function refineBarrierConfig(cfg: z.infer<typeof barrierConfigBase>, ctx: z.RefinementCtx) {
  uniqueIds(cfg.solutions.map(s => s.id), ctx, ['solutions'], 'id')
}
export const BarrierConfigSchema = barrierConfigBase.superRefine(refineBarrierConfig)

export const PickupConfigSchema = z.object({
  kind: z.literal('pickup'),
  itemId: ContentIdSchema,
  quantity: integer(ENVIRONMENT_LIMITS.stackSize).min(1),
  durability: integer(ENVIRONMENT_LIMITS.durability).min(0).nullable(),
  respawnCooldownTicks: TickSchema.nullable(),
  expiresAtTick: TickSchema.nullable(),
  maxPickups: integer(ENVIRONMENT_LIMITS.stackSize).min(1).nullable(),
}).strict()

const containerConfigBase = z.object({
  kind: z.literal('container'),
  contents: z.array(ItemQuantitySchema).max(ENVIRONMENT_LIMITS.inventorySlots),
  locked: z.boolean(),
  unlockActionId: ContentIdSchema.nullable(),
  requiresToolKind: ToolKindSchema.nullable(),
  expiresAtTick: TickSchema.nullable(),
}).strict()
function refineContainerConfig(cfg: z.infer<typeof containerConfigBase>, ctx: z.RefinementCtx) {
  uniqueIds(cfg.contents.map(c => c.itemId), ctx, ['contents'], 'itemId')
}
export const ContainerConfigSchema = containerConfigBase.superRefine(refineContainerConfig)

export const ExchangeOfferSchema = z.object({
  id: ContentIdSchema,
  label: SafeLabelSchema,
  actionId: ContentIdSchema,
  giveItems: z.array(ItemQuantitySchema).max(ENVIRONMENT_LIMITS.itemRequirements),
  giveEnergy: UnitSchema,
  receiveItems: z.array(ItemQuantitySchema).max(ENVIRONMENT_LIMITS.itemRequirements),
  receiveEnergy: UnitSchema,
  receiveEffects: z.array(EnvironmentEffectSchema).max(ENVIRONMENT_LIMITS.effectsPerOutcome),
  maxStock: integer(999).min(1).nullable(),
  cooldownTicks: integer(3600).min(0),
  window: PeriodicWindowSchema.nullable(),
  expiresAtTick: TickSchema.nullable(),
}).strict().superRefine((offer, ctx) => {
  uniqueIds(offer.giveItems.map(i => i.itemId), ctx, ['giveItems'], 'itemId')
  uniqueIds(offer.receiveItems.map(i => i.itemId), ctx, ['receiveItems'], 'itemId')
})
export type ExchangeOffer = Immutable<z.infer<typeof ExchangeOfferSchema>>

const exchangeConfigBase = z.object({
  kind: z.literal('exchange'),
  offers: z.array(ExchangeOfferSchema).min(1).max(ENVIRONMENT_LIMITS.exchangeOffers),
}).strict()
function refineExchangeConfig(cfg: z.infer<typeof exchangeConfigBase>, ctx: z.RefinementCtx) {
  uniqueIds(cfg.offers.map(o => o.id), ctx, ['offers'], 'id')
}
export const ExchangeConfigSchema = exchangeConfigBase.superRefine(refineExchangeConfig)

export const TemporaryPassageConfigSchema = z.object({
  kind: z.literal('temporaryPassage'),
  startsOpen: z.boolean(),
  defaultOpenDurationTicks: integer(3600).min(1),
  window: PeriodicWindowSchema.nullable(),
  reusable: z.boolean(),
  occupiedPolicy: z.enum(['holdOpen', 'evacuate']),
  safeExitPoints: z.array(PointSchema).max(8),
  expiresAtTick: TickSchema.nullable(),
}).strict()

export const MovingObstacleConfigSchema = z.object({
  kind: z.literal('movingObstacle'),
  waypoints: z.array(PointSchema).min(2).max(ENVIRONMENT_LIMITS.waypoints),
  speedPerTick: z.number().finite().positive().max(20),
  pauseTicksAtWaypoint: integer(600).min(0),
  mode: z.enum(['pingPong', 'loop', 'once']),
  phaseOffsetTicks: integer(LIMITS.tick).min(0),
  pushPolicy: z.enum(['block', 'yield', 'separate']),
  safeCrossingWindows: z.array(PeriodicWindowSchema).max(4),
}).strict()

export const PuzzleStepSchema = z.object({
  id: ContentIdSchema,
  label: SafeLabelSchema,
  actionId: ContentIdSchema,
  requiredStepIds: z.array(ContentIdSchema).max(ENVIRONMENT_LIMITS.puzzleSteps),
  requiredClueIds: z.array(ContentIdSchema).max(ENVIRONMENT_LIMITS.itemRequirements),
  requiredItems: z.array(ItemQuantitySchema).max(ENVIRONMENT_LIMITS.itemRequirements),
  requiredToolKind: ToolKindSchema.nullable(),
  resetOnWrongOrder: z.boolean(),
  stepPenaltyEnergy: UnitSchema,
}).strict().superRefine((step, ctx) => {
  if (new Set(step.requiredStepIds).size !== step.requiredStepIds.length) {
    issue(ctx, ['requiredStepIds'], 'Duplicate step requirement')
  }
  uniqueIds(step.requiredItems.map(i => i.itemId), ctx, ['requiredItems'], 'itemId')
})
export type PuzzleStep = Immutable<z.infer<typeof PuzzleStepSchema>>

const puzzleConfigBase = z.object({
  kind: z.literal('puzzle'),
  steps: z.array(PuzzleStepSchema).min(1).max(ENVIRONMENT_LIMITS.puzzleSteps),
  resetIdleTicks: integer(3600).min(1).nullable(),
  completionEffects: z.array(EnvironmentEffectSchema).max(ENVIRONMENT_LIMITS.effectsPerOutcome),
  expiresAtTick: TickSchema.nullable(),
}).strict()
function refinePuzzleConfig(cfg: z.infer<typeof puzzleConfigBase>, ctx: z.RefinementCtx) {
  uniqueIds(cfg.steps.map(s => s.id), ctx, ['steps'], 'id')
}
export const PuzzleConfigSchema = puzzleConfigBase.superRefine(refinePuzzleConfig)

const coopSwitchConfigBase = z.object({
  kind: z.literal('coopSwitch'),
  groupId: ContentIdSchema,
  plateIds: z.array(ContentIdSchema).min(2).max(ENVIRONMENT_LIMITS.coopPlates),
  requiredAgents: integer(ENVIRONMENT_LIMITS.coopPlates).min(2),
  teamMode: z.enum(['sameTeam', 'anyTeam']),
  holdTicks: integer(300).min(1),
  releaseMode: z.enum(['latch', 'resetOnRelease', 'timedLatch']),
  latchDurationTicks: integer(3600).min(1).nullable(),
  activationEffects: z.array(EnvironmentEffectSchema).max(ENVIRONMENT_LIMITS.effectsPerOutcome),
  assistRequestRange: z.number().finite().positive().max(LIMITS.worldExtent),
}).strict()
function refineCoopSwitchConfig(cfg: z.infer<typeof coopSwitchConfigBase>, ctx: z.RefinementCtx) {
  if (new Set(cfg.plateIds).size !== cfg.plateIds.length) {
    issue(ctx, ['plateIds'], 'Duplicate plate ID')
  }
  if (cfg.requiredAgents > cfg.plateIds.length) {
    issue(ctx, ['requiredAgents'], 'requiredAgents cannot exceed plateIds.length')
  }
  if (cfg.releaseMode === 'timedLatch' && cfg.latchDurationTicks === null) {
    issue(ctx, ['latchDurationTicks'], 'timedLatch requires latchDurationTicks')
  }
}
export const CoopSwitchConfigSchema = coopSwitchConfigBase.superRefine(refineCoopSwitchConfig)

const timedOpportunityConfigBase = z.object({
  kind: z.literal('timedOpportunity'),
  startsAtTick: TickSchema,
  endsAtTick: TickSchema.min(1),
  window: PeriodicWindowSchema.nullable(),
  maxClaims: integer(LIMITS.agents * 4).min(1),
  rewards: z.array(ItemQuantitySchema).max(ENVIRONMENT_LIMITS.itemRequirements),
  rewardEffects: z.array(EnvironmentEffectSchema).max(ENVIRONMENT_LIMITS.effectsPerOutcome),
  missedConsequences: z.array(EnvironmentEffectSchema).max(ENVIRONMENT_LIMITS.effectsPerOutcome),
  evictAfterExpiryTicks: integer(3600).min(0).nullable(),
}).strict()
function refineTimedOpportunityConfig(cfg: z.infer<typeof timedOpportunityConfigBase>, ctx: z.RefinementCtx) {
  if (cfg.endsAtTick <= cfg.startsAtTick) {
    issue(ctx, ['endsAtTick'], 'endsAtTick must be > startsAtTick')
  }
  uniqueIds(cfg.rewards.map(r => r.itemId), ctx, ['rewards'], 'itemId')
}
export const TimedOpportunityConfigSchema = timedOpportunityConfigBase.superRefine(refineTimedOpportunityConfig)

export const ConstructionStageSchema = z.object({
  id: ContentIdSchema,
  label: SafeLabelSchema,
  actionId: ContentIdSchema,
  requiredItems: z.array(ItemQuantitySchema).max(ENVIRONMENT_LIMITS.itemRequirements),
  requiredToolKind: ToolKindSchema.nullable(),
  energyCost: UnitSchema,
  durationTicks: integer(3600).min(1),
  requiredSupportIds: z.array(ContentIdSchema).max(ENVIRONMENT_LIMITS.supports),
}).strict().superRefine((stage, ctx) => {
  uniqueIds(stage.requiredItems.map(i => i.itemId), ctx, ['requiredItems'], 'itemId')
  uniqueIds(stage.requiredSupportIds, ctx, ['requiredSupportIds'], 'supportId')
})
export type ConstructionStage = Immutable<z.infer<typeof ConstructionStageSchema>>

const constructionSiteConfigBase = z.object({
  kind: z.literal('constructionSite'),
  siteType: z.enum(['bridge', 'ramp', 'scaffold', 'barricade', 'beacon', 'shelter']),
  stages: z.array(ConstructionStageSchema).min(1).max(ENVIRONMENT_LIMITS.constructionStages),
  requiredSupportIds: z.array(ContentIdSchema).max(ENVIRONMENT_LIMITS.supports),
  resultObject: DynamicObjectBlueprintSchema.nullable(),
  dismantleRefundItems: z.array(ItemQuantitySchema).max(ENVIRONMENT_LIMITS.itemRequirements),
  builtTtlTicks: TickSchema.min(1).nullable(),
}).strict()
function refineConstructionSiteConfig(cfg: z.infer<typeof constructionSiteConfigBase>, ctx: z.RefinementCtx) {
  uniqueIds(cfg.stages.map(s => s.id), ctx, ['stages'], 'id')
  uniqueIds(cfg.requiredSupportIds, ctx, ['requiredSupportIds'], 'supportId')
  uniqueIds(cfg.dismantleRefundItems.map(i => i.itemId), ctx, ['dismantleRefundItems'], 'itemId')
}
export const ConstructionSiteConfigSchema = constructionSiteConfigBase.superRefine(refineConstructionSiteConfig)

export const ClueConfigSchema = z.object({
  kind: z.literal('clue'),
  clueId: ContentIdSchema,
  summary: SafeDescriptionSchema,
  revealsObjectIds: z.array(ContentIdSchema).max(ENVIRONMENT_LIMITS.supports),
  revealsSolutionIds: z.array(ContentIdSchema).max(ENVIRONMENT_LIMITS.barrierSolutions),
  expiresAtTick: TickSchema.nullable(),
}).strict()

export const RestConfigSchema = z.object({
  kind: z.literal('rest'),
  energyRestore: UnitSchema,
  focusRestore: UnitSchema,
  moraleRestore: UnitSchema,
  maxUses: integer(999).min(1).nullable(),
  cooldownTicks: integer(3600).min(0),
}).strict()

export const ObjectMechanicSchema = z.discriminatedUnion('kind', [
  barrierConfigBase,
  PickupConfigSchema,
  containerConfigBase,
  exchangeConfigBase,
  TemporaryPassageConfigSchema,
  MovingObstacleConfigSchema,
  puzzleConfigBase,
  coopSwitchConfigBase,
  timedOpportunityConfigBase,
  constructionSiteConfigBase,
  ClueConfigSchema,
  RestConfigSchema,
]).superRefine((cfg, ctx) => {
  switch (cfg.kind) {
    case 'barrier': refineBarrierConfig(cfg, ctx); break
    case 'container': refineContainerConfig(cfg, ctx); break
    case 'exchange': refineExchangeConfig(cfg, ctx); break
    case 'puzzle': refinePuzzleConfig(cfg, ctx); break
    case 'coopSwitch': refineCoopSwitchConfig(cfg, ctx); break
    case 'timedOpportunity': refineTimedOpportunityConfig(cfg, ctx); break
    case 'constructionSite': refineConstructionSiteConfig(cfg, ctx); break
    case 'pickup':
    case 'temporaryPassage':
    case 'movingObstacle':
    case 'clue':
    case 'rest':
      break
  }
})
export type ObjectMechanic = Immutable<z.infer<typeof ObjectMechanicSchema>>

export const EnvironmentObjectSchema = z.object({
  id: ContentIdSchema,
  name: SafeLabelSchema,
  kind: EnvironmentObjectKindSchema,
  v1Kind: ObjectKindSchema,
  position: PointSchema,
  width: ExtentSchema,
  height: ExtentSchema,
  active: z.boolean(),
  solid: z.boolean(),
  occludes: z.boolean(),
  dynamic: z.boolean(),
  permanent: z.boolean(),
  actionIds: z.array(ContentIdSchema).max(LIMITS.actions),
  tags: TagListSchema,
  mechanic: ObjectMechanicSchema.nullable(),
  expiresAtTick: TickSchema.nullable(),
}).strict().superRefine((obj, ctx) => {
  if (new Set(obj.actionIds).size !== obj.actionIds.length) {
    issue(ctx, ['actionIds'], 'Duplicate action reference')
  }
  if (obj.permanent && obj.expiresAtTick !== null) {
    issue(ctx, ['expiresAtTick'], 'Permanent objects cannot declare expiresAtTick')
  }
})
export type EnvironmentObject = Immutable<z.infer<typeof EnvironmentObjectSchema>>

export const ObjectTemplateSchema = z.object({
  id: ContentIdSchema,
  name: SafeLabelSchema,
  kind: EnvironmentObjectKindSchema,
  v1Kind: ObjectKindSchema,
  width: ExtentSchema,
  height: ExtentSchema,
  solid: z.boolean(),
  occludes: z.boolean(),
  tags: TagListSchema,
  mechanic: ObjectMechanicSchema.nullable(),
}).strict()
export type ObjectTemplate = Immutable<z.infer<typeof ObjectTemplateSchema>>

export const ActionTemplateSchema = z.object({
  id: ContentIdSchema,
  name: SafeLabelSchema,
  description: SafeDescriptionSchema,
  kind: EnvironmentActionKindSchema,
  v1Handler: z.enum(['move', 'interact', 'rest', 'wait']),
  strategy: BarrierStrategySchema.nullable(),
  interruptible: z.boolean(),
  cost: ActionCostSchema,
  uncertainty: UncertaintyProfileSchema,
  tags: TagListSchema,
}).strict()
export type ActionTemplate = Immutable<z.infer<typeof ActionTemplateSchema>>

export const EnvironmentStartSchema = z.object({
  templateId: ContentIdSchema,
  name: NameSchema,
  color: ColorSchema,
  teamId: ContentIdSchema.nullable(),
  position: PointSchema,
  initialItems: z.array(ItemQuantitySchema).max(ENVIRONMENT_LIMITS.inventorySlots),
  initialClues: z.array(ContentIdSchema).max(ENVIRONMENT_LIMITS.activeClues),
  initialEnergy: UnitSchema,
  initialFocus: UnitSchema,
  initialMorale: UnitSchema,
  initialConfidence: UnitSchema,
  traits: z.array(z.object({
    traitId: ContentIdSchema,
    intensity: UnitSchema,
  }).strict()).min(1).max(LIMITS.traits),
}).strict().superRefine((start, ctx) => {
  uniqueIds(start.initialItems.map(i => i.itemId), ctx, ['initialItems'], 'itemId')
  uniqueIds(start.initialClues, ctx, ['initialClues'], 'clueId')
  uniqueIds(start.traits.map(t => t.traitId), ctx, ['traits'], 'traitId')
})
export type EnvironmentStart = Immutable<z.infer<typeof EnvironmentStartSchema>>

export const EnvironmentObjectiveSchema = z.object({
  id: ContentIdSchema,
  name: SafeLabelSchema,
  completeWhen: PredicateSchema,
  requiredItems: z.array(ItemQuantitySchema).max(ENVIRONMENT_LIMITS.itemRequirements),
  requiredClues: z.array(ContentIdSchema).max(ENVIRONMENT_LIMITS.itemRequirements),
  utility: z.number().finite().positive().max(10),
}).strict().superRefine((obj, ctx) => {
  uniqueIds(obj.requiredItems.map(i => i.itemId), ctx, ['requiredItems'], 'itemId')
  uniqueIds(obj.requiredClues, ctx, ['requiredClues'], 'clueId')
})
export type EnvironmentObjective = Immutable<z.infer<typeof EnvironmentObjectiveSchema>>

export const EnvironmentScenarioSchema = z.object({
  kind: z.literal('environmentScenario'),
  schemaVersion: z.literal(ENVIRONMENT_SCHEMA_VERSION),
  id: ContentIdSchema,
  name: SafeLabelSchema,
  description: SafeDescriptionSchema,
  seed: SeedSchema,
  width: ExtentSchema,
  height: ExtentSchema,
  tickLimit: TickSchema.min(1).nullable(),
  inventoryLimits: InventoryLimitsSchema,
  retentionLimits: RetentionLimitsSchema,
  planningBudget: PlanningBudgetSchema,
  items: z.array(ItemDefinitionSchema).max(ENVIRONMENT_LIMITS.items),
  objectTemplates: z.array(ObjectTemplateSchema).max(ENVIRONMENT_LIMITS.templates),
  actionTemplates: z.array(ActionTemplateSchema).max(ENVIRONMENT_LIMITS.templates),
  objects: z.array(EnvironmentObjectSchema).max(LIMITS.objects),
  actions: z.array(EnvironmentActionSchema).max(LIMITS.actions),
  starts: z.array(EnvironmentStartSchema).min(2).max(LIMITS.agents),
  objectives: z.array(EnvironmentObjectiveSchema).min(1).max(LIMITS.objectives),
  solutionPaths: z.array(z.object({
    id: ContentIdSchema,
    label: SafeLabelSchema,
    barrierObjectId: ContentIdSchema,
    strategy: BarrierStrategySchema,
    actionSequence: z.array(ContentIdSchema).min(1).max(ENVIRONMENT_LIMITS.planningDepth),
  }).strict()).max(ENVIRONMENT_LIMITS.barrierSolutions * 4),
  tags: TagListSchema,
}).strict().superRefine((scenario, ctx) => {
  uniqueIds(scenario.items.map(i => i.id), ctx, ['items'], 'id')
  uniqueIds(scenario.objectTemplates.map(t => t.id), ctx, ['objectTemplates'], 'id')
  uniqueIds(scenario.actionTemplates.map(t => t.id), ctx, ['actionTemplates'], 'id')
  uniqueIds(scenario.objects.map(o => o.id), ctx, ['objects'], 'id')
  uniqueIds(scenario.actions.map(a => a.id), ctx, ['actions'], 'id')
  uniqueIds(scenario.starts.map(s => s.templateId), ctx, ['starts'], 'templateId')
  uniqueIds(scenario.objectives.map(o => o.id), ctx, ['objectives'], 'id')
  uniqueIds(scenario.solutionPaths.map(p => p.id), ctx, ['solutionPaths'], 'id')
})
export type EnvironmentScenario = Immutable<z.infer<typeof EnvironmentScenarioSchema>>
