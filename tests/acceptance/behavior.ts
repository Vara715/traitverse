import assert from 'node:assert/strict'
import { uniformCostSearch } from '../../packages/core/src/planning/search'
import { RandomStream } from '../../packages/core/src/random/stream'
import { defaultSensorConfig, perceiveWorld } from '../../packages/core/src/perception/sensor'
import {
  createBeliefState, decayBeliefs, getKnownObstacles, integratePerception, integrateReport,
  restoreBeliefState, serializeBeliefState,
} from '../../packages/core/src/memory/beliefs/store'
import {
  acceptAllianceProposal, createSocialRuntime, departAlliance, proposeAlliance,
  registerSocialAgent, restoreSocialRuntime, serializeSocialRuntime,
} from '../../packages/core/src/social/runtime'
import { getReplanSignals } from '../../packages/core/src/social/coordination'
import type { MessageWorldView } from '../../packages/core/src/social/types'

export function plannerBudgets() {
  assert.deepEqual(
    uniformCostSearch('start', s => s === 'start', s => s, [{ id: 'step', cost: 1, apply: s => s + 'x' }],
      { maxDepth: 0, maxNodes: 1 }),
    { status: 'found', steps: [], cost: 0, nodes: 1 },
  )
  assert.deepEqual(
    uniformCostSearch('start', () => false, s => s, [{ id: 'step', cost: 1, apply: s => s + 'x' }],
      { maxDepth: 0, maxNodes: 1 }),
    { status: 'depthLimit', nodes: 1 },
  )
  assert.deepEqual(
    uniformCostSearch('start', () => false, s => s, [{ id: 'step', cost: 1, apply: s => s + 'x' }],
      { maxDepth: 2, maxNodes: 1 }),
    { status: 'nodeLimit', nodes: 1 },
  )
  for (const limits of [{ maxDepth: -1, maxNodes: 1 }, { maxDepth: 1, maxNodes: 0 }]) {
    assert.throws(() => uniformCostSearch('', () => false, s => s, [], limits), RangeError)
  }
  for (const actions of [
    [{ id: 'a', cost: -1, apply: (s: string) => s }],
    [{ id: 'a', cost: Number.NaN, apply: (s: string) => s }],
    [{ id: 'dup', cost: 1, apply: (s: string) => s }, { id: 'dup', cost: 1, apply: (s: string) => s }],
  ]) {
    assert.throws(() => uniformCostSearch('', () => false, s => s, actions, { maxDepth: 1, maxNodes: 4 }), RangeError)
  }
  const rng = new RandomStream(20261220)
  for (let i = 0; i < 128; i++) {
    const maxDepth = Math.floor(rng.next() * 9)
    const maxNodes = 1 + Math.floor(rng.next() * 256)
    let calls = 0
    const actions = [0, 1, 2].map(n => ({
      id: String(n), cost: Math.floor(rng.next() * 3),
      apply: (s: string) => { calls++; return s + n },
    }))
    const search = () => uniformCostSearch('', () => false, s => s, actions, { maxDepth, maxNodes })
    const result = search()
    const treeSize = (3 ** (maxDepth + 1) - 1) / 2
    assert.deepEqual(result, { status: treeSize > maxNodes ? 'nodeLimit' : 'depthLimit',
      nodes: Math.min(treeSize, maxNodes) })
    assert.ok(calls <= actions.length * maxNodes)
    actions.reverse()
    calls = 0
    assert.deepEqual(search(), result)
    assert.ok(calls <= actions.length * maxNodes)
  }
}

export function limitedSight() {
  const actor = { id: 'agent:ada' as const, position: { x: 2, y: 8 }, radius: 0.5, heading: 0 }
  const sol = { ...actor, id: 'agent:sol' as const, position: { x: 12, y: 8 } }
  const wall = { id: 'barrier', kind: 'wall' as const, active: true, position: { x: 7, y: 4 },
    width: 1, height: 8, actionIds: [] }
  const world = { width: 24, height: 16, agents: [actor, sol], objects: [wall] }
  const sensor = { ...defaultSensorConfig(), range: 16, fovRadians: Math.PI / 2 }
  const memory = createBeliefState(actor.id, 24, 16)
  const blocked = perceiveWorld(actor, world, 1, sensor)
  assert.deepEqual(blocked.objects.map(entry => entry.object.id), ['barrier'])
  assert.equal(blocked.agents.length, 0)
  integratePerception(memory, blocked, actor.radius)
  assert.equal(memory.agents.size, 0)
  const open = { ...world, objects: [] }
  assert.equal(perceiveWorld(actor, open, 2, { ...sensor, range: 5 }).agents.length, 0)
  assert.equal(perceiveWorld({ ...actor, heading: Math.PI }, open, 3, sensor).agents.length, 0)
  const visible = perceiveWorld(actor, open, 4, sensor)
  assert.equal(visible.agents.length, 1)
  integratePerception(memory, visible, actor.radius)
  assert.ok(memory.agents.has(sol.id))
}

