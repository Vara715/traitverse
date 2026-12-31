import { describe, expect, it } from 'vitest'
import { createSimulation } from '../../../packages/core/src/index'
import {
  createEnvironmentRuntime,
  evaluateEnvironmentCandidates,
  executeEnvironmentAction,
  getEnvironmentObject,
  perceiveEnvironment,
  planEnvironmentDecision,
  projectScenarioToV1Configuration,
  stepEnvironmentTick,
} from '../../../packages/core/src/environment/index'
import {
  BARRIER_ALTERNATE_SCENARIO,
  COOP_BRIDGE_SCENARIO,
  MOVING_OBSTACLE_TIMING_SCENARIO,
  MULTI_SOLUTION_VAULT_SCENARIO,
  PUZZLE_CHAIN_SCENARIO,
} from '../../../packages/content/src/scenarios/v3/index'

describe('environment perception, action selection, planning, and simulation integration', () => {
  it('enforces occlusion, range, and bounded facts without leaking hidden objects behind barriers', () => {
    const state = createEnvironmentRuntime(MULTI_SOLUTION_VAULT_SCENARIO)
    // Ada starts at (8, 20) facing east toward closed vault_gate at x=40.
    // vault_goal at (64, 16) lies behind the occluding vault_gate!
    const occluded = perceiveEnvironment(state, 'agent:ada', { sensor: { range: 120, occlusionEnabled: true } })
    const ids = new Set(occluded.facts.map(f => f.objectId))
    expect(ids.has('vault_gate')).toBe(true)
    expect(ids.has('vault_goal')).toBe(false)

    // Opening vault_gate reveals vault_goal immediately.
    const gate = state.objects.records.get('vault_gate')!
    state.objects.records.set('vault_gate', { ...gate, object: { ...gate.object, active: false } })
    const revealed = perceiveEnvironment(state, 'agent:ada', { sensor: { range: 120, occlusionEnabled: true } })
    expect(revealed.facts.some(f => f.objectId === 'vault_goal')).toBe(true)

    // Fact count is strictly capped.
    const capped = perceiveEnvironment(state, 'agent:ada', { maxFacts: 3, sensor: { range: 120 } })
    expect(capped.facts.length).toBeLessThanOrEqual(3)

    // Moving obstacle pose & timed opportunity status appear in perception facts.
    const mov = createEnvironmentRuntime(MOVING_OBSTACLE_TIMING_SCENARIO)
    const movFrame = perceiveEnvironment(mov, 'agent:ada', { sensor: { range: 100 } })
    const sweeperFact = movFrame.facts.find(f => f.objectId === 'sweeper_a')!
    expect(sweeperFact.obstacle).not.toBeNull()
    expect(movFrame.facts.find(f => f.objectId === 'bonus_drop')?.opportunity?.state).toBe('upcoming')
  })

  it('considers inspection, tools, rerouting, assistance, waiting, and recovery across situations', () => {
    // Inspection: Ada standing at clue_board chooses inspect_vault_clue.
    const sInspect = createEnvironmentRuntime(MULTI_SOLUTION_VAULT_SCENARIO)
    const board = getEnvironmentObject(sInspect, 'clue_board')!
    sInspect.agents.get('agent:ada')!.position = { x: board.position.x + 2, y: board.position.y + 2 }
    const inspectFrame = perceiveEnvironment(sInspect, 'agent:ada', { sensor: { range: 100 } })
    const inspectSel = evaluateEnvironmentCandidates(inspectFrame, {
      actions: sInspect.actions.ordered,
      items: sInspect.items,
      personality: sInspect.agents.get('agent:ada')!.personality,
    })
    expect(inspectSel.candidates.some(c => c.feasible && c.category === 'inspection')).toBe(true)

    // Tool usage: Ada holding prybar at vault_gate considers tool action.
    const sTool = createEnvironmentRuntime(MULTI_SOLUTION_VAULT_SCENARIO)
    const pry = getEnvironmentObject(sTool, 'prybar_pickup')!
    sTool.agents.get('agent:ada')!.position = { x: pry.position.x + 2, y: pry.position.y + 2 }
    executeEnvironmentAction(sTool, 'agent:ada', 'take_prybar')
    const gate = getEnvironmentObject(sTool, 'vault_gate')!
    sTool.agents.get('agent:ada')!.position = { x: gate.position.x + 1, y: gate.position.y + 4 }
    const toolFrame = perceiveEnvironment(sTool, 'agent:ada', { sensor: { range: 100 } })
    const toolSel = evaluateEnvironmentCandidates(toolFrame, {
      actions: sTool.actions.ordered,
      items: sTool.items,
      personality: sTool.agents.get('agent:ada')!.personality,
    })
    expect(toolSel.candidates.some(c => c.feasible && c.actionId === 'breach_vault_tool' && c.category === 'tool')).toBe(true)
    expect(toolSel.selectedActionId).toBe('breach_vault_tool')

    // Rerouting: when side_passage is open, reroute_side is feasible and considered.
    const sReroute = createEnvironmentRuntime(MULTI_SOLUTION_VAULT_SCENARIO)
    const lever = getEnvironmentObject(sReroute, 'passage_lever')!
    sReroute.agents.get('agent:ada')!.position = { x: lever.position.x + 2, y: lever.position.y + 2 }
    executeEnvironmentAction(sReroute, 'agent:ada', 'open_side_passage')
    const rerouteFrame = perceiveEnvironment(sReroute, 'agent:ada', { sensor: { range: 100 } })
    const rerouteSel = evaluateEnvironmentCandidates(rerouteFrame, {
      actions: sReroute.actions.ordered,
      items: sReroute.items,
    })
    expect(rerouteSel.candidates.some(c => c.feasible && c.actionId === 'reroute_side' && c.category === 'reroute')).toBe(true)

    // Recovery: exhausted Ada at rest_bench selects rest_staging.
    const sRec = createEnvironmentRuntime(MULTI_SOLUTION_VAULT_SCENARIO)
    const bench = getEnvironmentObject(sRec, 'rest_bench')!
    const ada = sRec.agents.get('agent:ada')!
    ada.position = { x: bench.position.x + 2, y: bench.position.y + 2 }
    ada.stats = { ...ada.stats, energy: 0.15, focus: 0.2 }
    const recFrame = perceiveEnvironment(sRec, 'agent:ada', { sensor: { range: 100 } })
    const recSel = evaluateEnvironmentCandidates(recFrame, {
      actions: sRec.actions.ordered,
      items: sRec.items,
    })
    expect(recSel.selectedActionId).toBe('rest_staging')
    expect(recSel.selectedCategory).toBe('recovery')

    // Assistance & waiting: solo on alpha_plate (without partner on beta_plate) considers request_help and wait.
    const sAssist = createEnvironmentRuntime(BARRIER_ALTERNATE_SCENARIO)
    const alphaPlate = getEnvironmentObject(sAssist, 'alpha_plate')!
    sAssist.agents.get('agent:ada')!.position = { x: alphaPlate.position.x + 2, y: alphaPlate.position.y + 2 }
    const assistFrame = perceiveEnvironment(sAssist, 'agent:ada', { sensor: { range: 100 } })
    const assistSel = evaluateEnvironmentCandidates(assistFrame, {
      actions: sAssist.actions.ordered,
      items: sAssist.items,
    })
    expect(assistSel.candidates.some(c => c.feasible && c.category === 'assistance' && c.actionId === 'request_help')).toBe(true)
    expect(assistSel.candidates.some(c => c.feasible && c.category === 'waiting' && c.actionId === 'wait')).toBe(true)
    expect(assistSel.candidates.some(c => !c.feasible && c.actionId === 'coop_open_vault' && c.reason === 'missingPartner')).toBe(true)

    // Incumbent stability margin preserves incumbent when utility delta <= switchMargin.
    const kept = evaluateEnvironmentCandidates(recFrame, {
      actions: sRec.actions.ordered,
      items: sRec.items,
      incumbentActionId: 'rest_staging',
      switchMargin: 0.5,
    })
    expect(kept.selectedActionId).toBe('rest_staging')
  })

  it('plans genuinely different valid strategies to the same vault_gate obstacle within bounds', () => {
    const state = createEnvironmentRuntime(MULTI_SOLUTION_VAULT_SCENARIO)
    const frame = perceiveEnvironment(state, 'agent:ada', { sensor: { range: 120, occlusionEnabled: false } })
    const openVaultGoal = [MULTI_SOLUTION_VAULT_SCENARIO.objectives[0]!]

    const keyPlan = planEnvironmentDecision(frame, {
      actions: state.actions.ordered,
      objects: MULTI_SOLUTION_VAULT_SCENARIO.objects,
      items: state.items,
      goals: openVaultGoal,
      preferredStrategy: 'key',
      disallowedStrategies: ['tool', 'exchange', 'construct', 'reroute'],
    })
    expect(keyPlan.status).toBe('found')
    expect(keyPlan.strategyTags).toContain('key')
    expect(keyPlan.steps.map(s => s.actionId)).toContain('unlock_vault_key')

    const toolPlan = planEnvironmentDecision(frame, {
      actions: state.actions.ordered,
      objects: MULTI_SOLUTION_VAULT_SCENARIO.objects,
      items: state.items,
      goals: openVaultGoal,
      preferredStrategy: 'tool',
      disallowedStrategies: ['key', 'exchange', 'construct', 'reroute'],
    })
    expect(toolPlan.status).toBe('found')
    expect(toolPlan.strategyTags).toContain('tool')
    expect(toolPlan.steps.map(s => s.actionId)).toContain('breach_vault_tool')

    const exchangePlan = planEnvironmentDecision(frame, {
      actions: state.actions.ordered,
      objects: MULTI_SOLUTION_VAULT_SCENARIO.objects,
      items: state.items,
      goals: openVaultGoal,
      preferredStrategy: 'exchange',
      disallowedStrategies: ['key', 'tool', 'construct', 'reroute'],
    })
    expect(exchangePlan.status).toBe('found')
    expect(exchangePlan.strategyTags).toContain('exchange')
    expect(exchangePlan.steps.map(s => s.actionId)).toContain('trade_override_pass')

    // Alternate construction objective solved via supported construction plan.
    const constructPlan = planEnvironmentDecision(frame, {
      actions: state.actions.ordered,
      objects: MULTI_SOLUTION_VAULT_SCENARIO.objects,
      items: state.items,
      goals: [MULTI_SOLUTION_VAULT_SCENARIO.objectives[1]!],
      preferredStrategy: 'construct',
      disallowedStrategies: ['key', 'tool', 'exchange', 'reroute'],
      budget: { maxDepth: 8, maxNodes: 256, maxOperators: 48, maxHorizonTicks: 240 },
    })
    expect(constructPlan.status).toBe('found')
    expect(constructPlan.strategyTags).toContain('construct')
    expect(constructPlan.steps.map(s => s.actionId)).toContain('build_bypass')

    // Reroute solution plans opening the temporary side passage and crossing it.
    const rerouteGoal = [{
      id: 'open_side',
      name: 'Open side passage',
      completeWhen: { op: 'objectActive' as const, objectId: 'side_passage', value: false },
      requiredItems: [],
      requiredClues: [],
      utility: 1,
    }]
    const reroutePlan = planEnvironmentDecision(frame, {
      actions: state.actions.ordered,
      objects: MULTI_SOLUTION_VAULT_SCENARIO.objects,
      items: state.items,
      goals: rerouteGoal,
      preferredStrategy: 'reroute',
      disallowedStrategies: ['key', 'tool', 'exchange', 'construct'],
      budget: { maxDepth: 8, maxNodes: 256, maxOperators: 48, maxHorizonTicks: 240 },
    })
    expect(reroutePlan.status).toBe('found')
    expect(reroutePlan.strategyTags).toContain('reroute')
    expect(reroutePlan.steps.map(s => s.actionId)).toContain('open_side_passage')

    // Alternate scenario plans puzzle solution and timed-opportunity waiting solution to vault_gate.
    const altState = createEnvironmentRuntime(BARRIER_ALTERNATE_SCENARIO)
    const altFrame = perceiveEnvironment(altState, 'agent:ada', { sensor: { range: 120, occlusionEnabled: false } })
    const puzzlePlan = planEnvironmentDecision(altFrame, {
      actions: altState.actions.ordered,
      objects: BARRIER_ALTERNATE_SCENARIO.objects,
      items: altState.items,
      goals: BARRIER_ALTERNATE_SCENARIO.objectives,
      disallowedStrategies: ['coop', 'timed'],
    })
    expect(puzzlePlan.status).toBe('found')
    expect(puzzlePlan.steps.map(s => s.actionId)).toContain('puzzle_step_2')

    const timedPlan = planEnvironmentDecision(altFrame, {
      actions: altState.actions.ordered,
      objects: BARRIER_ALTERNATE_SCENARIO.objects,
      items: altState.items,
      goals: BARRIER_ALTERNATE_SCENARIO.objectives,
      disallowedStrategies: ['coop', 'puzzle'],
    })
    expect(timedPlan.status).toBe('found')
    expect(timedPlan.steps.some(s => s.actionId === 'wait')).toBe(true)
    expect(timedPlan.steps.some(s => s.actionId === 'claim_hatch_opp')).toBe(true)

    // Puzzle chain scenario plans clue -> tool -> item -> decode -> calibrate -> engage.
    const chainState = createEnvironmentRuntime(PUZZLE_CHAIN_SCENARIO)
    const chainFrame = perceiveEnvironment(chainState, 'agent:ada', { sensor: { range: 120, occlusionEnabled: false } })
    const chainPlan = planEnvironmentDecision(chainFrame, {
      actions: chainState.actions.ordered,
      objects: PUZZLE_CHAIN_SCENARIO.objects,
      items: chainState.items,
      goals: PUZZLE_CHAIN_SCENARIO.objectives,
      budget: { maxDepth: 14, maxNodes: 512, maxOperators: 64, maxHorizonTicks: 240 },
    })
    expect(chainPlan.status).toBe('found')
    expect(chainPlan.steps.map(s => s.actionId)).toContain('read_alpha_clue')
    expect(chainPlan.steps.map(s => s.actionId)).toContain('step_engage')

    // Bounded node limit terminates gracefully on tight budgets.
    const limited = planEnvironmentDecision(chainFrame, {
      actions: chainState.actions.ordered,
      objects: PUZZLE_CHAIN_SCENARIO.objects,
      items: chainState.items,
      goals: PUZZLE_CHAIN_SCENARIO.objectives,
      budget: { maxDepth: 4, maxNodes: 5, maxOperators: 16, maxHorizonTicks: 60 },
      fallbackActionId: 'walk',
    })
    expect(limited.nodes).toBeLessThanOrEqual(5)
    expect(limited.operatorsConsidered).toBeLessThanOrEqual(16)
    expect(limited.selectedActionId).toBe('walk')
  })

  it('runs projected V3 fixtures deterministically inside createSimulation', () => {
    const v1Multi = projectScenarioToV1Configuration(MULTI_SOLUTION_VAULT_SCENARIO)
    const v1Coop = projectScenarioToV1Configuration(COOP_BRIDGE_SCENARIO)
    for (const config of [v1Multi, v1Coop]) {
      const a = createSimulation(config, 'run:env-a')
      const b = createSimulation(config, 'run:env-b')
      for (let t = 0; t < 45; t++) {
        a.step()
        b.step()
      }
      expect(a.snapshot().agents.map(x => x.position)).toEqual(b.snapshot().agents.map(x => x.position))
      expect(a.snapshot().objects).toEqual(b.snapshot().objects)
    }

    // Also verify moving obstacle runtime determinism across repeated runs.
    const r1 = createEnvironmentRuntime(MOVING_OBSTACLE_TIMING_SCENARIO)
    const r2 = createEnvironmentRuntime(MOVING_OBSTACLE_TIMING_SCENARIO)
    for (let t = 0; t < 40; t++) {
      stepEnvironmentTick(r1)
      stepEnvironmentTick(r2)
    }
    expect(r1.objects.records.get('sweeper_a')!.obstaclePose).toEqual(r2.objects.records.get('sweeper_a')!.obstaclePose)
    expect(r1.objects.records.get('sweeper_b')!.obstaclePose).toEqual(r2.objects.records.get('sweeper_b')!.obstaclePose)
  })
})
