import type { ActionDefinition } from '@traitverse/schema/content'
import { EffectSchema, PredicateSchema } from '@traitverse/schema/rules'
import type { Effect } from '@traitverse/schema/rules'
import { ContentIdSchema, LIMITS, NameSchema, TickSchema } from '@traitverse/schema/shared'
import type { AgentId } from '@traitverse/schema/shared'
import { clampUnit } from './geometry'
import { puzzleGuardFailure } from './puzzle'
import { evaluatePredicate, indexObjectsByContentId, resolveBudget } from './predicate'
import type {
  ActionEvaluationOptions,
  ActorState,
  ActorStats,
  ActorStatUpdate,
  EvaluationUsage,
  EvaluationWorkBudget,
  InteractionEvent,
  InteractionOutcome,
  InteractionRejectionReason,
  InteractionRule,
  InteractionRuleIssue,
  InteractionRuleValidation,
  InteractionWorldState,
  ObjectStateUpdate,
  StatName,
  WorldObjectState,
  ZoneEvaluationResult,
} from './types'

function isAllowedHandler(handler: string): handler is ActionDefinition['handler'] {
  return handler === 'move' || handler === 'interact' || handler === 'rest' || handler === 'wait'
}

function getStat(stats: ActorStats, stat: StatName): number {
  switch (stat) {
    case 'energy':
      return stats.energy
    case 'morale':
      return stats.morale
    case 'focus':
      return stats.focus
    case 'confidence':
      return stats.confidence
  }
}

function setStat(stats: ActorStats, stat: StatName, value: number): ActorStats {
  switch (stat) {
    case 'energy':
      return { ...stats, energy: value }
    case 'morale':
      return { ...stats, morale: value }
    case 'focus':
      return { ...stats, focus: value }
    case 'confidence':
      return { ...stats, confidence: value }
  }
}

function rejectAction(
  tick: number,
  actorId: AgentId,
  actionId: string,
  reason: InteractionRejectionReason,
  detail: string,
  usage: EvaluationUsage,
): InteractionOutcome {
  return {
    status: 'rejected',
    actionId,
    actorId,
    reason,
    detail,
    usage,
    events: [
      {
        type: 'interactionRejected',
        tick,
        actorId,
        actionId,
        reason,
        detail,
      },
    ],
  }
}

interface EffectApplicationResult {
  readonly ok: true
  readonly nextStats: ActorStats
  readonly statUpdates: readonly ActorStatUpdate[]
  readonly objectUpdates: readonly ObjectStateUpdate[]
  readonly events: readonly InteractionEvent[]
}

interface EffectApplicationFailure {
  readonly ok: false
  readonly reason: 'missingTarget' | 'budgetExceeded' | 'invalidRule'
  readonly detail: string
}

function applyEffectsAtomically(
  effects: readonly Effect[],
  tick: number,
  actorId: AgentId,
  initialStats: ActorStats,
  objectsByContentId: Map<string, WorldObjectState>,
  maxEffects: number,
): EffectApplicationResult | EffectApplicationFailure {
  if (effects.length > maxEffects) {
    return { ok: false, reason: 'budgetExceeded', detail: `Effect count ${effects.length} exceeds limit ${maxEffects}` }
  }

  // Pass 1: validate every effect and verify every object target exists BEFORE mutating draft state.
  const validatedEffects: Effect[] = []
  for (let i = 0; i < effects.length; i += 1) {
    const parsed = EffectSchema.safeParse(effects[i])
    if (!parsed.success) {
      return { ok: false, reason: 'invalidRule', detail: `Invalid effect at index ${i}: ${parsed.error.issues[0]?.message ?? 'schema error'}` }
    }
    const eff = parsed.data
    if (eff.op === 'setObjectActive' && !objectsByContentId.has(eff.objectId)) {
      return { ok: false, reason: 'missingTarget', detail: `Effect at index ${i} targets unknown object '${eff.objectId}'` }
    }
    validatedEffects.push(eff)
  }

  // Pass 2: apply validated effects deterministically in array order on detached drafts.
  let nextStats = initialStats
  const statUpdates: ActorStatUpdate[] = []
  const objectUpdates: ObjectStateUpdate[] = []
  const events: InteractionEvent[] = []
  const stagedObjectActive = new Map<string, boolean>()

  for (const eff of validatedEffects) {
    if (eff.op === 'changeStat') {
      const previousValue = getStat(nextStats, eff.stat)
      const value = clampUnit(previousValue + eff.delta)
      nextStats = setStat(nextStats, eff.stat, value)
      statUpdates.push({
        agentId: actorId,
        stat: eff.stat,
        previousValue,
        value,
        delta: value - previousValue,
      })
      events.push({
        type: 'statChanged',
        tick,
        actorId,
        stat: eff.stat,
        previousValue,
        value,
        delta: value - previousValue,
      })
    } else {
      const target = objectsByContentId.get(eff.objectId)
      if (!target) {
        return { ok: false, reason: 'missingTarget', detail: `Missing target object '${eff.objectId}'` }
      }
      const previousActive = stagedObjectActive.has(eff.objectId)
        ? (stagedObjectActive.get(eff.objectId) ?? target.active)
        : target.active
      stagedObjectActive.set(eff.objectId, eff.value)
      objectUpdates.push({
        objectId: target.id,
        contentId: target.contentId,
        previousActive,
        active: eff.value,
      })
      events.push({
        type: 'objectStateChanged',
        tick,
        actorId,
        objectId: target.id,
        contentId: target.contentId,
        kind: target.kind,
        previousActive,
        active: eff.value,
      })
    }
  }

  return { ok: true, nextStats, statUpdates, objectUpdates, events }
}