export function staleReport() {
  const actor = { id: 'agent:ada' as const, position: { x: 2, y: 8 }, radius: 0.5, heading: 0 }
  const wall = { id: 'barrier', kind: 'wall' as const, active: true, position: { x: 7, y: 6 },
    width: 1, height: 4, actionIds: [] }
  const sensor = { ...defaultSensorConfig(0.5), range: 20, minSightConfidence: 1, maxSightConfidence: 1 }
  const original = createBeliefState(actor.id, 24, 16, { objectHalfLifeTicks: 10, forgetThreshold: 0.1 })
  integratePerception(original, perceiveWorld(actor, { width: 24, height: 16, agents: [actor],
    objects: [wall] }, 20, sensor), actor.radius)
  const restored = restoreBeliefState(JSON.parse(JSON.stringify(serializeBeliefState(original))))
  const position = { x: 18, y: 8 }
  const report = integrateReport(restored, { from: 'agent:sol', subject: 'object:barrier',
    tick: 19, position, confidence: 1, object: { ...wall, position } }, 21, sensor)
  assert.equal(report.contradictionCount, 1)
  assert.deepEqual(getKnownObstacles(restored)[0]?.position, wall.position)
  decayBeliefs(restored, 200)
  assert.equal(restored.objects.size, 0)
  assert.equal(original.objects.size, 1)
}

export function allianceTransition() {
  const ada = 'agent:ada', sol = 'agent:sol'
  const view: MessageWorldView = { activeAgents: new Set([ada, sol]),
    positions: new Map([[ada, { x: 1, y: 1 }], [sol, { x: 4, y: 1 }]]) }
  const runtime = createSocialRuntime({ messaging: { globalCooldownTicks: 0, pairCooldownTicks: 0 } })
  for (const id of view.activeAgents) registerSocialAgent(runtime, id)
  const offer = proposeAlliance(runtime, { proposerId: ada, recipientId: sol, scope: 'syncPosition',
    ttlTicks: 30, commitmentSpec: { targetPositions: { [ada]: { x: 2, y: 2 }, [sol]: { x: 3, y: 2 } },
      toleranceRadius: 0.5, windowStartTick: 2, expiresAtTick: 30, requiredHoldTicks: 2 } }, 0, view)
  assert.ok(offer.ok)
  const accepted = acceptAllianceProposal(runtime, offer.proposal.id, sol, 1, view)
  assert.ok(accepted.ok)
  const saved = JSON.stringify(serializeSocialRuntime(runtime))
  const resumed = restoreSocialRuntime(JSON.parse(saved))
  for (const state of [runtime, resumed]) {
    const result = departAlliance(state, accepted.alliance.id, sol, 2, view)
    assert.ok(result.ok)
    assert.equal(result.alliance.status, 'departed')
    assert.deepEqual(result.brokenCommitments.map(c => c.brokenBy), [sol])
    assert.ok(getReplanSignals(state.coordination, ada).some(s => s.cause === 'commitmentBroken'))
    assert.equal(state.sharedMemory.scopes.get(accepted.alliance.scopeId)?.memberIds.has(sol), false)
    assert.equal(acceptAllianceProposal(state, offer.proposal.id, sol, 3, view).ok, false)
  }
  assert.deepEqual(serializeSocialRuntime(resumed), serializeSocialRuntime(runtime))
}

// Compare the bounded solver to exhaustive walks on tiny graphs. Include
// cycles, ties and zero-cost edges without using the planner's label pruning.
export function plannerOracle() {
  let found = 0, missed = 0
  for (let seed = 0; seed < 64; seed++) {
    const random = new RandomStream(seed)
    const actions = Array.from({ length: 3 }, (_, index) => {
      const targets = Array.from({ length: 6 }, () => Math.floor(random.next() * 7))
      return { id: String(index), cost: Math.floor(random.next() * 4),
        apply: (node: number) => targets[node] === 6 ? null : targets[node]! }
    })
    let best = Infinity
    function visit(node: number, cost: number, depth: number) {
      if (node === 5) best = Math.min(best, cost)
      if (depth === 4) return
      for (const action of actions) {
        const next = action.apply(node)
        if (next !== null) visit(next, cost + action.cost, depth + 1)
      }
    }
    visit(0, 0, 0)
    const solve = (order: typeof actions) => uniformCostSearch<number>(0, n => n === 5, String, order,
      { maxDepth: 4, maxNodes: 121 })
    const result = solve(actions)
    assert.deepEqual(solve([...actions].reverse()), result, 'order changed seed ' + seed)
    assert.ok(result.nodes <= 121)
    if (best === Infinity) {
      missed++
      assert.ok(result.status === 'depthLimit' || result.status === 'unreachable')
    } else {
      found++
      assert.equal(result.status, 'found', 'seed ' + seed)
      assert.equal(result.cost, best)
      assert.ok(result.steps.length <= 4)
      let node = 0, cost = 0
      for (const id of result.steps) {
        const action = actions[Number(id)]!
        const next = action.apply(node)
        assert.ok(next !== null)
        node = next
        cost += action.cost
      }
      assert.equal(node, 5)
      assert.equal(cost, best)
    }
  }
  assert.ok(found > 0 && missed > 0)
}
