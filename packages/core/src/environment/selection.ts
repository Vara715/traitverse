import type {
  EnvironmentAction,
  EnvironmentActionKind,
  ItemDefinition,
  ToolKind,
} from '@traitverse/schema/environment/index'
import type { WorldObject } from '@traitverse/schema/content'
import { believedTruth } from '../decision/precondition'
import { SWITCH_MARGIN } from '../decision/utility'
import { isPeriodicWindowOpen } from '../objects/registry'
import { clamp } from '../physics/movement'
import type {
  CandidateCategory,
  CandidateRejectionReason,
  EnvironmentCandidate,
  EnvironmentCandidateFactors,
  EnvironmentPerceptionFact,
  EnvironmentPerceptionFrame,
  EnvironmentSelectionResult,
} from './types'

export function categorizeEnvironmentAction(kind: EnvironmentActionKind): CandidateCategory {
  switch (kind) {
    case 'inspect': return 'inspection'
    case 'useTool':
    case 'repairTool':
    case 'unlockBarrier': return 'tool'
    case 'reroute':
    case 'crossPassage': return 'reroute'
    case 'coopSwitch':
    case 'requestAssistance':
    case 'assistHold': return 'assistance'
    case 'wait': return 'waiting'
    case 'rest':
    case 'puzzleReset':
    case 'replan':
    case 'dismantleSite': return 'recovery'
    case 'buildStage': return 'construction'
    case 'exchange': return 'exchange'
    case 'puzzleStep': return 'puzzle'
    case 'pickup':
    case 'drop':
    case 'transfer': return 'inventory'
    case 'claimOpportunity': return 'opportunity'
    case 'navigate':
    case 'explore':
    case 'activateSwitch': return 'navigation'
  }
}

export interface SelectEnvironmentOptions {
  readonly actions: readonly EnvironmentAction[]
  readonly items: ReadonlyMap<string, ItemDefinition>
  readonly incumbentActionId?: string | null
  readonly cooldowns?: ReadonlyMap<string, number>
  readonly failures?: ReadonlyMap<string, number>
  readonly personality?: Readonly<Record<string, number>>
  readonly learnedValues?: ReadonlyMap<string, number>
  readonly switchMargin?: number
  readonly inspectedObjectIds?: ReadonlySet<string>
  readonly cooperation?: number
  readonly desiredBarrierIds?: readonly string[]
}

function factToMinimalV1(fact: EnvironmentPerceptionFact): WorldObject {
  const kind: WorldObject['kind'] =
    fact.kind === 'barrier' || fact.kind === 'temporaryPassage' ? 'gate'
      : fact.kind === 'movingObstacle' ? 'wall'
        : fact.kind === 'coopSwitch' ? 'switch'
          : fact.kind === 'itemPickup' || fact.kind === 'container' ? 'resource'
            : fact.kind === 'shelter' ? 'rest'
              : fact.kind === 'bridge' ? 'checkpoint'
                : fact.kind === 'constructionSite' || fact.kind === 'exchange' || fact.kind === 'clue' || fact.kind === 'timedOpportunity' ? 'puzzle'
                  : fact.kind
  return {
    id: fact.objectId,
    kind,
    position: { x: fact.position.x, y: fact.position.y },
    width: 1,
    height: 1,
    active: fact.active,
    actionIds: [...fact.availableActionIds],
  }
}

function personalityAffinity(category: CandidateCategory, p: Readonly<Record<string, number>>): number {
  const get = (k: string) => p[k] ?? 0.5
  switch (category) {
    case 'inspection': return get('talent') * 0.6 + get('obsession') * 0.4
    case 'tool': return get('hard_work') * 0.5 + get('discipline') * 0.5
    case 'reroute': return get('talent') * 0.5 + get('ego') * 0.5
    case 'assistance': return get('motivation') * 0.8 + get('discipline') * 0.2
    case 'waiting': return get('discipline') * 0.7 + get('hard_work') * 0.3
    case 'recovery': return get('hard_work') * 0.6 + get('motivation') * 0.4
    case 'construction': return get('hard_work') * 0.7 + get('discipline') * 0.3
    case 'exchange': return get('talent') * 0.6 + get('discipline') * 0.4
    case 'puzzle': return get('talent') * 0.6 + get('obsession') * 0.4
    case 'opportunity': return get('ego') * 0.6 + get('talent') * 0.4
    case 'inventory': return get('hard_work') * 0.5 + get('discipline') * 0.5
    case 'navigation': return get('discipline') * 0.5 + get('motivation') * 0.5
  }
}

