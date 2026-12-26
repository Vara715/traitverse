import { ContentIdSchema, NameSchema } from '@traitverse/schema/shared'
import type { AgentId } from '@traitverse/schema/shared'
import type { DirectionalRelationship } from './types'

export const SOCIAL_STRATEGY_IDS = [
  'cooperative',
  'balanced',
  'competitive',
  'opportunistic',
  'solo',
  'teamFirst',
] as const

export type SocialStrategyId = (typeof SOCIAL_STRATEGY_IDS)[number]

export type TeamRoleId = 'scout' | 'anchor' | 'collector' | 'coordinator' | 'solver' | 'support'

export interface SocialStrategyProfile {
  readonly id: SocialStrategyId
  readonly name: string
  readonly description: string
  readonly cooperationBias: number
  readonly trustThreshold: number
  readonly rivalryTolerance: number
  readonly proposalGainFloor: number
  readonly shareCluesWithAllies: boolean
  readonly shareCluesWithRivals: boolean
  readonly preferTeamObjectives: boolean
  readonly yieldToTeammates: boolean
  readonly fallbackToSolo: boolean
  readonly departureRivalryThreshold: number
  readonly maxActiveAlliances: number
  readonly communicationBudgetPerWindow: number
  readonly windowTicks: number
}

export interface TeamStrategyConfig {
  readonly id: string
  readonly name: string
  readonly teamId: string
  readonly strategyId: SocialStrategyId
  readonly memberIds: readonly AgentId[]
  readonly preferTeamObjectives: boolean
  readonly shareCluesWithAllies: boolean
  readonly shareCluesWithRivals: boolean
  readonly yieldToTeammates: boolean
  readonly fallbackToSolo: boolean
  readonly cooperationBias: number
  readonly rivalryTolerance: number
}

export interface StrategyIssue {
  readonly path: readonly (string | number)[]
  readonly message: string
}

export const BUILTIN_SOCIAL_STRATEGIES: Readonly<Record<SocialStrategyId, SocialStrategyProfile>> = Object.freeze({
  cooperative: Object.freeze({
    id: 'cooperative',
    name: 'Cooperative',
    description: 'Prioritizes clue sharing, mutual trust, synchronized switches, and stable alliances.',
    cooperationBias: 0.8,
    trustThreshold: 0.35,
    rivalryTolerance: 0.55,
    proposalGainFloor: 0.25,
    shareCluesWithAllies: true,
    shareCluesWithRivals: false,
    preferTeamObjectives: true,
    yieldToTeammates: true,
    fallbackToSolo: true,
    departureRivalryThreshold: 0.85,
    maxActiveAlliances: 4,
    communicationBudgetPerWindow: 12,
    windowTicks: 120,
  }),
  balanced: Object.freeze({
    id: 'balanced',
    name: 'Balanced',
    description: 'Weighs cooperation and independent utility equally without locking into either path.',
    cooperationBias: 0.5,
    trustThreshold: 0.45,
    rivalryTolerance: 0.45,
    proposalGainFloor: 0.4,
    shareCluesWithAllies: true,
    shareCluesWithRivals: false,
    preferTeamObjectives: true,
    yieldToTeammates: true,
    fallbackToSolo: true,
    departureRivalryThreshold: 0.72,
    maxActiveAlliances: 3,
    communicationBudgetPerWindow: 8,
    windowTicks: 120,
  }),
  competitive: Object.freeze({
    id: 'competitive',
    name: 'Competitive',
    description: 'Prioritizes individual resource/score capture while allowing selective alliances when gain is high.',
    cooperationBias: 0.25,
    trustThreshold: 0.6,
    rivalryTolerance: 0.35,
    proposalGainFloor: 0.65,
    shareCluesWithAllies: true,
    shareCluesWithRivals: false,
    preferTeamObjectives: false,
    yieldToTeammates: false,
    fallbackToSolo: true,
    departureRivalryThreshold: 0.55,
    maxActiveAlliances: 1,
    communicationBudgetPerWindow: 6,
    windowTicks: 120,
  }),
  opportunistic: Object.freeze({
    id: 'opportunistic',
    name: 'Opportunistic',
    description: 'Forms short-term alliances when mutual payoff exceeds solo reward and departs cleanly once rivalry climbs.',
    cooperationBias: 0.55,
    trustThreshold: 0.4,
    rivalryTolerance: 0.5,
    proposalGainFloor: 0.5,
    shareCluesWithAllies: true,
    shareCluesWithRivals: true,
    preferTeamObjectives: false,
    yieldToTeammates: false,
    fallbackToSolo: true,
    departureRivalryThreshold: 0.6,
    maxActiveAlliances: 2,
    communicationBudgetPerWindow: 10,
    windowTicks: 120,
  }),
  solo: Object.freeze({
    id: 'solo',
    name: 'Solo',
    description: 'Prefers self-reliant exploration, recovery, and puzzle completion with minimal communication overhead.',
    cooperationBias: 0.1,
    trustThreshold: 0.75,
    rivalryTolerance: 0.25,
    proposalGainFloor: 0.8,
    shareCluesWithAllies: false,
    shareCluesWithRivals: false,
    preferTeamObjectives: false,
    yieldToTeammates: false,
    fallbackToSolo: true,
    departureRivalryThreshold: 0.45,
    maxActiveAlliances: 1,
    communicationBudgetPerWindow: 3,
    windowTicks: 120,
  }),
  teamFirst: Object.freeze({
    id: 'teamFirst',
    name: 'Team First',
    description: 'Coordinates strictly with assigned teammates on quorum/all-member objectives and shares discoveries internally.',
    cooperationBias: 0.9,
    trustThreshold: 0.3,
    rivalryTolerance: 0.65,
    proposalGainFloor: 0.2,
    shareCluesWithAllies: true,
    shareCluesWithRivals: false,
    preferTeamObjectives: true,
    yieldToTeammates: true,
    fallbackToSolo: false,
    departureRivalryThreshold: 0.9,
    maxActiveAlliances: 5,
    communicationBudgetPerWindow: 16,
    windowTicks: 120,
  }),
})

