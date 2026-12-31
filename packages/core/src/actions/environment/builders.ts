import type {
  ActionConsequences,
  ActionCost,
  ActionPrerequisites,
  BarrierStrategy,
  EnvironmentAction,
  EnvironmentActionKind,
  EnvironmentEffect,
  ExpirySpec,
  ItemQuantity,
  PeriodicWindow,
  ToolKind,
  ToolRequirement,
  UncertaintyProfile,
} from '@traitverse/schema/environment/index'
import type { Predicate } from '@traitverse/schema/rules'

export function defaultCost(overrides?: Partial<ActionCost>): ActionCost {
  return {
    energy: overrides?.energy ?? 0.02,
    focus: overrides?.focus ?? 0,
    morale: overrides?.morale ?? 0,
    durationTicks: overrides?.durationTicks ?? 2,
    cooldownTicks: overrides?.cooldownTicks ?? 0,
    consumeItems: overrides?.consumeItems ?? [],
    tools: overrides?.tools ?? [],
  }
}

export function defaultPrerequisites(overrides?: Partial<ActionPrerequisites>): ActionPrerequisites {
  return {
    predicate: overrides?.predicate ?? { op: 'always' },
    requiresContact: overrides?.requiresContact ?? true,
    requiredItems: overrides?.requiredItems ?? [],
    requiredTools: overrides?.requiredTools ?? [],
    requiredClues: overrides?.requiredClues ?? [],
    requiredPuzzleSteps: overrides?.requiredPuzzleSteps ?? [],
    requiredSupports: overrides?.requiredSupports ?? [],
    requirePartnerNearby: overrides?.requirePartnerNearby ?? false,
    maxPartnerDistance: overrides?.maxPartnerDistance ?? null,
    minConfidence: overrides?.minConfidence ?? 0,
  }
}

export function defaultUncertainty(overrides?: Partial<UncertaintyProfile>): UncertaintyProfile {
  return {
    successProbability: overrides?.successProbability ?? 1,
    partialProbability: overrides?.partialProbability ?? 0,
    consequenceSeverity: overrides?.consequenceSeverity ?? 0,
    seedOffset: overrides?.seedOffset ?? 0,
  }
}

export function defaultConsequences(overrides?: Partial<ActionConsequences>): ActionConsequences {
  return {
    onSuccess: overrides?.onSuccess ?? [],
    onPartial: overrides?.onPartial ?? [],
    onFailure: overrides?.onFailure ?? [],
    onExpire: overrides?.onExpire ?? [],
    refundCostOnFailure: overrides?.refundCostOnFailure ?? false,
    note: overrides?.note ?? null,
  }
}

export function defaultExpiry(overrides?: Partial<ExpirySpec>): ExpirySpec {
  return {
    startsAtTick: overrides?.startsAtTick ?? 0,
    expiresAtTick: overrides?.expiresAtTick ?? null,
    ttlAfterActivationTicks: overrides?.ttlAfterActivationTicks ?? null,
    window: overrides?.window ?? null,
  }
}

export interface DefineEnvironmentActionInput {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly kind: EnvironmentActionKind
  readonly v1Handler?: EnvironmentAction['v1Handler']
  readonly targetObjectId?: string | null
  readonly strategy?: BarrierStrategy | null
  readonly interruptible?: boolean
  readonly cost?: Partial<ActionCost>
  readonly prerequisites?: Partial<ActionPrerequisites>
  readonly expectedEffects?: readonly EnvironmentEffect[]
  readonly uncertainty?: Partial<UncertaintyProfile>
  readonly consequences?: Partial<ActionConsequences>
  readonly expiry?: Partial<ExpirySpec>
  readonly tags?: readonly string[]
}

