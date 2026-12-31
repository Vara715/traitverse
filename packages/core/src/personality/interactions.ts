import type { ActionKind } from '../actions/registry'
import {
  DEFAULT_MAX_CONTEXT_EFFECT,
  assertFinite,
  clamp,
  clampSigned,
  clampUnit,
  deriveStateContextDeltas,
  normalizeZero,
} from './state'
import { PERSONALITY_DIMENSIONS } from './types'
import type {
  DimensionVector,
  PartialDimensionVector,
  PersonalityDimension,
  TemporaryState,
} from './types'

/** Fictional-mechanics notice attached to contextual and compositional evaluation outputs. */
export const FICTIONAL_PERSONALITY_DISCLAIMER =
  'Contextual weights, compositional interactions, and decision explanations are fictional gameplay assumptions tuned for bounded deterministic sandbox experiments, not models of real human psychology.'

/** Default ceiling for bounded contextual personality alignment (`[-1, 1]`). */
export const DEFAULT_MAX_PERSONALITY_EFFECT = 1

/** Default ceiling for bounded compositional interaction alignment (`[-1, 1]`). */
export const DEFAULT_MAX_INTERACTION_EFFECT = 1

export type SocialActionRole = 'none' | 'cooperate' | 'compete' | 'solo'

export interface DecisionContextSignals {
  readonly risk?: number
  readonly urgency?: number
  readonly novelty?: number
  readonly socialOpportunity?: number
  readonly congestion?: number
  readonly energyDeficit?: number
  readonly setbackPressure?: number
  readonly goalProximity?: number
  readonly uncertainty?: number
  readonly socialRole?: SocialActionRole
  readonly temporaryState?: TemporaryState
  readonly explicitDimensionDeltas?: PartialDimensionVector
  readonly maxContextEffect?: number
}

export interface NormalizedContextSignals {
  readonly risk: number
  readonly urgency: number
  readonly novelty: number
  readonly socialOpportunity: number
  readonly congestion: number
  readonly energyDeficit: number
  readonly setbackPressure: number
  readonly goalProximity: number
  readonly uncertainty: number
  readonly socialRole: SocialActionRole
}

export interface DimensionContextTerm {
  readonly dimension: PersonalityDimension
  readonly baseValue: number
  readonly contextDelta: number
  readonly effectiveValue: number
  readonly baseWeight: number
  readonly contextWeight: number
  readonly totalWeight: number
  readonly contribution: number
  readonly source: 'primary' | 'contextual' | 'socialRole'
}

export interface ContextShiftConflict {
  readonly dimension: PersonalityDimension
  readonly baseValue: number
  readonly contextDelta: number
  readonly effectiveValue: number
  readonly summary: string
}

export interface CompositionalInteractionRule {
  readonly id: string
  readonly kind: 'synergy' | 'conflict'
  readonly label: string
  readonly description: string
  readonly dimensions: readonly [PersonalityDimension, PersonalityDimension]
  readonly signs: readonly [1 | -1, 1 | -1]
  readonly weight: number
  readonly actionKinds: readonly ActionKind[] | 'all'
  readonly representativePairs: readonly string[]
  readonly contextGate: (ctx: NormalizedContextSignals) => number
}

export interface ActiveInteractionEntry {
  readonly ruleId: string
  readonly kind: 'synergy' | 'conflict'
  readonly label: string
  readonly dimensions: readonly [PersonalityDimension, PersonalityDimension]
  readonly strength: number
  readonly contextGate: number
  readonly weight: number
  readonly contribution: number
  readonly representativePairs: readonly string[]
  readonly summary: string
}

export interface TraitPairPattern {
  readonly id: string
  readonly kind: 'complementary' | 'conflicting'
  readonly traits: readonly [string, string]
  readonly dimensions: readonly [PersonalityDimension, PersonalityDimension]
  readonly effect: string
  readonly fictionalAssumption: true
}

export interface ContextualPersonalityInput {
  readonly kind: ActionKind
  readonly dimensions: DimensionVector
  readonly context?: DecisionContextSignals
  readonly maxPersonalityEffect?: number
  readonly maxInteractionEffect?: number
  readonly rules?: readonly CompositionalInteractionRule[]
}

