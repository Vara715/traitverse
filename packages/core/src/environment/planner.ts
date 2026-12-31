import { ENVIRONMENT_LIMITS } from '@traitverse/schema/environment/index'
import type {
  BarrierStrategy,
  EnvironmentAction,
  EnvironmentObjective,
  EnvironmentObject,
  ItemDefinition,
  ItemQuantity,
  PlanningBudget,
  ToolKind,
} from '@traitverse/schema/environment/index'
import type { WorldObject } from '@traitverse/schema/content'
import { believedTruth } from '../decision/precondition'
import { isPeriodicWindowOpen } from '../objects/registry'
import { uniformCostSearch } from '../planning/search'
import type { SearchAction } from '../planning/search'
import { clamp } from '../physics/movement'
import type { Stats } from '../world/rules'
import { categorizeEnvironmentAction } from './selection'
import type {
  EnvironmentPerceptionFact,
  EnvironmentPerceptionFrame,
  EnvironmentPlannedStep,
  EnvironmentPlanResult,
} from './types'

interface PlannerState {
  readonly tick: number
  readonly atObjectId: string | null
  readonly arrived: boolean
  readonly stats: Stats
  readonly inventory: Readonly<Record<string, number>>
  readonly toolDurability: Readonly<Record<string, number>>
  readonly objectActive: Readonly<Record<string, boolean>>
  readonly passageOpen: Readonly<Record<string, boolean>>
  readonly puzzleSteps: Readonly<Record<string, readonly string[]>>
  readonly constructionStages: Readonly<Record<string, number>>
  readonly clues: readonly string[]
  readonly opportunitiesClaimed: readonly string[]
  readonly exchangeStock: Readonly<Record<string, number>>
  readonly strategies: readonly BarrierStrategy[]
  readonly totalRisk: number
  readonly totalWaitTicks: number
}

export interface PlanEnvironmentOptions {
  readonly actions: readonly EnvironmentAction[]
  readonly objects: readonly EnvironmentObject[]
  readonly items: ReadonlyMap<string, ItemDefinition>
  readonly goals: readonly EnvironmentObjective[]
  readonly budget?: Partial<PlanningBudget>
  readonly initialTick?: number
  readonly preferredStrategy?: BarrierStrategy | null
  readonly disallowedStrategies?: readonly BarrierStrategy[]
  /** Skip chained travel and speculative waits when executing against a live clock. */
  readonly pruneTransit?: boolean
  readonly utilities?: ReadonlyMap<string, number>
  readonly fallbackActionId?: string | null
}

function addItems(
  inv: Readonly<Record<string, number>>,
  adds: readonly ItemQuantity[],
): Record<string, number> {
  const next = { ...inv }
  for (const a of adds) next[a.itemId] = (next[a.itemId] ?? 0) + a.quantity
  return next
}

function subItems(
  inv: Readonly<Record<string, number>>,
  subs: readonly ItemQuantity[],
): Record<string, number> | null {
  const next = { ...inv }
  for (const s of subs) {
    const have = next[s.itemId] ?? 0
    if (have < s.quantity) return null
    const left = have - s.quantity
    if (left === 0) delete next[s.itemId]
    else next[s.itemId] = left
  }
  return next
}

function goalSatisfied(
  state: PlannerState,
  goal: EnvironmentObjective,
  objectMeta: ReadonlyMap<string, EnvironmentObject>,
): boolean {
  for (const req of goal.requiredItems) {
    if ((state.inventory[req.itemId] ?? 0) < req.quantity) return false
  }
  for (const cid of goal.requiredClues) {
    if (!state.clues.includes(cid)) return false
  }
  const knownV1 = new Map<string, WorldObject>()
  for (const [id, active] of Object.entries(state.objectActive)) {
    const meta = objectMeta.get(id)
    if (!meta) continue
    knownV1.set(id, {
      id,
      kind: meta.v1Kind,
      position: meta.position,
      width: meta.width,
      height: meta.height,
      active,
      actionIds: [...meta.actionIds],
    })
  }
  const truth = believedTruth(
    goal.completeWhen,
    state.stats,
    knownV1,
    obj => state.atObjectId === obj.id,
  )
  return truth === true
}