const DEFAULT_V1_HANDLER: Readonly<Record<EnvironmentActionKind, EnvironmentAction['v1Handler']>> = {
  navigate: 'move',
  explore: 'move',
  reroute: 'move',
  rest: 'rest',
  wait: 'wait',
  replan: 'wait',
  inspect: 'interact',
  pickup: 'interact',
  drop: 'interact',
  transfer: 'interact',
  useTool: 'interact',
  repairTool: 'interact',
  exchange: 'interact',
  crossPassage: 'move',
  puzzleStep: 'interact',
  puzzleReset: 'interact',
  activateSwitch: 'interact',
  coopSwitch: 'interact',
  requestAssistance: 'wait',
  assistHold: 'wait',
  claimOpportunity: 'interact',
  buildStage: 'interact',
  dismantleSite: 'interact',
  unlockBarrier: 'interact',
}

export function defineEnvironmentAction(input: DefineEnvironmentActionInput): EnvironmentAction {
  const expectedEffects = [...(input.expectedEffects ?? [])]
  return {
    id: input.id,
    name: input.name,
    description: input.description ?? input.name,
    kind: input.kind,
    v1Handler: input.v1Handler ?? DEFAULT_V1_HANDLER[input.kind],
    targetObjectId: input.targetObjectId ?? null,
    strategy: input.strategy ?? null,
    interruptible: input.interruptible ?? true,
    cost: defaultCost(input.cost),
    prerequisites: defaultPrerequisites(input.prerequisites),
    expectedEffects,
    uncertainty: defaultUncertainty(input.uncertainty),
    consequences: defaultConsequences({
      onSuccess: input.consequences?.onSuccess ?? expectedEffects,
      ...input.consequences,
    }),
    expiry: defaultExpiry(input.expiry),
    tags: [...(input.tags ?? [])],
  }
}

export function buildPickupAction(params: {
  readonly id: string
  readonly name: string
  readonly targetObjectId: string
  readonly itemId: string
  readonly quantity?: number
  readonly energy?: number
  readonly durationTicks?: number
}): EnvironmentAction {
  const qty = params.quantity ?? 1
  return defineEnvironmentAction({
    id: params.id,
    name: params.name,
    description: `Pick up ${qty}x ${params.itemId} from ${params.targetObjectId}`,
    kind: 'pickup',
    targetObjectId: params.targetObjectId,
    cost: { energy: params.energy ?? 0.01, durationTicks: params.durationTicks ?? 2 },
    prerequisites: {
      predicate: { op: 'all', children: [{ op: 'atObject', objectId: params.targetObjectId }, { op: 'objectActive', objectId: params.targetObjectId, value: true }] },
      requiresContact: true,
    },
    expectedEffects: [
      { op: 'giveItem', itemId: params.itemId, quantity: qty },
      { op: 'setObjectActive', objectId: params.targetObjectId, value: false },
    ],
    tags: ['pickup', 'inventory'],
  })
}

export function buildUnlockWithKeyAction(params: {
  readonly id: string
  readonly name: string
  readonly barrierObjectId: string
  readonly keyItemId: string
  readonly consumeKey?: boolean
  readonly energy?: number
  readonly durationTicks?: number
}): EnvironmentAction {
  const consume = params.consumeKey ?? true
  const effects: EnvironmentEffect[] = [{ op: 'setObjectActive', objectId: params.barrierObjectId, value: false }]
  if (consume) effects.push({ op: 'consumeItem', itemId: params.keyItemId, quantity: 1 })
  return defineEnvironmentAction({
    id: params.id,
    name: params.name,
    description: `Unlock ${params.barrierObjectId} using ${params.keyItemId}`,
    kind: 'unlockBarrier',
    targetObjectId: params.barrierObjectId,
    strategy: 'key',
    cost: {
      energy: params.energy ?? 0.02,
      durationTicks: params.durationTicks ?? 4,
      consumeItems: consume ? [{ itemId: params.keyItemId, quantity: 1 }] : [],
    },
    prerequisites: {
      predicate: { op: 'objectActive', objectId: params.barrierObjectId, value: true },
      requiresContact: true,
      requiredItems: [{ itemId: params.keyItemId, quantity: 1 }],
    },
    expectedEffects: effects,
    tags: ['barrier', 'key'],
  })
}