export interface ContextualPersonalityBreakdown {
  readonly actionKind: ActionKind
  readonly context: NormalizedContextSignals
  readonly effectiveDimensions: DimensionVector
  readonly dimensionTerms: readonly DimensionContextTerm[]
  readonly rawPersonalitySum: number
  readonly personalityAlignment: number
  readonly personalityClamped: boolean
  readonly activeInteractions: readonly ActiveInteractionEntry[]
  readonly synergies: readonly ActiveInteractionEntry[]
  readonly conflicts: readonly ActiveInteractionEntry[]
  readonly contextShiftConflicts: readonly ContextShiftConflict[]
  readonly rawInteractionSum: number
  readonly interactionAlignment: number
  readonly interactionCapped: boolean
  readonly fictionalAssumptionNote: string
}

/** Reused primary dimension affinity per `ActionKind`, matching the existing utility kernel. */
export const PRIMARY_ACTION_DIMENSIONS: Readonly<Record<ActionKind, PersonalityDimension>> = Object.freeze({
  explore: 'curiosity',
  navigate: 'planning',
  collect: 'resourceEfficiency',
  inspect: 'learningRate',
  rest: 'selfControl',
  wait: 'emotionalStability',
  replan: 'adaptability',
})

const PRIMARY_WEIGHTS: Readonly<Record<ActionKind, number>> = Object.freeze({
  explore: 0.55,
  navigate: 0.5,
  collect: 0.5,
  inspect: 0.5,
  rest: 0.45,
  wait: 0.45,
  replan: 0.55,
})

/**
 * Documented fictional patterns showing representative complementary and conflicting trait pairs.
 * Actual scoring operates on the twelve shared behavioral dimensions so custom and emergent traits
 * participate identically to named traits.
 */
export const TRAIT_PAIR_PATTERNS: readonly TraitPairPattern[] = Object.freeze([
  Object.freeze({
    id: 'discipline-hard-work',
    kind: 'complementary',
    traits: Object.freeze(['discipline', 'hard-work'] as const),
    dimensions: Object.freeze(['planning', 'persistence'] as const),
    effect: 'Bounded execution synergy on structured navigation, collection, and inspection under sustained effort.',
    fictionalAssumption: true as const,
  }),
  Object.freeze({
    id: 'patience-wisdom',
    kind: 'complementary',
    traits: Object.freeze(['patience', 'wisdom'] as const),
    dimensions: Object.freeze(['selfControl', 'learningRate'] as const),
    effect: 'Bounded deliberation synergy on inspection, waiting, and resting under risk or uncertainty.',
    fictionalAssumption: true as const,
  }),
  Object.freeze({
    id: 'curiosity-adaptability',
    kind: 'complementary',
    traits: Object.freeze(['curiosity', 'adaptability'] as const),
    dimensions: Object.freeze(['curiosity', 'adaptability'] as const),
    effect: 'Bounded discovery synergy on exploration and replanning when novelty or uncertainty is elevated.',
    fictionalAssumption: true as const,
  }),
  Object.freeze({
    id: 'resilience-hard-work',
    kind: 'complementary',
    traits: Object.freeze(['resilience', 'hard-work'] as const),
    dimensions: Object.freeze(['emotionalStability', 'persistence'] as const),
    effect: 'Bounded composure synergy under setback pressure and energy strain without overriding recovery needs.',
    fictionalAssumption: true as const,
  }),
  Object.freeze({
    id: 'charisma-motivation',
    kind: 'complementary',
    traits: Object.freeze(['charisma', 'motivation'] as const),
    dimensions: Object.freeze(['cooperation', 'emotionalStability'] as const),
    effect: 'Bounded social-alignment synergy when cooperative opportunities exist.',
    fictionalAssumption: true as const,
  }),
  Object.freeze({
    id: 'talent-discipline',
    kind: 'complementary',
    traits: Object.freeze(['talent', 'discipline'] as const),
    dimensions: Object.freeze(['creativity', 'planning'] as const),
    effect: 'Bounded synthesis synergy on puzzling inspection and adaptive replanning.',
    fictionalAssumption: true as const,
  }),
  Object.freeze({
    id: 'ambition-caution',
    kind: 'conflicting',
    traits: Object.freeze(['ambition', 'caution'] as const),
    dimensions: Object.freeze(['competitiveness', 'riskTolerance'] as const),
    effect: 'Bounded push-vs-safety friction under risk or uncertainty, preventing guaranteed bold commitments.',
    fictionalAssumption: true as const,
  }),
  Object.freeze({
    id: 'ego-patience',
    kind: 'conflicting',
    traits: Object.freeze(['ego', 'patience'] as const),
    dimensions: Object.freeze(['competitiveness', 'selfControl'] as const),
    effect: 'Bounded drive-vs-restraint tension on impulsive exploration or passive waiting under urgency.',
    fictionalAssumption: true as const,
  }),
  Object.freeze({
    id: 'obsession-resilience-gap',
    kind: 'conflicting',
    traits: Object.freeze(['obsession', 'resilience'] as const),
    dimensions: Object.freeze(['persistence', 'emotionalStability'] as const),
    effect: 'High persistence paired with low stability creates bounded tunnel-vision drag against replanning, resting, and waiting.',
    fictionalAssumption: true as const,
  }),
  Object.freeze({
    id: 'impatience-patience',
    kind: 'conflicting',
    traits: Object.freeze(['impatience', 'patience'] as const),
    dimensions: Object.freeze(['riskTolerance', 'selfControl'] as const),
    effect: 'High risk appetite paired with low self-control triggers bounded overreach drag under combined danger and uncertainty.',
    fictionalAssumption: true as const,
  }),
  Object.freeze({
    id: 'obsession-adaptability',
    kind: 'conflicting',
    traits: Object.freeze(['obsession', 'adaptability'] as const),
    dimensions: Object.freeze(['persistence', 'adaptability'] as const),
    effect: 'Bounded stay-vs-pivot friction under setbacks or novelty.',
    fictionalAssumption: true as const,
  }),
  Object.freeze({
    id: 'complacency-curiosity',
    kind: 'conflicting',
    traits: Object.freeze(['complacency', 'curiosity'] as const),
    dimensions: Object.freeze(['resourceEfficiency', 'curiosity'] as const),
    effect: 'Efficiency-focused low curiosity creates bounded inertia against exploration and replanning when urgency is low.',
    fictionalAssumption: true as const,
  }),
])