/**
 * Pure, atomic declarative action interaction evaluator.
 * - Rejects inactive actors, unknown handlers, missing/unbound targets, blocked gates, energy deficits, cooldowns, and failed preconditions.
 * - Bounds predicate evaluation and effect counts.
 * - Guarantees all-or-nothing application (a missing target in effect[N] leaves state untouched).
 */
export function evaluateActionInteraction(
  action: ActionDefinition,
  actor: ActorState,
  world: InteractionWorldState,
  options?: ActionEvaluationOptions,
): InteractionOutcome {
  const zeroUsage: EvaluationUsage = { depth: 0, nodes: 0, references: 0 }
  const budget = resolveBudget(options?.budget)

  if (actor.status !== 'active') {
    return rejectAction(world.tick, actor.agentId, action.id, 'inactiveActor', `Actor '${actor.agentId}' has status '${actor.status}'`, zeroUsage)
  }

  if (!isAllowedHandler(action.handler)) {
    return rejectAction(world.tick, actor.agentId, action.id, 'unknownHandler', `Unsupported action handler '${String(action.handler)}'`, zeroUsage)
  }

  if (!Number.isFinite(action.energyCost) || action.energyCost < 0 || action.energyCost > 1) {
    return rejectAction(world.tick, actor.agentId, action.id, 'invalidRule', 'Action energyCost must be a finite number in [0, 1]', zeroUsage)
  }

  const remainingCooldown = options?.remainingCooldownTicks ?? 0
  if (remainingCooldown > 0) {
    return rejectAction(world.tick, actor.agentId, action.id, 'cooldown', `Action '${action.id}' is on cooldown (${remainingCooldown} ticks remaining)`, zeroUsage)
  }

  const objectsByContentId = indexObjectsByContentId(world.objects)
  let targetObject: WorldObjectState | null = null

  if (options?.targetObjectId !== undefined && options.targetObjectId !== null) {
    const found = objectsByContentId.get(options.targetObjectId)
    if (!found) {
      return rejectAction(world.tick, actor.agentId, action.id, 'missingTarget', `Target object '${options.targetObjectId}' does not exist`, zeroUsage)
    }
    if (!found.actionIds.includes(action.id)) {
      return rejectAction(
        world.tick,
        actor.agentId,
        action.id,
        'actionNotBound',
        `Action '${action.id}' is not bound to object '${options.targetObjectId}'`,
        zeroUsage,
      )
    }
    if (action.handler === 'move' && found.kind === 'gate' && found.active) {
      return rejectAction(world.tick, actor.agentId, action.id, 'blockedGate', `Gate '${found.contentId}' is currently closed`, zeroUsage)
    }
    if (action.handler === 'move' && found.kind === 'wall' && found.active) {
      return rejectAction(world.tick, actor.agentId, action.id, 'blockedBarrier', `Wall '${found.contentId}' is impassable`, zeroUsage)
    }
    targetObject = found
  }

  if (actor.stats.energy < action.energyCost) {
    return rejectAction(
      world.tick,
      actor.agentId,
      action.id,
      'insufficientEnergy',
      `Actor energy ${actor.stats.energy.toFixed(3)} is below required cost ${action.energyCost.toFixed(3)}`,
      zeroUsage,
    )
  }

  const mode = options?.mode ?? 'authoritative'
  const failure = puzzleGuardFailure(action.id, actor, world, targetObject, mode === 'authoritative')
  if (failure) return rejectAction(world.tick, actor.agentId, action.id, 'preconditionFailed', failure, zeroUsage)
  const predicateResult = evaluatePredicate(
    action.precondition,
    {
      mode,
      actor,
      objectsByContentId,
      observed: options?.observed ?? null,
    },
    { budget },
  )

  if (!predicateResult.ok) {
    const err = predicateResult.error
    const isBudgetError =
      err?.code === 'depthLimit' || err?.code === 'nodeLimit' || err?.code === 'referenceLimit' || err?.code === 'childrenLimit' || err?.code === 'byteLimit'
    return rejectAction(
      world.tick,
      actor.agentId,
      action.id,
      isBudgetError ? 'budgetExceeded' : 'invalidRule',
      err?.message ?? 'Invalid precondition rule',
      predicateResult.usage,
    )
  }

  if (!predicateResult.value) {
    return rejectAction(
      world.tick,
      actor.agentId,
      action.id,
      'preconditionFailed',
      `Precondition for action '${action.id}' evaluated to false`,
      predicateResult.usage,
    )
  }

  // Verify effects atomically before deducting energy cost or emitting applied events.
  const previousEnergy = actor.stats.energy
  const energyAfterCost = clampUnit(previousEnergy - action.energyCost)
  const statsAfterCost: ActorStats = action.energyCost > 0 ? { ...actor.stats, energy: energyAfterCost } : actor.stats

  const appliedEffects = applyEffectsAtomically(action.effects, world.tick, actor.agentId, statsAfterCost, objectsByContentId, budget.maxEffects)
  if (!appliedEffects.ok) {
    return rejectAction(world.tick, actor.agentId, action.id, appliedEffects.reason, appliedEffects.detail, predicateResult.usage)
  }

  const statUpdates: ActorStatUpdate[] = []
  const events: InteractionEvent[] = [
    {
      type: 'interactionApplied',
      tick: world.tick,
      actorId: actor.agentId,
      actionId: action.id,
      handler: action.handler,
      targetObjectId: targetObject ? targetObject.id : null,
      objectKind: targetObject ? targetObject.kind : null,
      ruleId: null,
    },
  ]

  if (action.energyCost > 0) {
    const energyCostUpdate: ActorStatUpdate = {
      agentId: actor.agentId,
      stat: 'energy',
      previousValue: previousEnergy,
      value: energyAfterCost,
      delta: energyAfterCost - previousEnergy,
    }
    statUpdates.push(energyCostUpdate)
    events.push({
      type: 'statChanged',
      tick: world.tick,
      actorId: actor.agentId,
      stat: 'energy',
      previousValue: previousEnergy,
      value: energyAfterCost,
      delta: energyAfterCost - previousEnergy,
    })
  }

  statUpdates.push(...appliedEffects.statUpdates)
  events.push(...appliedEffects.events)

  return {
    status: 'applied',
    actionId: action.id,
    handler: action.handler,
    actorId: actor.agentId,
    targetObjectId: targetObject ? targetObject.id : null,
    nextStats: appliedEffects.nextStats,
    statUpdates,
    objectUpdates: appliedEffects.objectUpdates,
    events,
    usage: predicateResult.usage,
  }
}

