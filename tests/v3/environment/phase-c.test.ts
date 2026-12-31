import { describe, expect, it } from 'vitest'
import {
  ALL_V3_ENVIRONMENT_SCENARIOS, BARRIER_ALTERNATE_SCENARIO, COOP_BRIDGE_SCENARIO,
  MOVING_OBSTACLE_TIMING_SCENARIO, MULTI_SOLUTION_VAULT_SCENARIO, SURVIVAL_EXCHANGE_SCENARIO,
} from '../../../packages/content/src/scenarios/v3/index'
import { createSimulation } from '../../../packages/core/src/index'
import {
  auditEnvironmentInvariants, createEnvironmentConfiguration, createEnvironmentRuntime,
  executeEnvironmentAction, perceiveEnvironment, restoreEnvironmentState, serializeEnvironmentState, stepEnvironmentTick,
} from '../../../packages/core/src/environment/index'
import { Run } from '../../../packages/core/src/simulation/run'
import { checkReplayCompatibility, verifyReplayCheckpoints } from '../../../packages/core/src/replay/index'
import { parseConfiguration, parseSnapshot } from '../../../packages/schema/src/index'
import type { EnvironmentScenario } from '../../../packages/schema/src/environment/index'

const id = 'run:phase-c'
const ada = 'agent:ada'
const sol = 'agent:sol'

function observe(scenario: EnvironmentScenario, seed: number, social = true) {
  const run = new Run(createEnvironmentConfiguration({ ...scenario, seed }, { social }), id)
  const env = run.environment!
  let survey = 0, moving = false, expired = false, maxNodes = 0
  const seen = new Set<string>()
  const actions: string[] = []
  const finishes: number[] = []
  for (let i = 0; i < 120 && !run.ended; i++) {
    const previous = env.state.eventSeq
    run.step()
    for (const e of env.state.events) {
      if (e.sequence > previous && e.actionId && !['walk', 'wait'].includes(e.actionId) &&
          ['actionApplied', 'itemTransferred', 'assistanceRequested', 'actionFailed', 'actionPartial'].includes(e.type)) {
        actions.push(e.actionId)
      }
    }
    for (const event of run.drain()) {
      if (event.type === 'goalCrossed') finishes.push(event.tick)
      if (event.type !== 'decision') continue
      const intent = env.intents.get(event.decision.agentId)!
      maxNodes = Math.max(maxNodes, intent.nodes)
      if (event.decision.selected === 'walk' && intent.plan[0]?.target === null) survey++
      if (intent.invalidation === 'moving') moving = true
      if (intent.invalidation === 'expired') expired = true
      for (const o of event.decision.observations) if (o.source.type === 'sight' && o.subject.startsWith('object:')) seen.add(o.subject)
    }
  }
  expect(maxNodes).toBeLessThanOrEqual(scenario.planningBudget.maxNodes)
  expect(auditEnvironmentInvariants(env.state)).toEqual({ ok: true, issues: [] })
  const snapshot = parseSnapshot(run.snapshot())
  return { seed, scenario: scenario.id, social, actions, finishes, seen: seen.size, survey,
    moving, expired, negotiations: run.social.negotiations.negotiations.size,
    consumed: env.state.ledger.consumed, checksum: snapshot.v3!.environment!.checksum }
}