/**
 * Evaluate candidate actions strictly from the observer's perception frame,
 * own inventory, and clues. Uses three-valued belief checks (`believedTruth`)
 * so unperceived objects cannot be silently assumed open/closed.
 */
export function evaluateEnvironmentCandidates(
  frame: EnvironmentPerceptionFrame,
  options: SelectEnvironmentOptions,
): EnvironmentSelectionResult {
  const factsById = new Map(frame.facts.map(f => [f.objectId, f]))
  const knownV1 = new Map(frame.facts.map(f => [f.objectId, factToMinimalV1(f)]))
  const ownQty = new Map(frame.ownItems.map(i => [i.itemId, i.quantity]))
  const cooldowns = options.cooldowns ?? new Map<string, number>()
  const failures = options.failures ?? new Map<string, number>()
  const personality = options.personality ?? {}
  const learnedValues = options.learnedValues ?? new Map<string, number>()
  const inspected = options.inspectedObjectIds ?? new Set<string>()
  const switchMargin = options.switchMargin ?? SWITCH_MARGIN

  const hasTool = (kind: ToolKind, minDur: number) =>
    (frame.ownToolDurability[kind] ?? 0) >= minDur

  const candidates: EnvironmentCandidate[] = []
  const orderedActions = [...options.actions].sort((a, b) => (a.id < b.id ? -1 : 1))

  const hasWaitingOpportunity = frame.facts.some(f =>
    (f.window && !f.window.isOpen && f.window.nextOpenTick !== null) ||
    (f.opportunity && f.opportunity.state === 'upcoming') ||
    (f.obstacle && f.obstacle.estimatedClearTicks !== null && f.obstacle.estimatedClearTicks > 0) ||
    (f.coop && !f.coop.satisfied && f.coop.requiredAgents >= 2))

  const hasBlockedBarrier = frame.facts.some(f => f.kind === 'barrier' && f.solid)
  const needsRecovery = frame.stats.energy < 0.45 || frame.stats.focus < 0.35 || frame.stats.morale < 0.35

  for (const action of orderedActions) {
    const category = categorizeEnvironmentAction(action.kind)
    const targetId = action.targetObjectId
    const fact = targetId !== null ? factsById.get(targetId) ?? null : null
    const reject = (reason: CandidateRejectionReason, detail: string): void => {
      candidates.push({ feasible: false, actionId: action.id, kind: action.kind, category, targetObjectId: targetId, reason, detail })
    }

    if (frame.tick < action.expiry.startsAtTick) {
      reject('windowClosed', 'Action window has not started')
      continue
    }
    if (action.expiry.expiresAtTick !== null && frame.tick >= action.expiry.expiresAtTick) {
      reject('expired', 'Action has expired')
      continue
    }
    if (action.expiry.window && !isPeriodicWindowOpen(action.expiry.window, frame.tick)) {
      reject('windowClosed', 'Periodic action window is closed')
      continue
    }
    if ((cooldowns.get(action.id) ?? 0) > frame.tick) {
      reject('cooldown', 'Action is on cooldown')
      continue
    }
    if (
      frame.stats.energy < action.cost.energy ||
      frame.stats.focus < action.cost.focus ||
      frame.stats.morale < action.cost.morale
    ) {
      reject('cost', 'Insufficient stats for action cost')
      continue
    }
    if (targetId !== null && !fact && action.kind !== 'reroute' && action.kind !== 'wait') {
      reject('noTarget', `Target '${targetId}' is not currently perceived`)
      continue
    }
    if (action.prerequisites.requiresContact && fact && !fact.inContact) {
      reject('noTarget', `Target '${targetId}' is not in contact`)
      continue
    }
    if (frame.stats.confidence < action.prerequisites.minConfidence ||
        action.prerequisites.requiredPuzzleSteps.some(req =>
          !factsById.get(req.puzzleObjectId)?.puzzle?.completedSteps.includes(req.stepId))) {
      reject('precondition', 'Missing confidence or puzzle evidence')
      continue
    }
    // Check item requirements.
    const missingItem = [...action.prerequisites.requiredItems, ...action.cost.consumeItems].find(
      req => (ownQty.get(req.itemId) ?? 0) < req.quantity,
    )
    if (missingItem) {
      reject('missingItem', `Missing ${missingItem.quantity}x ${missingItem.itemId}`)
      continue
    }
    // Check tool requirements.
    const missingTool = [...action.prerequisites.requiredTools, ...action.cost.tools].find(
      req => !hasTool(req.toolKind, req.minDurability),
    )
    if (missingTool) {
      reject('missingTool', `Missing usable tool '${missingTool.toolKind}'`)
      continue
    }
    // Check clues & supports (when visible).
    const missingClue = action.prerequisites.requiredClues.find(cid => !frame.ownClues.includes(cid))
    if (missingClue) {
      reject('precondition', `Missing clue '${missingClue}'`)
      continue
    }
    const missingSupport = action.prerequisites.requiredSupports.find(sid => {
      const sf = factsById.get(sid)
      return !sf || !sf.active
    })
    if (missingSupport) {
      reject('missingSupport', `Support '${missingSupport}' unavailable or unperceived`)
      continue
    }
    if (action.prerequisites.requirePartnerNearby && action.prerequisites.maxPartnerDistance !== null) {
      const partnerOk = frame.nearbyPeers.some(p => p.distance <= action.prerequisites.maxPartnerDistance!)
      if (!partnerOk) {
        reject('missingPartner', 'No perceived partner within range')
        continue
      }
    }
    if (action.kind === 'coopSwitch' && (!fact?.coop?.satisfied || fact.coop.active || !fact.coop.holders.includes(frame.observerId))) {
      reject('missingPartner', 'Cooperative plates not yet occupied by required distinct agents')
      continue
    }
    if (fact?.opportunity && action.kind === 'claimOpportunity' && fact.opportunity.state !== 'open') {
      reject(fact.opportunity.state === 'upcoming' ? 'windowClosed' : 'expired', `Opportunity is ${fact.opportunity.state}`)
      continue
    }
    if (fact?.construction && action.kind === 'buildStage') {
      if (fact.construction.completed) {
        reject('alreadyDone', 'Construction site is already completed')
        continue
      }
      if (!fact.construction.supportsOk) {
        reject('missingSupport', 'Construction supports are not active')
        continue
      }
    }
    if (fact?.puzzle && action.kind === 'puzzleStep' && fact.puzzle.solved) {
      reject('alreadyDone', 'Puzzle already solved')
      continue
    }
    if (fact?.pickup && action.kind === 'pickup' && fact.pickup.remainingQuantity <= 0) {
      reject('alreadyDone', 'Pickup depleted')
      continue
    }
    if (fact?.rest && action.kind === 'rest') {
      if (fact.rest.cooldownUntilTick > frame.tick) {
        reject('cooldown', 'Rest station on cooldown')
        continue
      }
      if (fact.rest.usesRemaining !== null && fact.rest.usesRemaining <= 0) {
        reject('alreadyDone', 'Rest station depleted')
        continue
      }
    }
    if (action.kind === 'reroute' && !hasBlockedBarrier && !fact?.barrier?.allowReroute) {
      reject('precondition', 'No blocked barrier warrants rerouting')
      continue
    }
    const beliefCheck = believedTruth(
      action.prerequisites.predicate,
      frame.stats,
      knownV1,
      o => factsById.get(o.id)?.inContact === true,
    )
    if (beliefCheck !== true) {
      reject('precondition', beliefCheck === undefined ? 'Precondition depends on unperceived object' : 'Precondition is false')
      continue
    }

    // Score feasible action transparently.
    let progress = 0.25
    let information = 0
    let social = 0
    let recovery = 0
    let expectedWaitTicks = 0

    switch (category) {
      case 'inspection': {
        const uninspected = targetId !== null && !inspected.has(targetId)
        const undiscoveredClue = fact?.clue && !fact.clue.discovered
        progress = undiscoveredClue ? 0.85 : uninspected ? 0.65 : 0.08
        information = undiscoveredClue ? 0.95 : uninspected ? 0.6 : 0
        break
      }
      case 'tool':
        progress = fact?.kind === 'barrier' ? 0.88 : 0.7
        break
      case 'construction':
        progress = 0.82
        break
      case 'exchange':
        progress = fact?.exchange && fact.exchange.availableOfferIds.length > 0 ? 0.76 : 0.1
        break
      case 'puzzle':
        progress = 0.84
        break
      case 'inventory':
        progress = action.kind === 'pickup' ? 0.78 : 0.35
        break
      case 'opportunity':
        progress = 0.92
        break
      case 'reroute':
        progress = hasBlockedBarrier ? 0.72 : 0.4
        break
      case 'assistance':
        progress = action.kind === 'coopSwitch' ? 0.95 : 0.62
        social = options.cooperation ?? 0.85
        break
      case 'waiting':
        progress = hasWaitingOpportunity ? 0.56 : 0.05
        expectedWaitTicks = action.cost.durationTicks
        break
      case 'recovery':
        progress = action.kind === 'rest' ? clamp(1 - frame.stats.energy, 0, 1) : needsRecovery ? 0.5 : 0.18
        recovery = action.kind === 'rest' ? clamp(1 - Math.min(frame.stats.energy, frame.stats.focus), 0, 1) : 0.3
        break
      case 'navigation':
        progress = fact?.kind === 'goal' ? 0.9 : 0.52
        break
    }

    const risk = clamp((1 - action.uncertainty.successProbability) * (0.5 + 0.5 * action.uncertainty.consequenceSeverity), 0, 1)
    const cost = clamp(0.75 * action.cost.energy + 0.25 * Math.min(1, action.cost.durationTicks / 30), 0, 1)
    const waitPenalty = clamp(expectedWaitTicks / 60, 0, 1)
    const failCount = failures.get(action.id) ?? 0
    const learned = clamp(learnedValues.get(action.id) ?? 0, -1, 1)
    const factors: EnvironmentCandidateFactors = {
      progress: 0.45 * progress,
      personality: 0.08 * personalityAffinity(category, personality),
      information: 0.16 * information,
      social: 0.14 * social,
      recovery: 0.28 * recovery,
      risk: -0.18 * risk,
      cost: -0.14 * cost,
      waitPenalty: -0.06 * waitPenalty,
      learned: 0.08 * learned,
      repeatedFailure: -0.15 * Math.min(1, failCount / 3),
    }
    const utility = clamp(
      factors.progress +
        factors.personality +
        factors.information +
        factors.social +
        factors.recovery +
        factors.risk +
        factors.cost +
        factors.waitPenalty +
        factors.learned +
        factors.repeatedFailure,
      0,
      1,
    )
    candidates.push({
      feasible: true,
      actionId: action.id,
      kind: action.kind,
      category,
      targetObjectId: targetId,
      strategy: action.strategy,
      utility,
      factors,
      expectedWaitTicks,
    })
  }

  let best: Extract<EnvironmentCandidate, { readonly feasible: true }> | null = null
  let incumbent: Extract<EnvironmentCandidate, { readonly feasible: true }> | null = null
  for (const c of candidates) {
    if (!c.feasible) continue
    if (options.incumbentActionId && c.actionId === options.incumbentActionId) incumbent = c
    if (
      best === null ||
      c.utility > best.utility ||
      (c.utility === best.utility && c.actionId < best.actionId)
    ) {
      best = c
    }
  }
  const keptIncumbent = Boolean(incumbent && best && incumbent.actionId !== best.actionId && best.utility - incumbent.utility <= switchMargin)
  const chosen = keptIncumbent ? incumbent : best

  return {
    selectedActionId: chosen?.actionId ?? null,
    selectedCategory: chosen?.category ?? null,
    selectedTargetObjectId: chosen?.targetObjectId ?? null,
    selectedStrategy: chosen?.strategy ?? null,
    candidates,
    keptIncumbent,
  }
}