export function validateInteractionRule(rule: InteractionRule, knownObjectIds?: ReadonlySet<string>): InteractionRuleValidation {
  const issues: InteractionRuleIssue[] = []
  if (!ContentIdSchema.safeParse(rule.id).success) {
    issues.push({ path: ['id'], message: `Invalid rule ID '${rule.id}' (expected lowercase content ID)` })
  }
  if (!NameSchema.safeParse(rule.name).success) {
    issues.push({ path: ['name'], message: 'Rule name must be 1–80 characters' })
  }
  if (rule.kind !== 'effect' && rule.kind !== 'eliminate' && rule.kind !== 'recover') {
    issues.push({ path: ['kind'], message: `Unsupported interaction rule kind '${String(rule.kind)}'` })
  }
  if (!Number.isInteger(rule.priority) || Math.abs(rule.priority) > 1000) {
    issues.push({ path: ['priority'], message: 'Rule priority must be an integer between -1000 and 1000' })
  }
  const predicateCheck = PredicateSchema.safeParse(rule.when)
  if (!predicateCheck.success) {
    for (const issue of predicateCheck.error.issues) {
      issues.push({ path: ['when', ...issue.path], message: issue.message })
    }
  } else if (knownObjectIds) {
    collectUnknownPredicateObjects(predicateCheck.data, knownObjectIds, ['when'], issues)
  }

  if (rule.effects.length > LIMITS.effects) {
    issues.push({ path: ['effects'], message: `Rule exceeds maximum effect count ${LIMITS.effects}` })
  } else {
    for (let i = 0; i < rule.effects.length; i += 1) {
      const effCheck = EffectSchema.safeParse(rule.effects[i])
      if (!effCheck.success) {
        for (const issue of effCheck.error.issues) {
          issues.push({ path: ['effects', i, ...issue.path], message: issue.message })
        }
      } else if (effCheck.data.op === 'setObjectActive' && knownObjectIds && !knownObjectIds.has(effCheck.data.objectId)) {
        issues.push({ path: ['effects', i, 'objectId'], message: `Unknown object '${effCheck.data.objectId}'` })
      }
    }
  }

  if (rule.targetObjectId !== null && knownObjectIds && !knownObjectIds.has(rule.targetObjectId)) {
    issues.push({ path: ['targetObjectId'], message: `Unknown target object '${rule.targetObjectId}'` })
  }
  if (!Number.isInteger(rule.maxRecoveries) || rule.maxRecoveries < 0 || rule.maxRecoveries > 16) {
    issues.push({ path: ['maxRecoveries'], message: 'maxRecoveries must be an integer in 0..16' })
  }
  if (rule.recoveryWindowTicks !== null && !TickSchema.min(1).safeParse(rule.recoveryWindowTicks).success) {
    issues.push({ path: ['recoveryWindowTicks'], message: 'recoveryWindowTicks must be null or a positive integer tick' })
  }
  if (!TickSchema.safeParse(rule.recoveryCooldownTicks).success) {
    issues.push({ path: ['recoveryCooldownTicks'], message: 'recoveryCooldownTicks must be a non-negative integer tick' })
  }

  if (issues.length > 0) return { ok: false, issues }
  return { ok: true, rule }
}