/**
 * Bounded uniform-cost planning adapter for all extended environment mechanics.
 * Operates strictly on perceived facts (plus static templates of perceived objects)
 * and enforces hard caps on depth, expanded nodes, operator count, and time horizon.
 */
export function planEnvironmentDecision(
  frame: EnvironmentPerceptionFrame,
  options: PlanEnvironmentOptions,
): EnvironmentPlanResult {
  const budget: PlanningBudget = {
    maxDepth: Math.min(ENVIRONMENT_LIMITS.planningDepth, Math.max(1, options.budget?.maxDepth ?? 12)),
    maxNodes: Math.min(ENVIRONMENT_LIMITS.planningNodes, Math.max(1, options.budget?.maxNodes ?? 256)),
    maxOperators: Math.min(ENVIRONMENT_LIMITS.planningOperators, Math.max(1, options.budget?.maxOperators ?? 96)),
    maxHorizonTicks: Math.min(ENVIRONMENT_LIMITS.planningHorizonTicks, Math.max(1, options.budget?.maxHorizonTicks ?? 1200)),
  }
  const startTick = options.initialTick ?? frame.tick
  const maxTick = startTick + budget.maxHorizonTicks
  const fallback = options.fallbackActionId ?? null

  const factMap = new Map<string, EnvironmentPerceptionFact>(frame.facts.map(f => [f.objectId, f]))
  const objectMeta = new Map<string, EnvironmentObject>()
  for (const obj of options.objects) {
    if (factMap.has(obj.id)) {
      objectMeta.set(obj.id, obj)
      // Register declared dynamic result blueprints of perceived construction sites
      // so construction goals referencing the yet-to-be-built object are plannable.
      if (obj.mechanic?.kind === 'constructionSite' && obj.mechanic.resultObject) {
        const bp = obj.mechanic.resultObject
        if (!objectMeta.has(bp.id)) {
          objectMeta.set(bp.id, {
            id: bp.id,
            name: bp.id,
            kind: bp.kind,
            v1Kind: bp.kind === 'bridge' ? 'checkpoint' : bp.kind === 'shelter' ? 'rest' : 'puzzle',
            position: bp.position,
            width: bp.width,
            height: bp.height,
            active: false,
            solid: bp.solid,
            occludes: bp.solid,
            dynamic: true,
            permanent: false,
            actionIds: [...bp.actionIds],
            tags: [...bp.tags],
            mechanic: null,
            expiresAtTick: null,
          })
        }
      }
    }
  }

  const initInventory: Record<string, number> = {}
  for (const item of frame.ownItems) initInventory[item.itemId] = item.quantity
  const initToolDur: Record<string, number> = {}
  for (const [kind, dur] of Object.entries(frame.ownToolDurability)) {
    if (dur !== undefined) initToolDur[kind] = dur
  }
  const initActive: Record<string, boolean> = {}
  const initPassages: Record<string, boolean> = {}
  const initPuzzleSteps: Record<string, readonly string[]> = {}
  const initConstruction: Record<string, number> = {}
  const initStock: Record<string, number> = {}
  const periodicPeriods = new Set<number>()

  for (const fact of frame.facts) {
    initActive[fact.objectId] = fact.active
    const meta = objectMeta.get(fact.objectId)
    if (meta?.mechanic?.kind === 'temporaryPassage') {
      initPassages[fact.objectId] = !fact.solid
      if (meta.mechanic.window) periodicPeriods.add(meta.mechanic.window.periodTicks)
    }
    if (fact.puzzle) initPuzzleSteps[fact.objectId] = [...fact.puzzle.completedSteps]
    if (fact.construction) initConstruction[fact.objectId] = fact.construction.completedStages.length
    if (meta?.mechanic?.kind === 'exchange') {
      for (const offer of meta.mechanic.offers) {
        if (offer.window) periodicPeriods.add(offer.window.periodTicks)
        if (offer.maxStock !== null) {
          initStock[offer.id] = fact.exchange?.availableOfferIds.includes(offer.id) ? offer.maxStock : 0
        }
      }
    }
    if (meta?.mechanic?.kind === 'timedOpportunity' && meta.mechanic.window) {
      periodicPeriods.add(meta.mechanic.window.periodTicks)
    }
  }
  for (const action of options.actions) {
    if (action.expiry.window) periodicPeriods.add(action.expiry.window.periodTicks)
  }

  const contactFact = frame.facts.find(f => f.inContact)
  const initial: PlannerState = {
    tick: startTick,
    arrived: false,
    atObjectId: contactFact?.objectId ?? null,
    stats: { ...frame.stats },
    inventory: initInventory,
    toolDurability: initToolDur,
    objectActive: initActive,
    passageOpen: initPassages,
    puzzleSteps: initPuzzleSteps,
    constructionStages: initConstruction,
    clues: [...frame.ownClues].sort(),
    opportunitiesClaimed: frame.facts.filter(f => f.opportunity &&
      (f.opportunity.state === 'expired' || f.opportunity.state === 'exhausted')).map(f => f.objectId),
    exchangeStock: initStock,
    strategies: [],
    totalRisk: 0,
    totalWaitTicks: 0,
  }

  const rankedGoals = options.goals
    .filter(g => !goalSatisfied(initial, g, objectMeta))
    .sort((a, b) => b.utility - a.utility || (a.id < b.id ? -1 : 1))
  const goal = rankedGoals[0]
  if (!goal) {
    return {
      goalId: null,
      status: 'noGoal',
      steps: [],
      strategyTags: [],
      selectedActionId: fallback,
      totalCost: 0,
      totalRisk: 0,
      totalWaitTicks: 0,
      nodes: 0,
      operatorsConsidered: 0,
    }
  }

  const disallowed = new Set(options.disallowedStrategies ?? [])
  const operators: SearchAction<PlannerState>[] = []
  const metadata = new Map<string, { step: EnvironmentPlannedStep; risk: number }>()
  const pushOperator = (
    opId: string,
    cost: number,
    meta: EnvironmentPlannedStep,
    risk: number,
    apply: (s: PlannerState) => PlannerState | null,
  ): void => {
    if (operators.length >= budget.maxOperators) return
    metadata.set(opId, { step: meta, risk })
    operators.push({ id: opId, cost: Math.max(0, cost), apply })
  }

  const destinations = new Set(options.actions.filter(a => a.prerequisites.requiresContact).map(a => a.targetObjectId))
  const sortedActions = [...options.actions].sort((a, b) => (a.id < b.id ? -1 : 1))
  for (const action of sortedActions) {
    if (operators.length >= budget.maxOperators) break
    if (action.strategy && disallowed.has(action.strategy)) continue
    const category = categorizeEnvironmentAction(action.kind)
    const targetId = action.targetObjectId
    const targetObj = targetId !== null ? objectMeta.get(targetId) ?? null : null
    const risk = (1 - action.uncertainty.successProbability) * (0.5 + 0.5 * action.uncertainty.consequenceSeverity)
    const utility = clamp(options.utilities?.get(action.id) ?? 0, 0, 1)
    const strategyBias = (options.preferredStrategy && action.strategy === options.preferredStrategy
      ? 0.25 : 1 + risk * 4) * (1 - 0.5 * utility)

    // Wait operator for windows/moving obstacles/partners.
    if (action.kind === 'wait') {
      const waitTicks = Math.max(1, action.cost.durationTicks)
      pushOperator(
        `wait:${action.id}`,
        waitTicks * 0.5 + 1,
        { actionId: action.id, targetObjectId: null, category: 'waiting', strategy: null, waitTicks },
        0,
        (s) => {
          if (options.pruneTransit && !sortedActions.some(a => a.targetObjectId === s.atObjectId &&
              (a.expiry.startsAtTick > s.tick || (a.expiry.window && !isPeriodicWindowOpen(a.expiry.window, s.tick))))) return null
          const nextTick = s.tick + waitTicks
          if (nextTick > maxTick) return null
          return { ...s, tick: nextTick, totalWaitTicks: s.totalWaitTicks + waitTicks }
        },
      )
      continue
    }

    // Navigation / reroute to actionable perceived objects (skip inert walls/pillars).
    if (action.kind === 'navigate' || action.kind === 'reroute') {
      if (targetId && !targetObj) continue
      const targets = targetObj
        ? [targetObj]
        : [...objectMeta.values()]
            .filter(o => o.kind !== 'wall' && (destinations.has(o.id) || o.kind === 'goal' ||
              (goal.completeWhen.op === 'atObject' && goal.completeWhen.objectId === o.id)))
            .sort((a, b) => (a.id < b.id ? -1 : 1))
      for (const dest of targets) {
        if (operators.length >= budget.maxOperators) break
        const isBypass = action.kind === 'reroute' || dest.tags.includes('bypass')
        pushOperator(
          `move:${action.id}:${dest.id}`,
          (Math.max(1, action.cost.durationTicks) + action.cost.energy * 10) * strategyBias,
          { actionId: action.id, targetObjectId: dest.id, category, strategy: action.strategy ?? (isBypass ? 'reroute' : null), waitTicks: 0 },
          risk,
          (s) => {
            if (s.arrived && options.pruneTransit) return null
            if (s.atObjectId === dest.id || (dest.mechanic?.kind === 'pickup' && !s.objectActive[dest.id])) return null
            if (dest.solid && s.objectActive[dest.id] && dest.mechanic?.kind !== 'barrier') {
              const periodicOpen =
                dest.mechanic?.kind === 'temporaryPassage' &&
                dest.mechanic.window !== null &&
                isPeriodicWindowOpen(dest.mechanic.window, s.tick)
              if (!s.passageOpen[dest.id] && !periodicOpen) return null
            }
            if (s.stats.energy < action.cost.energy) return null
            const nextTick = s.tick + Math.max(1, action.cost.durationTicks)
            if (nextTick > maxTick) return null
            return {
              ...s,
              tick: nextTick,
              atObjectId: dest.id,
              arrived: true,
              stats: { ...s.stats, energy: clamp(s.stats.energy - action.cost.energy, 0, 1) },
              strategies: action.strategy && !s.strategies.includes(action.strategy) ? [...s.strategies, action.strategy] : s.strategies,
            }
          },
        )
      }
      continue
    }

    if (targetId !== null && !targetObj) continue
    if (action.kind === 'crossPassage' && goal.completeWhen.op !== 'atObject' && !action.expectedEffects.length) continue

    pushOperator(
      `act:${action.id}:${targetId ?? 'self'}`,
      (Math.max(1, action.cost.durationTicks) + action.cost.energy * 10) * strategyBias,
      { actionId: action.id, targetObjectId: targetId, category, strategy: action.strategy, waitTicks: 0 },
      risk,
      (s) => {
        if (s.tick < action.expiry.startsAtTick) return null
        if (action.expiry.expiresAtTick !== null && s.tick >= action.expiry.expiresAtTick) return null
        if (action.expiry.window && !isPeriodicWindowOpen(action.expiry.window, s.tick)) return null
        if (action.prerequisites.requiresContact && targetId !== null && s.atObjectId !== targetId) return null
        if (s.stats.energy < action.cost.energy || s.stats.focus < action.cost.focus || s.stats.morale < action.cost.morale) return null
        if (s.stats.confidence < action.prerequisites.minConfidence ||
            action.prerequisites.requiredPuzzleSteps.some(req => !s.puzzleSteps[req.puzzleObjectId]?.includes(req.stepId))) return null
        if (action.prerequisites.predicate.op !== 'always' && !goalSatisfied(s, {
          id: action.id, name: action.name, completeWhen: action.prerequisites.predicate,
          requiredItems: [], requiredClues: [], utility: 0,
        }, objectMeta)) return null
        if (action.prerequisites.requiredClues.some(c => !s.clues.includes(c))) return null
        for (const sup of action.prerequisites.requiredSupports) {
          if (s.objectActive[sup] !== true) return null
        }
        // Coop switch requires a nearby perceived peer (planner never invents phantom partners).
        if (action.kind === 'coopSwitch' && frame.nearbyPeers.length === 0) return null
        if (targetObj?.mechanic?.kind === 'coopSwitch' && action.kind === 'coopSwitch') {
          const seenCoop = factMap.get(targetObj.id)?.coop
          if (!seenCoop?.satisfied || seenCoop.active || !seenCoop.holders.includes(frame.observerId)) return null
        }

        // Check items.
        for (const req of action.prerequisites.requiredItems) {
          if ((s.inventory[req.itemId] ?? 0) < req.quantity) return null
        }
        let nextInv = subItems(s.inventory, action.cost.consumeItems)
        if (!nextInv) return null

        // Check & wear tools.
        const nextToolDur = { ...s.toolDurability }
        for (const req of [...action.prerequisites.requiredTools, ...action.cost.tools]) {
          const dur = nextToolDur[req.toolKind] ?? 0
          if (dur < req.minDurability) return null
        }
        for (const req of action.cost.tools) {
          if (req.durabilityCost > 0 || req.consumeOnUse) {
            const left = req.consumeOnUse ? 0 : (nextToolDur[req.toolKind] ?? 0) - req.durabilityCost
            nextToolDur[req.toolKind] = Math.max(0, left)
          }
        }

        // Mechanic-specific modeling.
        let nextStats: Stats = {
          energy: clamp(s.stats.energy - action.cost.energy, 0, 1),
          focus: clamp(s.stats.focus - action.cost.focus, 0, 1),
          morale: clamp(s.stats.morale - action.cost.morale, 0, 1),
          confidence: s.stats.confidence,
        }
        const nextActive = { ...s.objectActive }
        const nextPassages = { ...s.passageOpen }
        const nextPuzzles = { ...s.puzzleSteps }
        const nextConstr = { ...s.constructionStages }
        const nextStock = { ...s.exchangeStock }
        let nextClues = s.clues
        let nextOpps = s.opportunitiesClaimed

        if (targetObj?.mechanic?.kind === 'pickup' && action.kind === 'pickup') {
          if (!nextActive[targetObj.id]) return null
          const p = targetObj.mechanic
          nextInv = addItems(nextInv, [{ itemId: p.itemId, quantity: p.quantity }])
          const def = options.items.get(p.itemId)
          if (def?.toolKind) {
            nextToolDur[def.toolKind] = Math.max(nextToolDur[def.toolKind] ?? 0, p.durability ?? def.defaultDurability)
          }
          nextActive[targetObj.id] = false
        } else if (targetObj?.mechanic?.kind === 'exchange' && action.kind === 'exchange') {
          const offer = targetObj.mechanic.offers.find(o => o.actionId === action.id)
          if (!offer) return null
          if (offer.window && !isPeriodicWindowOpen(offer.window, s.tick)) return null
          if (offer.expiresAtTick !== null && s.tick >= offer.expiresAtTick) return null
          if (offer.maxStock !== null && (nextStock[offer.id] ?? 0) <= 0) return null
          if (offer.maxStock !== null) nextStock[offer.id] = (nextStock[offer.id] ?? 1) - 1
          if (nextStats.energy < offer.giveEnergy) return null
          nextStats = { ...nextStats, energy: clamp(nextStats.energy - offer.giveEnergy + offer.receiveEnergy, 0, 1) }
          nextInv = addItems(nextInv, offer.receiveItems)
          for (const ri of offer.receiveItems) {
            const def = options.items.get(ri.itemId)
            if (def?.toolKind) nextToolDur[def.toolKind] = Math.max(nextToolDur[def.toolKind] ?? 0, def.defaultDurability)
          }
        } else if (targetObj?.mechanic?.kind === 'puzzle' && action.kind === 'puzzleStep') {
          const step = targetObj.mechanic.steps.find(st => st.actionId === action.id)
          if (!step) return null
          const done = nextPuzzles[targetObj.id] ?? []
          if (done.includes(step.id)) return null
          if (step.requiredStepIds.some(req => !done.includes(req))) return null
          if (step.requiredClueIds.some(c => !nextClues.includes(c))) return null
          const updated = [...done, step.id]
          nextPuzzles[targetObj.id] = updated
          if (targetObj.mechanic.steps.every(st => updated.includes(st.id))) {
            nextActive[targetObj.id] = false
            for (const eff of targetObj.mechanic.completionEffects) {
              if (eff.op === 'setObjectActive') nextActive[eff.objectId] = eff.value
              if (eff.op === 'giveItem') nextInv = addItems(nextInv, [{ itemId: eff.itemId, quantity: eff.quantity }])
            }
          }
        } else if (targetObj?.mechanic?.kind === 'constructionSite' && action.kind === 'buildStage') {
          const idx = nextConstr[targetObj.id] ?? 0
          const stage = targetObj.mechanic.stages[idx]
          if (!stage || stage.actionId !== action.id) return null
          if ([...targetObj.mechanic.requiredSupportIds, ...stage.requiredSupportIds].some(sid => nextActive[sid] !== true)) {
            return null
          }
          const nextIdx = idx + 1
          nextConstr[targetObj.id] = nextIdx
          if (nextIdx >= targetObj.mechanic.stages.length) {
            nextActive[targetObj.id] = false
            if (targetObj.mechanic.resultObject) {
              nextActive[targetObj.mechanic.resultObject.id] = true
            }
          }
        } else if (targetObj?.mechanic?.kind === 'timedOpportunity' && action.kind === 'claimOpportunity') {
          const opp = targetObj.mechanic
          if (s.tick < opp.startsAtTick || s.tick >= opp.endsAtTick) return null
          if (opp.window && !isPeriodicWindowOpen(opp.window, s.tick)) return null
          if (nextOpps.includes(targetObj.id)) return null
          nextOpps = [...nextOpps, targetObj.id]
          nextInv = addItems(nextInv, opp.rewards)
          nextActive[targetObj.id] = false
        } else {
          // Apply declared expected effects (without double-consuming cost items).
          const costIds = new Set(action.cost.consumeItems.map(c => c.itemId))
          for (const eff of action.expectedEffects) {
            if (eff.op === 'changeStat') nextStats = { ...nextStats, [eff.stat]: clamp(nextStats[eff.stat] + eff.delta, 0, 1) }
            else if (eff.op === 'setObjectActive') nextActive[eff.objectId] = eff.value
            else if (eff.op === 'openPassage') {
              nextPassages[eff.objectId] = true
              nextActive[eff.objectId] = false
            } else if (eff.op === 'closePassage') {
              nextPassages[eff.objectId] = false
              nextActive[eff.objectId] = true
            }
            else if (eff.op === 'giveItem') {
              nextInv = addItems(nextInv, [{ itemId: eff.itemId, quantity: eff.quantity }])
              const def = options.items.get(eff.itemId)
              if (def?.toolKind) nextToolDur[def.toolKind] = Math.max(nextToolDur[def.toolKind] ?? 0, def.defaultDurability)
            } else if (eff.op === 'consumeItem' && !costIds.has(eff.itemId)) {
              const after = subItems(nextInv, [{ itemId: eff.itemId, quantity: eff.quantity }])
              if (!after) return null
              nextInv = after
            } else if (eff.op === 'repairTool') {
              nextToolDur[eff.toolKind] = (nextToolDur[eff.toolKind] ?? 0) + eff.amount
            } else if (eff.op === 'revealClue' && !nextClues.includes(eff.clueId)) {
              nextClues = [...nextClues, eff.clueId].sort()
            } else if (eff.op === 'advancePuzzleStep') {
              const cur = nextPuzzles[eff.puzzleObjectId] ?? []
              if (!cur.includes(eff.stepId)) nextPuzzles[eff.puzzleObjectId] = [...cur, eff.stepId]
            } else if (eff.op === 'resetPuzzle') {
              nextPuzzles[eff.puzzleObjectId] = []
            } else if (eff.op === 'claimOpportunity' && !nextOpps.includes(eff.objectId)) {
              nextOpps = [...nextOpps, eff.objectId]
            }
          }
        }

        const nextTick = s.tick + Math.max(1, action.cost.durationTicks)
        if (nextTick > maxTick) return null
        return {
          tick: nextTick,
          atObjectId: s.atObjectId,
          arrived: false,
          stats: nextStats,
          inventory: nextInv,
          toolDurability: nextToolDur,
          objectActive: nextActive,
          passageOpen: nextPassages,
          puzzleSteps: nextPuzzles,
          constructionStages: nextConstr,
          clues: nextClues,
          opportunitiesClaimed: nextOpps,
          exchangeStock: nextStock,
          strategies: action.strategy && !s.strategies.includes(action.strategy) ? [...s.strategies, action.strategy] : s.strategies,
          totalRisk: s.totalRisk + risk,
          totalWaitTicks: s.totalWaitTicks,
        }
      },
    )
  }

  const periods = [...periodicPeriods].sort((a, b) => a - b)
  const keyOf = (s: PlannerState): string => JSON.stringify([
    s.atObjectId,
    options.pruneTransit && s.arrived,
    Math.round(s.stats.energy * 20),
    Object.entries(s.inventory).sort(([a], [b]) => (a < b ? -1 : 1)),
    Object.entries(s.toolDurability).sort(([a], [b]) => (a < b ? -1 : 1)),
    Object.entries(s.objectActive).sort(([a], [b]) => (a < b ? -1 : 1)),
    Object.entries(s.passageOpen).sort(([a], [b]) => (a < b ? -1 : 1)),
    Object.entries(s.puzzleSteps).sort(([a], [b]) => (a < b ? -1 : 1)),
    Object.entries(s.constructionStages).sort(([a], [b]) => (a < b ? -1 : 1)),
    s.clues,
    s.opportunitiesClaimed,
    periods.map(p => s.tick % p),
    periods.length === 0 ? Math.floor((s.tick - startTick) / 6) : 0,
  ])

  const result = uniformCostSearch<PlannerState>(
    initial,
    s => goalSatisfied(s, goal, objectMeta),
    keyOf,
    operators,
    { maxDepth: budget.maxDepth, maxNodes: budget.maxNodes },
  )

  if (result.status !== 'found') {
    return {
      goalId: goal.id,
      status: result.status,
      steps: [],
      strategyTags: [],
      selectedActionId: fallback,
      totalCost: 0,
      totalRisk: 0,
      totalWaitTicks: 0,
      nodes: result.nodes,
      operatorsConsidered: operators.length,
    }
  }

  const steps: EnvironmentPlannedStep[] = []
  const strategyTags = new Set<BarrierStrategy>()
  let totalRisk = 0
  let totalWaitTicks = 0
  for (const opId of result.steps) {
    const meta = metadata.get(opId)
    if (!meta) continue
    steps.push(meta.step)
    if (meta.step.strategy) strategyTags.add(meta.step.strategy)
    totalRisk += meta.risk
    totalWaitTicks += meta.step.waitTicks
  }
  return {
    goalId: goal.id,
    status: 'found',
    steps,
    strategyTags: [...strategyTags],
    selectedActionId: steps[0]?.actionId ?? fallback,
    totalCost: result.cost,
    totalRisk,
    totalWaitTicks,
    nodes: result.nodes,
    operatorsConsidered: operators.length,
  }
}

export type { ToolKind }