function isStrategyId(value: unknown): value is SocialStrategyId {
  return typeof value === 'string' && (SOCIAL_STRATEGY_IDS as readonly string[]).includes(value)
}

function isUnit(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
}

export function validateSocialStrategyProfile(
  profile: SocialStrategyProfile,
): { readonly ok: true; readonly profile: SocialStrategyProfile } | { readonly ok: false; readonly issues: readonly StrategyIssue[] } {
  const issues: StrategyIssue[] = []
  if (!isStrategyId(profile.id)) {
    issues.push({ path: ['id'], message: `Unsupported strategy id '${String(profile.id)}'` })
  }
  if (!NameSchema.safeParse(profile.name).success) {
    issues.push({ path: ['name'], message: 'Strategy name must be 1–80 characters' })
  }
  if (typeof profile.description !== 'string' || profile.description.length > 512) {
    issues.push({ path: ['description'], message: 'Strategy description must be up to 512 characters' })
  }
  if (!isUnit(profile.cooperationBias)) issues.push({ path: ['cooperationBias'], message: 'cooperationBias must be in [0, 1]' })
  if (!isUnit(profile.trustThreshold)) issues.push({ path: ['trustThreshold'], message: 'trustThreshold must be in [0, 1]' })
  if (!isUnit(profile.rivalryTolerance)) issues.push({ path: ['rivalryTolerance'], message: 'rivalryTolerance must be in [0, 1]' })
  if (!isUnit(profile.proposalGainFloor)) issues.push({ path: ['proposalGainFloor'], message: 'proposalGainFloor must be in [0, 1]' })
  if (!isUnit(profile.departureRivalryThreshold)) {
    issues.push({ path: ['departureRivalryThreshold'], message: 'departureRivalryThreshold must be in [0, 1]' })
  }
  if (!Number.isInteger(profile.maxActiveAlliances) || profile.maxActiveAlliances < 0 || profile.maxActiveAlliances > 10) {
    issues.push({ path: ['maxActiveAlliances'], message: 'maxActiveAlliances must be an integer in 0..10' })
  }
  if (!Number.isInteger(profile.communicationBudgetPerWindow) || profile.communicationBudgetPerWindow < 0 || profile.communicationBudgetPerWindow > 256) {
    issues.push({ path: ['communicationBudgetPerWindow'], message: 'communicationBudgetPerWindow must be an integer in 0..256' })
  }
  if (!Number.isInteger(profile.windowTicks) || profile.windowTicks < 1 || profile.windowTicks > 108_000) {
    issues.push({ path: ['windowTicks'], message: 'windowTicks must be an integer in 1..108000' })
  }
  if (issues.length > 0) return { ok: false, issues }
  return { ok: true, profile }
}

export function validateTeamStrategyConfig(
  config: TeamStrategyConfig,
  knownTeamIds?: ReadonlySet<string>,
): { readonly ok: true; readonly config: TeamStrategyConfig } | { readonly ok: false; readonly issues: readonly StrategyIssue[] } {
  const issues: StrategyIssue[] = []
  if (!ContentIdSchema.safeParse(config.id).success) {
    issues.push({ path: ['id'], message: `Invalid team strategy id '${config.id}'` })
  }
  if (!NameSchema.safeParse(config.name).success) {
    issues.push({ path: ['name'], message: 'Team strategy name must be 1–80 characters' })
  }
  if (!ContentIdSchema.safeParse(config.teamId).success) {
    issues.push({ path: ['teamId'], message: `Invalid teamId '${config.teamId}'` })
  } else if (knownTeamIds && !knownTeamIds.has(config.teamId)) {
    issues.push({ path: ['teamId'], message: `Unknown teamId '${config.teamId}'` })
  }
  if (!isStrategyId(config.strategyId)) {
    issues.push({ path: ['strategyId'], message: `Unsupported strategyId '${String(config.strategyId)}'` })
  }
  if (!isUnit(config.cooperationBias)) issues.push({ path: ['cooperationBias'], message: 'cooperationBias must be in [0, 1]' })
  if (!isUnit(config.rivalryTolerance)) issues.push({ path: ['rivalryTolerance'], message: 'rivalryTolerance must be in [0, 1]' })
  const seen = new Set<string>()
  for (let i = 0; i < config.memberIds.length; i += 1) {
    const member = config.memberIds[i]
    if (!member) continue
    if (seen.has(member)) {
      issues.push({ path: ['memberIds', i], message: `Duplicate member '${member}'` })
    }
    seen.add(member)
  }
  if (issues.length > 0) return { ok: false, issues }
  return { ok: true, config }
}