export function buildToolBarrierAction(params: {
  readonly id: string
  readonly name: string
  readonly barrierObjectId: string
  readonly toolKind: ToolKind
  readonly durabilityCost?: number
  readonly successProbability?: number
  readonly partialProbability?: number
  readonly energy?: number
  readonly durationTicks?: number
  readonly failureEffects?: readonly EnvironmentEffect[]
}): EnvironmentAction {
  const wear = params.durabilityCost ?? 1
  const toolReq: ToolRequirement = { toolKind: params.toolKind, minDurability: Math.max(1, wear), durabilityCost: wear }
  const partial: EnvironmentEffect[] = [
    { op: 'damageTool', toolKind: params.toolKind, amount: Math.max(1, wear) },
    { op: 'changeStat', stat: 'energy', delta: -0.04 },
  ]
  const failure: EnvironmentEffect[] = params.failureEffects
    ? [...params.failureEffects]
    : [
        { op: 'damageTool', toolKind: params.toolKind, amount: Math.max(1, wear) },
        { op: 'changeStat', stat: 'morale', delta: -0.08 },
      ]
  return defineEnvironmentAction({
    id: params.id,
    name: params.name,
    description: `Use ${params.toolKind} to open ${params.barrierObjectId}`,
    kind: 'useTool',
    targetObjectId: params.barrierObjectId,
    strategy: 'tool',
    cost: { energy: params.energy ?? 0.06, durationTicks: params.durationTicks ?? 8, tools: [toolReq] },
    prerequisites: {
      predicate: { op: 'objectActive', objectId: params.barrierObjectId, value: true },
      requiresContact: true,
      requiredTools: [toolReq],
    },
    expectedEffects: [
      { op: 'setObjectActive', objectId: params.barrierObjectId, value: false },
      { op: 'damageTool', toolKind: params.toolKind, amount: wear },
    ],
    uncertainty: {
      successProbability: params.successProbability ?? 0.85,
      partialProbability: params.partialProbability ?? 0.1,
      consequenceSeverity: 0.3,
    },
    consequences: {
      onSuccess: [{ op: 'setObjectActive', objectId: params.barrierObjectId, value: false }],
      onPartial: partial,
      onFailure: failure,
      refundCostOnFailure: false,
      note: 'Tool usage risks wear and setback on failure',
    },
    tags: ['barrier', 'tool'],
  })
}

export function buildExchangeAction(params: {
  readonly id: string
  readonly name: string
  readonly stationObjectId: string
  readonly giveItems?: readonly ItemQuantity[]
  readonly giveEnergy?: number
  readonly receiveItems?: readonly ItemQuantity[]
  readonly receiveEffects?: readonly EnvironmentEffect[]
  readonly window?: PeriodicWindow | null
  readonly expiresAtTick?: number | null
}): EnvironmentAction {
  const giveItems = params.giveItems ?? []
  const receiveItems = params.receiveItems ?? []
  const effects: EnvironmentEffect[] = [
    ...receiveItems.map(r => ({ op: 'giveItem' as const, itemId: r.itemId, quantity: r.quantity })),
    ...(params.receiveEffects ?? []),
  ]
  return defineEnvironmentAction({
    id: params.id,
    name: params.name,
    description: `Exchange resources at ${params.stationObjectId}`,
    kind: 'exchange',
    targetObjectId: params.stationObjectId,
    strategy: 'exchange',
    cost: {
      energy: params.giveEnergy ?? 0.02,
      durationTicks: 4,
      consumeItems: [...giveItems],
    },
    prerequisites: {
      predicate: { op: 'objectActive', objectId: params.stationObjectId, value: true },
      requiresContact: true,
      requiredItems: [...giveItems],
    },
    expectedEffects: effects,
    expiry: { startsAtTick: 0, expiresAtTick: params.expiresAtTick ?? null, window: params.window ?? null },
    tags: ['exchange', 'inventory'],
  })
}

