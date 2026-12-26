import type { AgentId } from '@traitverse/schema/index'
import {
  BUILTIN_SOCIAL_STRATEGIES,
  SOCIAL_STRATEGY_IDS,
  assignTeamRoles,
  createMessagingState,
  evaluateSocialStrategyDecision,
  sendMessage,
  validateSocialStrategyProfile,
  validateTeamStrategyConfig,
} from './index'
import type { MessageWorldView } from './index'

const testRunner = 'vitest'
const { describe, expect, it } = (await import(/* @vite-ignore */ testRunner)) as {
  describe: (name: string, fn: () => void) => void
  it: (name: string, fn: () => void) => void
  expect: (actual: unknown) => {
    toBe(expected: unknown): void
    toBeLessThanOrEqual(expected: number): void
    toEqual(expected: unknown): void
  }
}

const adaId: AgentId = 'agent:ada'
const solId: AgentId = 'agent:sol'
const miraId: AgentId = 'agent:mira'

describe('social and team strategy profiles', () => {
  it('validates all built-in strategy profiles and team strategy configurations', () => {
    for (const id of SOCIAL_STRATEGY_IDS) {
      expect(validateSocialStrategyProfile(BUILTIN_SOCIAL_STRATEGIES[id]).ok).toBe(true)
    }
    expect(validateTeamStrategyConfig({
      id: 'cobalt_coop',
      name: 'Cobalt Cooperation',
      teamId: 'cobalt',
      strategyId: 'teamFirst',
      memberIds: [adaId, miraId],
      preferTeamObjectives: true,
      shareCluesWithAllies: true,
      shareCluesWithRivals: false,
      yieldToTeammates: true,
      fallbackToSolo: false,
      cooperationBias: 0.9,
      rivalryTolerance: 0.65,
    }, new Set(['cobalt', 'amber'])).ok).toBe(true)
    expect(validateTeamStrategyConfig({
      id: 'bad_team',
      name: 'Unknown Team',
      teamId: 'ghost',
      strategyId: 'balanced',
      memberIds: [adaId],
      preferTeamObjectives: true,
      shareCluesWithAllies: true,
      shareCluesWithRivals: false,
      yieldToTeammates: true,
      fallbackToSolo: true,
      cooperationBias: 0.5,
      rivalryTolerance: 0.4,
    }, new Set(['cobalt'])).ok).toBe(false)
  })

  it('evaluates cooperative, competitive, and solo strategy tradeoffs deterministically', () => {
    const neutralRel = { trust: 0.55, rivalry: 0.2, cooperationPropensity: 0.55 }
    const rivalRel = { trust: 0.35, rivalry: 0.8, cooperationPropensity: 0.2 }

    const coop = evaluateSocialStrategyDecision({
      profile: BUILTIN_SOCIAL_STRATEGIES.cooperative,
      cooperationAllowed: true,
      sameTeam: true,
      relationship: neutralRel,
      expectedGain: 0.6,
      independentGain: 0.5,
      energy: 0.8,
      activeAllianceCount: 0,
      messagesSentInWindow: 1,
    })
    expect(coop.shouldAcceptAlliance).toBe(true)
    expect(coop.shouldShareClue).toBe(true)
    expect(coop.shouldYieldResource).toBe(true)

    const solo = evaluateSocialStrategyDecision({
      profile: BUILTIN_SOCIAL_STRATEGIES.solo,
      cooperationAllowed: true,
      sameTeam: false,
      relationship: neutralRel,
      expectedGain: 0.6,
      independentGain: 0.5,
      energy: 0.8,
      activeAllianceCount: 0,
      messagesSentInWindow: 0,
    })
    expect(solo.shouldAcceptAlliance).toBe(false)
    expect(solo.shouldShareClue).toBe(false)

    const compDepart = evaluateSocialStrategyDecision({
      profile: BUILTIN_SOCIAL_STRATEGIES.competitive,
      cooperationAllowed: true,
      sameTeam: false,
      relationship: rivalRel,
      expectedGain: 0.4,
      independentGain: 0.7,
      energy: 0.8,
      activeAllianceCount: 1,
      messagesSentInWindow: 0,
    })
    expect(compDepart.shouldDepartAlliance).toBe(true)
    expect(compDepart.shouldAcceptAlliance).toBe(false)
  })

  it('assigns deterministic complementary roles independent of input ordering', () => {
    const a = assignTeamRoles([miraId, adaId, solId])
    const b = assignTeamRoles([solId, miraId, adaId])
    expect([...a.entries()]).toEqual([...b.entries()])
    expect(a.get(adaId)).toBe('coordinator')
  })

  it('bounds messageIndex retention across long-duration proposal bursts', () => {
    const state = createMessagingState('run:long-msg', {
      maxRange: 50,
      globalCooldownTicks: 0,
      pairCooldownTicks: 0,
      perTypeCooldownTicks: { allianceProposal: 0 },
      maxMessageHistory: 64,
    })
    const view: MessageWorldView = {
      positions: new Map([
        [adaId, { x: 10, y: 10 }],
        [solId, { x: 12, y: 10 }],
      ]),
      activeAgents: new Set([adaId, solId]),
    }
    for (let tick = 1; tick <= 220; tick += 1) {
      sendMessage(state, {
        type: 'allianceProposal',
        from: adaId,
        to: solId,
        scope: 'temporary',
      }, tick, view)
    }
    expect(state.messageIndex.size).toBeLessThanOrEqual(128)
  })
})