/**
 * Twelve bounded dimension-based compositional interaction rules.
 * Weights are individually bounded in `[-0.5, 0.5]`, and the combined sum passes through a smooth
 * `tanh` cap so stacking multiple synergies never produces guaranteed actions or unbounded scores.
 */
export const COMPOSITIONAL_INTERACTION_RULES: readonly CompositionalInteractionRule[] = Object.freeze([
  Object.freeze({
    id: 'structured-persistence',
    kind: 'synergy',
    label: 'Structured persistence',
    description: 'Fictional synergy combining planning and persistence for methodical progress.',
    dimensions: Object.freeze(['planning', 'persistence'] as const),
    signs: Object.freeze([1, 1] as const),
    weight: 0.32,
    actionKinds: Object.freeze(['navigate', 'collect', 'inspect'] as const),
    representativePairs: Object.freeze(['discipline+hard-work', 'ambition+patience'] as const),
    contextGate: (ctx: NormalizedContextSignals) => clampUnit(0.4 + 0.6 * Math.max(ctx.goalProximity, ctx.energyDeficit, 1 - ctx.novelty)),
  }),
  Object.freeze({
    id: 'calm-deliberation',
    kind: 'synergy',
    label: 'Calm deliberation',
    description: 'Fictional synergy combining self-control and learning rate under risk or uncertainty.',
    dimensions: Object.freeze(['selfControl', 'learningRate'] as const),
    signs: Object.freeze([1, 1] as const),
    weight: 0.3,
    actionKinds: Object.freeze(['inspect', 'wait', 'rest'] as const),
    representativePairs: Object.freeze(['patience+wisdom', 'caution+wisdom'] as const),
    contextGate: (ctx: NormalizedContextSignals) => clampUnit(0.35 + 0.65 * Math.max(ctx.uncertainty, ctx.risk)),
  }),
  Object.freeze({
    id: 'exploratory-agility',
    kind: 'synergy',
    label: 'Exploratory agility',
    description: 'Fictional synergy combining curiosity and adaptability when novelty or uncertainty rises.',
    dimensions: Object.freeze(['curiosity', 'adaptability'] as const),
    signs: Object.freeze([1, 1] as const),
    weight: 0.34,
    actionKinds: Object.freeze(['explore', 'replan'] as const),
    representativePairs: Object.freeze(['curiosity+adaptability', 'talent+motivation'] as const),
    contextGate: (ctx: NormalizedContextSignals) => clampUnit(0.3 + 0.7 * Math.max(ctx.novelty, ctx.uncertainty)),
  }),
  Object.freeze({
    id: 'composed-recovery',
    kind: 'synergy',
    label: 'Composed recovery',
    description: 'Fictional synergy combining emotional stability and persistence through setbacks.',
    dimensions: Object.freeze(['emotionalStability', 'persistence'] as const),
    signs: Object.freeze([1, 1] as const),
    weight: 0.3,
    actionKinds: Object.freeze(['navigate', 'collect', 'replan'] as const),
    representativePairs: Object.freeze(['resilience+hard-work', 'patience+resilience'] as const),
    contextGate: (ctx: NormalizedContextSignals) => clampUnit(0.3 + 0.7 * Math.max(ctx.setbackPressure, ctx.energyDeficit)),
  }),
  Object.freeze({
    id: 'persuasive-alignment',
    kind: 'synergy',
    label: 'Persuasive alignment',
    description: 'Fictional synergy combining cooperation and steadiness when social value is available.',
    dimensions: Object.freeze(['cooperation', 'emotionalStability'] as const),
    signs: Object.freeze([1, 1] as const),
    weight: 0.3,
    actionKinds: 'all',
    representativePairs: Object.freeze(['charisma+motivation', 'charisma+resilience'] as const),
    contextGate: (ctx: NormalizedContextSignals) => clampUnit(
      ctx.socialRole === 'cooperate'
        ? 0.5 + 0.5 * ctx.socialOpportunity
        : 0.25 * ctx.socialOpportunity,
    ),
  }),
  Object.freeze({
    id: 'disciplined-creativity',
    kind: 'synergy',
    label: 'Disciplined creativity',
    description: 'Fictional synergy combining creativity and planning on structured discovery.',
    dimensions: Object.freeze(['creativity', 'planning'] as const),
    signs: Object.freeze([1, 1] as const),
    weight: 0.26,
    actionKinds: Object.freeze(['inspect', 'replan'] as const),
    representativePairs: Object.freeze(['talent+discipline', 'curiosity+wisdom'] as const),
    contextGate: (ctx: NormalizedContextSignals) => clampUnit(0.4 + 0.6 * Math.max(ctx.novelty, ctx.uncertainty)),
  }),
  Object.freeze({
    id: 'ambition-caution-tension',
    kind: 'conflict',
    label: 'Ambition vs caution',
    description: 'Fictional tension where competitive drive meets low risk tolerance in exposed contexts.',
    dimensions: Object.freeze(['competitiveness', 'riskTolerance'] as const),
    signs: Object.freeze([1, -1] as const),
    weight: -0.28,
    actionKinds: Object.freeze(['explore', 'navigate', 'collect'] as const),
    representativePairs: Object.freeze(['ambition+caution', 'ego+discipline'] as const),
    contextGate: (ctx: NormalizedContextSignals) => clampUnit(0.25 + 0.75 * Math.max(ctx.risk, ctx.uncertainty)),
  }),
  Object.freeze({
    id: 'driven-restraint-friction',
    kind: 'conflict',
    label: 'Driven restraint friction',
    description: 'Fictional tension where competitive urgency pushes against deliberate self-control.',
    dimensions: Object.freeze(['competitiveness', 'selfControl'] as const),
    signs: Object.freeze([1, 1] as const),
    weight: -0.24,
    actionKinds: Object.freeze(['explore', 'wait'] as const),
    representativePairs: Object.freeze(['ego+patience', 'ambition+patience'] as const),
    contextGate: (ctx: NormalizedContextSignals) => clampUnit(0.35 + 0.65 * Math.max(ctx.urgency, ctx.risk)),
  }),
  Object.freeze({
    id: 'stubborn-tunnel-vision',
    kind: 'conflict',
    label: 'Stubborn tunnel vision',
    description: 'Fictional tension where high persistence and low emotional stability resist pivoting or recovery.',
    dimensions: Object.freeze(['persistence', 'emotionalStability'] as const),
    signs: Object.freeze([1, -1] as const),
    weight: -0.3,
    actionKinds: Object.freeze(['replan', 'rest', 'wait'] as const),
    representativePairs: Object.freeze(['obsession', 'obsession+ego'] as const),
    contextGate: (ctx: NormalizedContextSignals) => clampUnit(0.25 + 0.75 * Math.max(ctx.setbackPressure, ctx.energyDeficit)),
  }),
  Object.freeze({
    id: 'impulsive-overreach',
    kind: 'conflict',
    label: 'Impulsive overreach',
    description: 'Fictional tension where high risk appetite and low self-control incur overreach drag under danger.',
    dimensions: Object.freeze(['riskTolerance', 'selfControl'] as const),
    signs: Object.freeze([1, -1] as const),
    weight: -0.32,
    actionKinds: Object.freeze(['explore', 'navigate', 'collect'] as const),
    representativePairs: Object.freeze(['impatience', 'ego+talent'] as const),
    contextGate: (ctx: NormalizedContextSignals) => clampUnit(0.2 + 0.8 * (0.5 * ctx.risk + 0.5 * Math.max(ctx.uncertainty, ctx.urgency))),
  }),
  Object.freeze({
    id: 'pivot-vs-stick-tension',
    kind: 'conflict',
    label: 'Pivot vs stay tension',
    description: 'Fictional tension between persistence and adaptability during setbacks or novelty.',
    dimensions: Object.freeze(['persistence', 'adaptability'] as const),
    signs: Object.freeze([1, 1] as const),
    weight: -0.22,
    actionKinds: Object.freeze(['wait', 'navigate', 'explore'] as const),
    representativePairs: Object.freeze(['obsession+adaptability', 'hard-work+adaptability'] as const),
    contextGate: (ctx: NormalizedContextSignals) => clampUnit(0.3 + 0.7 * Math.max(ctx.setbackPressure, ctx.novelty)),
  }),
  Object.freeze({
    id: 'complacent-inertia',
    kind: 'conflict',
    label: 'Complacent inertia',
    description: 'Fictional tension where efficiency-oriented low curiosity slows exploration when urgency is low.',
    dimensions: Object.freeze(['resourceEfficiency', 'curiosity'] as const),
    signs: Object.freeze([1, -1] as const),
    weight: -0.26,
    actionKinds: Object.freeze(['explore', 'replan'] as const),
    representativePairs: Object.freeze(['complacency', 'caution+complacency'] as const),
    contextGate: (ctx: NormalizedContextSignals) => clampUnit(0.4 + 0.6 * (1 - ctx.urgency)),
  }),
])