export function buildConstructionAction(params: {
  readonly id: string
  readonly name: string
  readonly siteObjectId: string
  readonly requiredItems?: readonly ItemQuantity[]
  readonly requiredToolKind?: ToolKind | null
  readonly requiredSupports?: readonly string[]
  readonly energy?: number
  readonly durationTicks?: number
}): EnvironmentAction {
  const tools: ToolRequirement[] = params.requiredToolKind
    ? [{ toolKind: params.requiredToolKind, minDurability: 1, durabilityCost: 1 }]
    : []
  return defineEnvironmentAction({
    id: params.id,
    name: params.name,
    description: `Construct stage at ${params.siteObjectId}`,
    kind: 'buildStage',
    targetObjectId: params.siteObjectId,
    strategy: 'construct',
    cost: {
      energy: params.energy ?? 0.05,
      durationTicks: params.durationTicks ?? 8,
      consumeItems: [...(params.requiredItems ?? [])],
      tools,
    },
    prerequisites: {
      predicate: { op: 'objectActive', objectId: params.siteObjectId, value: true },
      requiresContact: true,
      requiredItems: [...(params.requiredItems ?? [])],
      requiredTools: tools,
      requiredSupports: [...(params.requiredSupports ?? [])],
    },
    expectedEffects: [{ op: 'completeConstructionStage', siteObjectId: params.siteObjectId }],
    tags: ['construct', 'barrier'],
  })
}

export function buildInspectClueAction(params: {
  readonly id: string
  readonly name: string
  readonly targetObjectId: string
  readonly clueId: string
  readonly revealsObjectId?: string | null
  readonly durationTicks?: number
}): EnvironmentAction {
  return defineEnvironmentAction({
    id: params.id,
    name: params.name,
    description: `Inspect ${params.targetObjectId} to learn clue ${params.clueId}`,
    kind: 'inspect',
    targetObjectId: params.targetObjectId,
    cost: { energy: 0.01, durationTicks: params.durationTicks ?? 3 },
    prerequisites: {
      predicate: { op: 'objectActive', objectId: params.targetObjectId, value: true },
      requiresContact: true,
    },
    expectedEffects: [{ op: 'revealClue', clueId: params.clueId, revealsObjectId: params.revealsObjectId ?? null }],
    tags: ['inspect', 'clue'],
  })
}

export function buildCoopSwitchAction(params: {
  readonly id: string
  readonly name: string
  readonly switchObjectId: string
  readonly effects: readonly EnvironmentEffect[]
  readonly maxPartnerDistance?: number
}): EnvironmentAction {
  return defineEnvironmentAction({
    id: params.id,
    name: params.name,
    description: `Coordinate cooperative switch ${params.switchObjectId}`,
    kind: 'coopSwitch',
    targetObjectId: params.switchObjectId,
    strategy: 'coop',
    cost: { energy: 0.03, durationTicks: 4 },
    prerequisites: {
      predicate: { op: 'always' },
      requiresContact: true,
      requirePartnerNearby: true,
      maxPartnerDistance: params.maxPartnerDistance ?? 20,
    },
    expectedEffects: [...params.effects],
    tags: ['coop', 'switch'],
  })
}

export function buildClaimOpportunityAction(params: {
  readonly id: string
  readonly name: string
  readonly opportunityObjectId: string
  readonly startsAtTick: number
  readonly endsAtTick: number
  readonly rewards?: readonly ItemQuantity[]
  readonly effects?: readonly EnvironmentEffect[]
  readonly window?: PeriodicWindow | null
}): EnvironmentAction {
  const expected: EnvironmentEffect[] = [
    { op: 'claimOpportunity', objectId: params.opportunityObjectId },
    ...(params.rewards ?? []).map(r => ({ op: 'giveItem' as const, itemId: r.itemId, quantity: r.quantity })),
    ...(params.effects ?? []),
  ]
  return defineEnvironmentAction({
    id: params.id,
    name: params.name,
    description: `Claim timed opportunity ${params.opportunityObjectId}`,
    kind: 'claimOpportunity',
    targetObjectId: params.opportunityObjectId,
    strategy: 'timed',
    cost: { energy: 0.02, durationTicks: 2 },
    prerequisites: {
      predicate: { op: 'objectActive', objectId: params.opportunityObjectId, value: true },
      requiresContact: true,
    },
    expectedEffects: expected,
    expiry: { startsAtTick: params.startsAtTick, expiresAtTick: params.endsAtTick, window: params.window ?? null },
    tags: ['timed', 'opportunity'],
  })
}