describe('Phase C autonomous strategies', () => {
  for (const seed of [14, 42]) {
    it('compares executed strategies on matched seed ' + seed, () => {
      const results = ALL_V3_ENVIRONMENT_SCENARIOS.map(s => observe(s, seed))
      const solo = observe(BARRIER_ALTERNATE_SCENARIO, seed, false)
      const split = observe(COOP_BRIDGE_SCENARIO, seed, false)
      const byId = (s: EnvironmentScenario) => results.find(r => r.scenario === s.id)!
      const joint = byId(BARRIER_ALTERNATE_SCENARIO)
      const timing = byId(MOVING_OBSTACLE_TIMING_SCENARIO)
      const trading = byId(SURVIVAL_EXCHANGE_SCENARIO)
      console.info(JSON.stringify([...results, solo, split]))
      expect(joint.actions).toEqual(['request_help', 'coop_open_vault'])
      expect(joint.negotiations).toBe(1)
      expect(joint.finishes).toHaveLength(2)
      expect(solo.actions).toEqual(['puzzle_step_1', 'puzzle_step_2'])
      expect(solo.negotiations).toBe(0)
      expect(solo.finishes).toHaveLength(2)
      expect(byId(COOP_BRIDGE_SCENARIO).actions).toContain('build_deck')
      expect(split.actions).not.toContain('build_deck')
      expect(trading.actions).toContain('trade_token_for_prybar')
      expect(trading.consumed).toMatchObject({ ration: 2, token: 3 })
      expect(timing.moving).toBe(true)
      expect(timing.expired).toBe(true)
      expect(timing.survey).toBeGreaterThan(joint.survey)
      expect(byId(MULTI_SOLUTION_VAULT_SCENARIO).actions.at(-1)).toBe(seed === 14 ? 'unlock_vault_key' : 'breach_vault_tool')
      expect(results.find(r => r.scenario === 'puzzle-chain-vault')?.actions).toContain('step_engage')
    })
  }

  it('rebuilds a live agreement, directional knowledge, inventory and plans from both wire formats', () => {
    for (const scenario of [BARRIER_ALTERNATE_SCENARIO, SURVIVAL_EXCHANGE_SCENARIO]) {
      const config = createEnvironmentConfiguration(scenario)
      const live = createSimulation(config, id)
      for (let t = 0; t < 13; t++) live.step()
      live.events()
      const replay = live.serializeReplay()
      expect(replay.engineVersion).toBe('1.2.0')
      expect(checkReplayCompatibility(replay).status).toBe('compatible')
      expect(verifyReplayCheckpoints(replay).ok).toBe(true)
      const frame = live.snapshot().v3!
      expect(frame.environment!.agents.some(a => a.plan.length)).toBe(true)
      expect(frame.agents.some(a => a.knowledge?.length)).toBe(true)
      if (scenario === BARRIER_ALTERNATE_SCENARIO) {
        expect(frame.environment!.agents.map(a => a.role).sort()).toEqual(['anchor', 'coordinator'])
        expect(frame.environment!.agents.every(a => a.phase === 'accepted')).toBe(true)
      } else expect(frame.environment!.agents.some(a => a.inventory.length)).toBe(true)
      const copies = [live.serialize(), replay].map(record => {
        const copy = createSimulation(config, 'run:blank')
        copy.restore(JSON.parse(JSON.stringify(record)))
        expect(copy.snapshot()).toEqual(live.snapshot())
        return copy
      })
      for (let t = 0; t < 30; t++) {
        live.step()
        const expected = live.events()
        for (const copy of copies) {
          copy.step()
          expect(copy.events()).toEqual(expected)
        }
      }
      for (const copy of copies) expect(copy.serialize()).toEqual(live.serialize())
      const damaged = JSON.parse(JSON.stringify(replay)) as typeof replay
      damaged.checkpoints[0]!.snapshot.v3!.environment!.agents[0]!.plan = []
      damaged.checkpoints[0]!.snapshot.v3!.environment!.checksum = '00000000'
      expect(() => live.restore(damaged)).toThrow(/mismatch/)
      expect(live.snapshot()).toEqual(copies[0]!.snapshot())
    }
  })

  it('abandons incompatible or failed agreements and finds an independent solution', () => {
    const base = BARRIER_ALTERNATE_SCENARIO
    const incompatible = { ...base, starts: base.starts.map((s, i) => i ? { ...s, teamId: 'other' } : s),
      objects: base.objects.map(o => o.mechanic?.kind === 'coopSwitch'
        ? { ...o, mechanic: { ...o.mechanic, teamMode: 'sameTeam' as const } } : o) }
    expect(observe(incompatible, 42).negotiations).toBe(0)
    const config = createEnvironmentConfiguration(base)
    const run = new Run(config, id)
    run.step()
    run.step()
    const alliance = [...run.social.negotiations.alliances.values()][0]!
    alliance.roles[sol]!.role = alliance.roles[ada]!.role
    run.step()
    expect(run.snapshot().v3!.environment!.agents.every(a => a.phase === 'fallback')).toBe(true)
    for (let t = 0; t < 48 && !run.ended; t++) run.step()
    expect(run.ended).toBe(true)
    expect(run.social.negotiations.negotiations.size).toBe(1)
    expect(run.environment!.state.events.some(e => e.type === 'coopActivated')).toBe(false)
    expect(run.environment!.state.events.some(e => e.type === 'puzzleAdvanced')).toBe(true)
    expect(run.snapshot().v3!.agents.some(a => a.learning?.some(row => row.actionId === 'coop_open_vault' && row.value < 0))).toBe(true)
  })

  it('requires distinct live occupants and continuous holds, even across a save', () => {
    const base = BARRIER_ALTERNATE_SCENARIO
    const scenario = { ...base, objects: base.objects.map(o => o.mechanic?.kind === 'coopSwitch'
      ? { ...o, mechanic: { ...o.mechanic, holdTicks: 3 } } : o) }
    const state = createEnvironmentRuntime(scenario)
    const first = state.agents.get(ada)!, second = state.agents.get(sol)!
    first.position = { x: 18, y: 22 }
    second.position = { x: 26, y: 22 }
    expect(executeEnvironmentAction(state, ada, 'coop_open_vault', { targetObjectId: 'alpha_plate' }).status).toBe('rejected')
    expect(executeEnvironmentAction(state, ada, 'coop_open_vault', { partnerId: ada }).status).toBe('rejected')
    stepEnvironmentTick(state)
    second.status = 'eliminated'
    expect(perceiveEnvironment(state, ada).facts.find(f => f.coop)?.coop?.satisfied).toBe(false)
    stepEnvironmentTick(state)
    second.status = 'active'
    stepEnvironmentTick(state)
    const restored = restoreEnvironmentState(scenario, serializeEnvironmentState(state))
    expect(executeEnvironmentAction(restored, ada, 'coop_open_vault').status).toBe('partial')
    stepEnvironmentTick(restored)
    stepEnvironmentTick(restored)
    expect(executeEnvironmentAction(restored, ada, 'coop_open_vault').status).toBe('success')
    expect(executeEnvironmentAction(restored, sol, 'coop_open_vault').status).toBe('rejected')
  })

  it('enforces live deadlines, world-action failures and search limits', () => {
    const base = createEnvironmentConfiguration(BARRIER_ALTERNATE_SCENARIO)
    const config = parseConfiguration({ ...base, runtime: { ...base.runtime, v3: { ...base.runtime!.v3,
      worldActions: [{ actionId: 'coop_open_vault', targetObjectId: 'vault_coop', cooldownTicks: 20, successProbability: 0 }] } } })
    const run = new Run(config, id)
    for (let i = 0; i < 100 && !run.ended; i++) run.step()
    expect(run.environment!.state.events.find(e => e.type === 'actionFailed')?.actionId).toBe('coop_open_vault')
    expect(run.environment!.state.events.some(e => e.type === 'puzzleAdvanced')).toBe(true)
    expect(run.ended).toBe(true)
    const tight = { ...BARRIER_ALTERNATE_SCENARIO,
      planningBudget: { maxDepth: 3, maxNodes: 5, maxOperators: 5, maxHorizonTicks: 5 } }
    const result = observe(tight, 14)
    expect(result.negotiations).toBeLessThanOrEqual(2)
    expect(result.actions).not.toContain('coop_open_vault')
  })
})