const VALID_SOCIAL_ROLES = new Set<SocialActionRole>(['none', 'cooperate', 'compete', 'solo'])

function smoothBound(raw: number, cap: number): { readonly value: number; readonly clamped: boolean } {
  const finite = assertFinite(raw, 'alignment')
  if (finite === 0) return { value: 0, clamped: false }
  const scaled = normalizeZero(cap * Math.tanh(finite / cap))
  const clamped = Math.abs(finite) > Math.abs(scaled) + 1e-6
  return { value: clamp(scaled, -cap, cap, 'boundedAlignment'), clamped }
}

function normalizeUnitOptional(value: number | undefined, label: string): number {
  return value === undefined ? 0 : clampUnit(value, label)
}

export function normalizeContextSignals(context?: DecisionContextSignals): NormalizedContextSignals {
  const socialRole = context?.socialRole ?? 'none'
  if (!VALID_SOCIAL_ROLES.has(socialRole)) {
    throw new RangeError(`Invalid socialRole: ${String(socialRole)}`)
  }
  const energyDeficit = context?.energyDeficit !== undefined
    ? clampUnit(context.energyDeficit, 'context.energyDeficit')
    : context?.temporaryState
      ? clampUnit(1 - context.temporaryState.energy, 'context.temporaryState.energy')
      : 0
  return Object.freeze({
    risk: normalizeUnitOptional(context?.risk, 'context.risk'),
    urgency: normalizeUnitOptional(context?.urgency, 'context.urgency'),
    novelty: normalizeUnitOptional(context?.novelty, 'context.novelty'),
    socialOpportunity: normalizeUnitOptional(context?.socialOpportunity, 'context.socialOpportunity'),
    congestion: normalizeUnitOptional(context?.congestion, 'context.congestion'),
    energyDeficit,
    setbackPressure: normalizeUnitOptional(context?.setbackPressure, 'context.setbackPressure'),
    goalProximity: normalizeUnitOptional(context?.goalProximity, 'context.goalProximity'),
    uncertainty: normalizeUnitOptional(context?.uncertainty, 'context.uncertainty'),
    socialRole,
  })
}