export function buildRestRecoveryAction(params: {
  readonly id: string
  readonly name: string
  readonly stationObjectId: string
  readonly energyRestore?: number
  readonly focusRestore?: number
  readonly moraleRestore?: number
  readonly durationTicks?: number
}): EnvironmentAction {
  const effects: EnvironmentEffect[] = [
    { op: 'changeStat', stat: 'energy', delta: params.energyRestore ?? 0.35 },
  ]
  if (params.focusRestore) effects.push({ op: 'changeStat', stat: 'focus', delta: params.focusRestore })
  if (params.moraleRestore) effects.push({ op: 'changeStat', stat: 'morale', delta: params.moraleRestore })
  return defineEnvironmentAction({
    id: params.id,
    name: params.name,
    description: `Recover stats at ${params.stationObjectId}`,
    kind: 'rest',
    targetObjectId: params.stationObjectId,
    cost: { energy: 0, durationTicks: params.durationTicks ?? 6 },
    prerequisites: {
      predicate: {
        op: 'all',
        children: [
          { op: 'objectActive', objectId: params.stationObjectId, value: true },
          { op: 'compareStat', stat: 'energy', cmp: 'lt', value: 1 },
        ],
      },
      requiresContact: true,
    },
    expectedEffects: effects,
    tags: ['recovery', 'rest'],
  })
}

export function buildWaitAction(id = 'wait', durationTicks = 6): EnvironmentAction {
  return defineEnvironmentAction({
    id,
    name: 'Wait',
    description: 'Wait for a window, moving obstacle, or partner readiness',
    kind: 'wait',
    v1Handler: 'wait',
    cost: { energy: 0, durationTicks },
    prerequisites: { requiresContact: false },
    tags: ['wait'],
  })
}

export function buildNavigateAction(id = 'walk', energy = 0.01): EnvironmentAction {
  return defineEnvironmentAction({
    id,
    name: 'Walk',
    description: 'Navigate toward a known location or objective',
    kind: 'navigate',
    v1Handler: 'move',
    cost: { energy, durationTicks: 1 },
    prerequisites: { requiresContact: false },
    tags: ['move'],
  })
}

export function buildRerouteAction(id = 'reroute', targetObjectId: string | null = null): EnvironmentAction {
  return defineEnvironmentAction({
    id,
    name: 'Reroute',
    description: 'Take an alternate passage or corridor around a blocked barrier',
    kind: 'reroute',
    v1Handler: 'move',
    targetObjectId,
    strategy: 'reroute',
    cost: { energy: 0.02, durationTicks: 2 },
    prerequisites: { requiresContact: false },
    tags: ['reroute', 'move'],
  })
}

export function buildRequestAssistanceAction(params: {
  readonly id?: string
  readonly targetObjectId: string
  readonly maxPartnerDistance?: number
}): EnvironmentAction {
  return defineEnvironmentAction({
    id: params.id ?? 'request_assistance',
    name: 'Request Assistance',
    description: `Request partner assistance for ${params.targetObjectId}`,
    kind: 'requestAssistance',
    v1Handler: 'wait',
    targetObjectId: params.targetObjectId,
    strategy: 'coop',
    cost: { energy: 0.005, durationTicks: 2, cooldownTicks: 6 },
    prerequisites: {
      requiresContact: false,
      requirePartnerNearby: true,
      maxPartnerDistance: params.maxPartnerDistance ?? 40,
    },
    tags: ['coop', 'assist'],
  })
}

export function projectActionToV1Definition(
  action: EnvironmentAction,
): import('@traitverse/schema/content').ActionDefinition {
  const effects = action.expectedEffects
    .filter((e): e is Extract<EnvironmentEffect, { readonly op: 'changeStat' | 'setObjectActive' }> =>
      e.op === 'changeStat' || e.op === 'setObjectActive')
    .slice(0, 16)
  return {
    id: action.id,
    name: action.name.slice(0, 80),
    handler: action.v1Handler,
    precondition: action.prerequisites.predicate,
    effects,
    durationTicks: action.cost.durationTicks,
    energyCost: action.cost.energy,
    interruptible: action.interruptible,
  }
}

export type { Predicate }