const ROLE_ORDER: readonly TeamRoleId[] = ['coordinator', 'anchor', 'solver', 'collector', 'scout', 'support']

/** Deterministically assign complementary roles to a sorted team roster. */
export function assignTeamRoles(memberIds: readonly AgentId[]): ReadonlyMap<AgentId, TeamRoleId> {
  const sorted = [...memberIds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const result = new Map<AgentId, TeamRoleId>()
  for (let i = 0; i < sorted.length; i += 1) {
    const member = sorted[i]
    const role = ROLE_ORDER[i % ROLE_ORDER.length]
    if (member && role) result.set(member, role)
  }
  return result
}

export interface StrategyDecisionInput {
  readonly profile: SocialStrategyProfile
  readonly cooperationAllowed: boolean
  readonly sameTeam: boolean
  readonly relationship: Pick<DirectionalRelationship, 'trust' | 'rivalry' | 'cooperationPropensity'>
  readonly expectedGain: number
  readonly independentGain: number
  readonly energy: number
  readonly activeAllianceCount: number
  readonly messagesSentInWindow: number
}

export interface StrategyDecisionOutcome {
  readonly shouldProposeAlliance: boolean
  readonly shouldAcceptAlliance: boolean
  readonly shouldShareClue: boolean
  readonly shouldYieldResource: boolean
  readonly shouldDepartAlliance: boolean
  readonly reasons: readonly string[]
}

/**
 * Pure deterministic evaluator combining a strategy profile, team relation,
 * directional relationship edge, bounded window message budget, and utility tradeoff.
 */
export function evaluateSocialStrategyDecision(input: StrategyDecisionInput): StrategyDecisionOutcome {
  const { profile, relationship } = input
  const reasons: string[] = []
  const underBudget = input.messagesSentInWindow < profile.communicationBudgetPerWindow
  const hasAllianceSlot = input.activeAllianceCount < profile.maxActiveAlliances
  const lowEnergy = input.energy < 0.15
  const teamBoost = input.sameTeam && profile.preferTeamObjectives ? 0.2 : 0
  const effectiveTrust = Math.min(1, relationship.trust + teamBoost)
  const netGain = input.expectedGain - input.independentGain + (profile.cooperationBias - 0.5) * 0.4 + teamBoost
  const highRivalry = relationship.rivalry > profile.rivalryTolerance
  const shouldDepartAlliance = relationship.rivalry >= profile.departureRivalryThreshold && !(input.sameTeam && !profile.fallbackToSolo)

  if (!input.cooperationAllowed) reasons.push('cooperationDisabled')
  if (!underBudget) reasons.push('communicationBudgetReached')
  if (!hasAllianceSlot) reasons.push('allianceCapReached')
  if (lowEnergy) reasons.push('lowEnergy')
  if (highRivalry) reasons.push('rivalryAboveTolerance')
  if (shouldDepartAlliance) reasons.push('departureThresholdReached')

  const shouldAcceptAlliance =
    input.cooperationAllowed &&
    !lowEnergy &&
    hasAllianceSlot &&
    !highRivalry &&
    effectiveTrust >= profile.trustThreshold &&
    input.expectedGain >= profile.proposalGainFloor &&
    netGain >= 0

  const shouldProposeAlliance = shouldAcceptAlliance && underBudget && (!input.sameTeam || profile.preferTeamObjectives)
  const shouldShareClue =
    underBudget &&
    (input.sameTeam ? profile.shareCluesWithAllies : profile.shareCluesWithRivals && !highRivalry)
  const shouldYieldResource = input.sameTeam && profile.yieldToTeammates && input.energy >= 0.45

  if (shouldAcceptAlliance) reasons.push('mutualUtilityPositive')
  if (shouldShareClue) reasons.push('clueSharingEnabled')
  if (shouldYieldResource) reasons.push('teammateYield')

  return {
    shouldProposeAlliance,
    shouldAcceptAlliance,
    shouldShareClue,
    shouldYieldResource,
    shouldDepartAlliance,
    reasons,
  }
}