function resolveContextualDimensions(
  base: DimensionVector,
  context: DecisionContextSignals | undefined,
): {
  readonly effective: DimensionVector
  readonly deltas: Readonly<Record<PersonalityDimension, number>>
  readonly shiftConflicts: readonly ContextShiftConflict[]
} {
  const maxContextEffect = context?.maxContextEffect === undefined
    ? DEFAULT_MAX_CONTEXT_EFFECT
    : assertFinite(context.maxContextEffect, 'context.maxContextEffect')
  if (maxContextEffect < 0 || maxContextEffect > 0.5) {
    throw new RangeError(`context.maxContextEffect must be within [0, 0.5], received ${maxContextEffect}`)
  }
  const stateDeltas = context?.temporaryState
    ? deriveStateContextDeltas(context.temporaryState, maxContextEffect)
    : undefined
  const explicit = context?.explicitDimensionDeltas

  const effective = {} as Record<PersonalityDimension, number>
  const deltas = {} as Record<PersonalityDimension, number>
  const shiftConflicts: ContextShiftConflict[] = []

  for (const dimension of PERSONALITY_DIMENSIONS) {
    const baseValue = clampSigned(base[dimension], `dimensions.${dimension}`)
    const fromState = stateDeltas?.[dimension] ?? 0
    const rawExplicit = explicit?.[dimension]
    const fromExplicit = rawExplicit === undefined
      ? 0
      : assertFinite(rawExplicit, `context.explicitDimensionDeltas.${dimension}`)
    const boundedDelta = clamp(fromState + fromExplicit, -maxContextEffect, maxContextEffect, `contextDelta.${dimension}`)
    const effectiveValue = clampSigned(baseValue + boundedDelta, `effectiveDimensions.${dimension}`)
    deltas[dimension] = boundedDelta
    effective[dimension] = effectiveValue

    if (
      Math.abs(baseValue) >= 0.05 &&
      Math.abs(boundedDelta) >= 0.05 &&
      Math.sign(baseValue) !== Math.sign(boundedDelta)
    ) {
      const direction = boundedDelta > 0 ? 'up' : 'down'
      shiftConflicts.push(Object.freeze({
        dimension,
        baseValue,
        contextDelta: boundedDelta,
        effectiveValue,
        summary: `Context shifted ${dimension} ${direction} (${boundedDelta.toFixed(3)}) against base bias (${baseValue.toFixed(3)}).`,
      }))
    }
  }

  return {
    effective: Object.freeze(effective) as DimensionVector,
    deltas: Object.freeze(deltas),
    shiftConflicts: Object.freeze(shiftConflicts),
  }
}