function collectUnknownPredicateObjects(
  node: ReturnType<typeof PredicateSchema.parse>,
  knownObjectIds: ReadonlySet<string>,
  path: readonly (string | number)[],
  issues: InteractionRuleIssue[],
): void {
  if ('objectId' in node && !knownObjectIds.has(node.objectId)) {
    issues.push({ path: [...path, 'objectId'], message: `Unknown object '${node.objectId}'` })
  }
  if (node.op === 'not') {
    collectUnknownPredicateObjects(node.child, knownObjectIds, [...path, 'child'], issues)
  }
  if (node.op === 'all' || node.op === 'any') {
    for (let i = 0; i < node.children.length; i += 1) {
      const child = node.children[i]
      if (child) collectUnknownPredicateObjects(child, knownObjectIds, [...path, 'children', i], issues)
    }
  }
}

/**
 * Deterministic, bounded passive zone interaction evaluator (e.g. hazard elimination,
 * optional recovery pads, proximity switches/boosts).
 * Rules execute in (priority desc, id asc); actors are ordered deterministically by agentId
 * with optional tick-based priority rotation.
 */
export function evaluateZoneInteractions(
  rules: readonly InteractionRule[],
  world: InteractionWorldState,
  options?: {
    readonly budget?: Partial<EvaluationWorkBudget> | undefined
    readonly rotateByTick?: boolean | undefined
  },
): ZoneEvaluationResult {
  const budget = resolveBudget(options?.budget)
  const workingObjects = indexObjectsByContentId(world.objects)
  const actorStats = new Map<AgentId, ActorStats>()
  const actorStatus = new Map<AgentId, ActorState['status']>()
  const actorRecoveryCount = new Map<AgentId, number>()
  const actorEliminatedAt = new Map<AgentId, number | null>()

  for (const actor of world.actors) {
    actorStats.set(actor.agentId, actor.stats)
    actorStatus.set(actor.agentId, actor.status)
    actorRecoveryCount.set(actor.agentId, actor.recoveryCount)
    actorEliminatedAt.set(actor.agentId, actor.eliminatedAtTick)
  }

  const orderedRules = [...rules].sort((a, b) => {
    if (a.priority !== b.priority) return b.priority - a.priority
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })

  const orderedActors = [...world.actors].sort((a, b) => (a.agentId < b.agentId ? -1 : a.agentId > b.agentId ? 1 : 0))
  if (options?.rotateByTick && orderedActors.length > 1) {
    const offset = Math.abs(Math.trunc(world.tick)) % orderedActors.length
    orderedActors.push(...orderedActors.splice(0, offset))
  }

  const objectUpdates: ObjectStateUpdate[] = []
  const eliminations: { readonly agentId: AgentId; readonly ruleId: string; readonly reason: string }[] = []
  const recoveries: { readonly agentId: AgentId; readonly ruleId: string; readonly reason: string }[] = []
  const events: InteractionEvent[] = []
  const skippedRules: { readonly ruleId: string; readonly reason: string }[] = []
  let evaluatedRules = 0
  let budgetExhausted = false

  for (let r = 0; r < orderedRules.length; r += 1) {
    const rule = orderedRules[r]
    if (!rule) continue
    if (r >= budget.maxRules) {
      budgetExhausted = true
      skippedRules.push({ ruleId: rule.id, reason: `Exceeded maxRules budget (${budget.maxRules})` })
      continue
    }

    const validation = validateInteractionRule(rule)
    if (!validation.ok) {
      skippedRules.push({ ruleId: rule.id, reason: validation.issues[0]?.message ?? 'Invalid interaction rule' })
      continue
    }

    evaluatedRules += 1

    for (const actor of orderedActors) {
      const currentStatus = actorStatus.get(actor.agentId) ?? actor.status
      const currentStats = actorStats.get(actor.agentId) ?? actor.stats
      const currentRecoveries = actorRecoveryCount.get(actor.agentId) ?? actor.recoveryCount
      const eliminatedAtTick = actorEliminatedAt.get(actor.agentId) ?? actor.eliminatedAtTick

      if (rule.kind === 'recover') {
        if (currentStatus !== 'eliminated') continue
        if (currentRecoveries >= rule.maxRecoveries) continue
        if (eliminatedAtTick !== null) {
          const elapsed = world.tick - eliminatedAtTick
          if (elapsed < rule.recoveryCooldownTicks) continue
          if (rule.recoveryWindowTicks !== null && elapsed > rule.recoveryWindowTicks) continue
        }
      } else {
        if (currentStatus !== 'active') continue
      }

      const actorSnapshot: ActorState = {
        ...actor,
        status: currentStatus,
        stats: currentStats,
        recoveryCount: currentRecoveries,
        eliminatedAtTick,
      }

      const check = evaluatePredicate(
        rule.when,
        {
          mode: 'authoritative',
          actor: actorSnapshot,
          objectsByContentId: workingObjects,
          observed: null,
        },
        { budget },
      )

      if (!check.ok) {
        skippedRules.push({ ruleId: rule.id, reason: check.error?.message ?? 'Predicate evaluation failed' })
        break
      }
      if (!check.value) continue

      const applied = applyEffectsAtomically(rule.effects, world.tick, actor.agentId, currentStats, workingObjects, budget.maxEffects)
      if (!applied.ok) {
        skippedRules.push({ ruleId: rule.id, reason: applied.detail })
        continue
      }

      // Commit detached object updates to workingObjects so later rules/actors see updated state.
      for (const update of applied.objectUpdates) {
        const existing = workingObjects.get(update.contentId)
        if (existing) {
          workingObjects.set(update.contentId, { ...existing, active: update.active })
        }
        objectUpdates.push(update)
      }

      actorStats.set(actor.agentId, applied.nextStats)
      events.push(...applied.events)

      if (rule.kind === 'eliminate') {
        actorStatus.set(actor.agentId, 'eliminated')
        actorEliminatedAt.set(actor.agentId, world.tick)
        eliminations.push({ agentId: actor.agentId, ruleId: rule.id, reason: rule.reason })
        events.push({
          type: 'zoneElimination',
          tick: world.tick,
          actorId: actor.agentId,
          ruleId: rule.id,
          reason: rule.reason,
        })
      } else if (rule.kind === 'recover') {
        actorStatus.set(actor.agentId, 'active')
        actorEliminatedAt.set(actor.agentId, null)
        actorRecoveryCount.set(actor.agentId, currentRecoveries + 1)
        recoveries.push({ agentId: actor.agentId, ruleId: rule.id, reason: rule.reason })
        events.push({
          type: 'zoneRecovery',
          tick: world.tick,
          actorId: actor.agentId,
          ruleId: rule.id,
          reason: rule.reason,
        })
      } else {
        const targetObj = rule.targetObjectId ? workingObjects.get(rule.targetObjectId) ?? null : null
        events.push({
          type: 'interactionApplied',
          tick: world.tick,
          actorId: actor.agentId,
          actionId: rule.id,
          handler: 'interact',
          targetObjectId: targetObj ? targetObj.id : null,
          objectKind: targetObj ? targetObj.kind : null,
          ruleId: rule.id,
        })
      }
    }
  }

  return {
    actorStats,
    objectUpdates,
    eliminations,
    recoveries,
    events,
    evaluatedRules,
    skippedRules,
    budgetExhausted,
  }
}