function contextualSecondaryWeights(
  kind: ActionKind,
  ctx: NormalizedContextSignals,
): Partial<Record<PersonalityDimension, number>> {
  switch (kind) {
    case 'explore':
      return {
        riskTolerance: 0.45 * ctx.risk,
        adaptability: 0.35 * ctx.novelty,
        competitiveness: 0.2 * ctx.urgency,
        planning: -0.25 * ctx.uncertainty,
      }
    case 'navigate':
      return {
        riskTolerance: 0.35 * ctx.risk,
        competitiveness: 0.4 * ctx.urgency + 0.25 * ctx.goalProximity,
        persistence: 0.3 * ctx.setbackPressure,
        cooperation: 0.2 * ctx.socialOpportunity - 0.15 * ctx.congestion,
      }
    case 'collect':
      return {
        riskTolerance: 0.35 * ctx.risk,
        persistence: 0.25 * ctx.energyDeficit,
        competitiveness: 0.25 * ctx.congestion,
        selfControl: 0.2 * (1 - ctx.urgency),
      }
    case 'inspect':
      return {
        riskTolerance: 0.25 * ctx.risk,
        curiosity: 0.35 * ctx.novelty,
        planning: 0.35 * ctx.uncertainty,
        creativity: 0.25 * ctx.novelty,
        cooperation: 0.15 * ctx.socialOpportunity,
      }
    case 'rest':
      return {
        riskTolerance: 0.25 * ctx.risk,
        resourceEfficiency: 0.4 * ctx.energyDeficit,
        emotionalStability: 0.25 * ctx.setbackPressure,
        competitiveness: -0.45 * ctx.urgency,
        persistence: -0.2 * ctx.goalProximity,
      }
    case 'wait':
      return {
        riskTolerance: 0.25 * ctx.risk,
        selfControl: 0.45 * Math.max(ctx.uncertainty, ctx.risk),
        competitiveness: -0.45 * ctx.urgency,
        cooperation: 0.25 * ctx.socialOpportunity,
        curiosity: -0.25 * ctx.novelty,
        learningRate: 0.25 * ctx.uncertainty,
      }
    case 'replan':
      return {
        riskTolerance: 0.25 * ctx.risk,
        emotionalStability: 0.35 * ctx.setbackPressure,
        persistence: -0.4 * ctx.setbackPressure,
        creativity: 0.3 * ctx.novelty,
        learningRate: 0.25 * ctx.uncertainty,
      }
  }
}

function socialRoleWeights(role: SocialActionRole): Partial<Record<PersonalityDimension, number>> {
  if (role === 'cooperate') {
    return { cooperation: 0.45, emotionalStability: 0.15, competitiveness: -0.25 }
  }
  if (role === 'compete') {
    return { competitiveness: 0.45, riskTolerance: 0.15, cooperation: -0.25 }
  }
  if (role === 'solo') {
    return { persistence: 0.2, competitiveness: 0.2, cooperation: -0.3 }
  }
  return {}
}

function ruleApplies(rule: CompositionalInteractionRule, kind: ActionKind): boolean {
  return rule.actionKinds === 'all' || rule.actionKinds.includes(kind)
}

function compareByMagnitudeThenId(
  a: { readonly contribution: number; readonly ruleId: string },
  b: { readonly contribution: number; readonly ruleId: string },
): number {
  const diff = Math.abs(b.contribution) - Math.abs(a.contribution)
  if (Math.abs(diff) > 1e-12) return diff
  return a.ruleId < b.ruleId ? -1 : a.ruleId > b.ruleId ? 1 : 0
}

/**
 * Evaluate bounded, contextual personality alignment and bounded, compositional dimension
 * interactions for one candidate action. Every returned value is finite and normalized inside
 * `[-maxPersonalityEffect, +maxPersonalityEffect]` and `[-maxInteractionEffect, +maxInteractionEffect]`.
 */
export function evaluateContextualPersonality(
  input: ContextualPersonalityInput,
): ContextualPersonalityBreakdown {
  const maxPersonalityEffect = input.maxPersonalityEffect === undefined
    ? DEFAULT_MAX_PERSONALITY_EFFECT
    : assertFinite(input.maxPersonalityEffect, 'maxPersonalityEffect')
  if (maxPersonalityEffect <= 0 || maxPersonalityEffect > 1) {
    throw new RangeError(`maxPersonalityEffect must be within (0, 1], received ${maxPersonalityEffect}`)
  }
  const maxInteractionEffect = input.maxInteractionEffect === undefined
    ? DEFAULT_MAX_INTERACTION_EFFECT
    : assertFinite(input.maxInteractionEffect, 'maxInteractionEffect')
  if (maxInteractionEffect <= 0 || maxInteractionEffect > 1) {
    throw new RangeError(`maxInteractionEffect must be within (0, 1], received ${maxInteractionEffect}`)
  }

  const context = normalizeContextSignals(input.context)
  const { effective, deltas, shiftConflicts } = resolveContextualDimensions(input.dimensions, input.context)
  const primaryDim = PRIMARY_ACTION_DIMENSIONS[input.kind]
  const primaryWeight = PRIMARY_WEIGHTS[input.kind]
  const secondary = contextualSecondaryWeights(input.kind, context)
  const social = socialRoleWeights(context.socialRole)

  const dimensionTerms: DimensionContextTerm[] = []
  let rawPersonalitySum = 0

  for (const dimension of PERSONALITY_DIMENSIONS) {
    const baseWeight = dimension === primaryDim ? primaryWeight : 0
    const secondaryWeight = secondary[dimension] ?? 0
    const socialWeight = social[dimension] ?? 0
    const contextWeight = normalizeZero(secondaryWeight + socialWeight)
    const totalWeight = normalizeZero(baseWeight + contextWeight)
    if (totalWeight === 0) continue

    const baseValue = clampSigned(input.dimensions[dimension], `dimensions.${dimension}`)
    const contextDelta = deltas[dimension]
    const effectiveValue = effective[dimension]
    const contribution = normalizeZero(effectiveValue * totalWeight)
    rawPersonalitySum += contribution

    const source: DimensionContextTerm['source'] = baseWeight !== 0
      ? 'primary'
      : socialWeight !== 0 && secondaryWeight === 0
        ? 'socialRole'
        : 'contextual'
    dimensionTerms.push(Object.freeze({
      dimension,
      baseValue,
      contextDelta,
      effectiveValue,
      baseWeight,
      contextWeight,
      totalWeight,
      contribution,
      source,
    }))
  }

  dimensionTerms.sort((a, b) => {
    const diff = Math.abs(b.contribution) - Math.abs(a.contribution)
    if (Math.abs(diff) > 1e-12) return diff
    return a.dimension < b.dimension ? -1 : a.dimension > b.dimension ? 1 : 0
  })

  rawPersonalitySum = normalizeZero(rawPersonalitySum)
  const boundedPersonality = smoothBound(rawPersonalitySum, maxPersonalityEffect)

  const rules = input.rules ?? COMPOSITIONAL_INTERACTION_RULES
  const activeInteractions: ActiveInteractionEntry[] = []
  let rawInteractionSum = 0

  for (const rule of rules) {
    if (!ruleApplies(rule, input.kind)) continue
    const safeWeight = clamp(rule.weight, -0.5, 0.5, `interactionRule.${rule.id}.weight`)
    const d0 = clampUnit(rule.signs[0] * effective[rule.dimensions[0]])
    const d1 = clampUnit(rule.signs[1] * effective[rule.dimensions[1]])
    const strength = normalizeZero(d0 * d1)
    if (strength <= 1e-9) continue

    const contextGate = clampUnit(rule.contextGate(context), `interactionRule.${rule.id}.contextGate`)
    if (contextGate <= 1e-9) continue

    const contribution = normalizeZero(safeWeight * strength * contextGate)
    if (Math.abs(contribution) <= 1e-9) continue

    rawInteractionSum += contribution
    const pole0 = `${rule.signs[0] > 0 ? '+' : '-'}${rule.dimensions[0]}`
    const pole1 = `${rule.signs[1] > 0 ? '+' : '-'}${rule.dimensions[1]}`
    activeInteractions.push(Object.freeze({
      ruleId: rule.id,
      kind: rule.kind,
      label: rule.label,
      dimensions: rule.dimensions,
      strength,
      contextGate,
      weight: safeWeight,
      contribution,
      representativePairs: rule.representativePairs,
      summary: `${rule.label} (${pole0}, ${pole1}) contributed ${contribution >= 0 ? '+' : ''}${contribution.toFixed(3)} [strength ${strength.toFixed(2)}, gate ${contextGate.toFixed(2)}].`,
    }))
  }

  activeInteractions.sort(compareByMagnitudeThenId)
  rawInteractionSum = normalizeZero(rawInteractionSum)
  const boundedInteraction = smoothBound(rawInteractionSum, maxInteractionEffect)

  const synergies = Object.freeze(activeInteractions.filter((entry) => entry.kind === 'synergy'))
  const conflicts = Object.freeze(activeInteractions.filter((entry) => entry.kind === 'conflict'))

  return Object.freeze({
    actionKind: input.kind,
    context,
    effectiveDimensions: effective,
    dimensionTerms: Object.freeze(dimensionTerms),
    rawPersonalitySum,
    personalityAlignment: boundedPersonality.value,
    personalityClamped: boundedPersonality.clamped,
    activeInteractions: Object.freeze(activeInteractions),
    synergies,
    conflicts,
    contextShiftConflicts: shiftConflicts,
    rawInteractionSum,
    interactionAlignment: boundedInteraction.value,
    interactionCapped: boundedInteraction.clamped,
    fictionalAssumptionNote: FICTIONAL_PERSONALITY_DISCLAIMER,
  })
}
