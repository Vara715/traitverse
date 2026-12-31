import type { AgentId } from '@traitverse/schema/index'
import { clamp } from '../physics/movement'
import type { Point } from '../physics/movement'
import { byLexicalId, clonePoint, cloneWorldObject } from '../perception/authoritative'
import { buildRelayedInformation, findLatestClaimByMessageId, getInformationClaimsForAgent } from './exchange'
import type { InformationExchangeState } from './exchange'
import type {
  AcknowledgmentMessage,
  AllianceProposalMessage,
  ClueMessage,
  DeliveryProvenance,
  MessageId,
  MessageRejectionReason,
  MessageWorldView,
  MessagingConfig,
  MessagingState,
  OfferMessage,
  PendingRequestTracker,
  ProposalId,
  RequestMessage,
  SendSocialMessageInput,
  SocialMessage,
  SocialMessageType,
  SynchronizedPositionSpec,
} from './types'

const EPSILON = 1e-9
const MAX_TEXT_FIELD = 160

export function defaultMessagingConfig(overrides?: Partial<MessagingConfig>): MessagingConfig {
  const config: MessagingConfig = {
    maxRange: 20,
    requireLineOfSight: false,
    rangeByType: {},
    globalCooldownTicks: 2,
    pairCooldownTicks: 6,
    maxMessagesPerTickPerSender: 3,
    defaultTtlTicks: 30,
    maxTtlTicks: 240,
    deliveryLatencyTicks: 0,
    enforceRangeOnDelivery: true,
    maxClueHops: 2,
    maxClueAgeTicks: 240,
    maxPendingMessages: 128,
    maxInboxPerAgent: 64,
    maxMessageHistory: 256,
    ...overrides,
    ...(overrides?.rangeByType ? { rangeByType: { ...overrides.rangeByType } } : {}),
    perTypeCooldownTicks: {
      acknowledgment: 0,
      allianceProposal: 18,
      ...overrides?.perTypeCooldownTicks,
    },
  }
  validateMessagingConfig(config)
  return config
}

function assertNonNegativeInt(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 0) throw new RangeError(`${label} must be a non-negative integer`)
}

function assertPositiveInt(value: number, label: string): void {
  if (!Number.isInteger(value) || value <= 0) throw new RangeError(`${label} must be a positive integer`)
}

export function validateMessagingConfig(config: MessagingConfig): void {
  if (!Number.isFinite(config.maxRange) || config.maxRange < 0) {
    throw new RangeError('maxRange must be finite and >= 0')
  }
  for (const [type, range] of Object.entries(config.rangeByType)) {
    if (range !== undefined && (!Number.isFinite(range) || range < 0)) {
      throw new RangeError(`rangeByType.${type} must be finite and >= 0`)
    }
  }
  assertNonNegativeInt(config.globalCooldownTicks, 'globalCooldownTicks')
  assertNonNegativeInt(config.pairCooldownTicks, 'pairCooldownTicks')
  for (const [type, cd] of Object.entries(config.perTypeCooldownTicks)) {
    if (cd !== undefined) assertNonNegativeInt(cd, `perTypeCooldownTicks.${type}`)
  }
  assertPositiveInt(config.maxMessagesPerTickPerSender, 'maxMessagesPerTickPerSender')
  assertPositiveInt(config.defaultTtlTicks, 'defaultTtlTicks')
  assertPositiveInt(config.maxTtlTicks, 'maxTtlTicks')
  if (config.defaultTtlTicks > config.maxTtlTicks) {
    throw new RangeError('defaultTtlTicks must not exceed maxTtlTicks')
  }
  assertNonNegativeInt(config.deliveryLatencyTicks, 'deliveryLatencyTicks')
  assertNonNegativeInt(config.maxClueHops, 'maxClueHops')
  assertPositiveInt(config.maxClueAgeTicks, 'maxClueAgeTicks')
  assertPositiveInt(config.maxPendingMessages, 'maxPendingMessages')
  assertPositiveInt(config.maxInboxPerAgent, 'maxInboxPerAgent')
  assertPositiveInt(config.maxMessageHistory, 'maxMessageHistory')
}

export function createMessagingState(
  runId: MessagingState['runId'] = null,
  overrides?: Partial<MessagingConfig>,
): MessagingState {
  return {
    config: defaultMessagingConfig(overrides),
    runId,
    inTransit: [],
    inboxByAgent: new Map(),
    messageIndex: new Map(),
    history: [],
    rejectedHistory: [],
    pendingTrackers: new Map(),
    lastSentTickBySender: new Map(),
    lastSentTickByPairType: new Map(),
    sentCountThisTick: new Map(),
    nextMessageSeq: 1,
    lastTick: 0,
  }
}

function pairTypeKey(from: AgentId, to: AgentId, type: SocialMessageType): string {
  return `${from}->${to}:${type}`
}

function isFinitePoint(p: Point): boolean {
  return Number.isFinite(p.x) && Number.isFinite(p.y) && p.x >= 0 && p.y >= 0
}

function cloneSyncSpec(spec: SynchronizedPositionSpec): SynchronizedPositionSpec {
  const targetPositions: Record<AgentId, Point> = {}
  for (const [id, pt] of Object.entries(spec.targetPositions)) {
    targetPositions[id as AgentId] = clonePoint(pt)
  }
  return {
    targetPositions,
    toleranceRadius: spec.toleranceRadius,
    windowStartTick: spec.windowStartTick,
    expiresAtTick: spec.expiresAtTick,
    requiredHoldTicks: spec.requiredHoldTicks,
    ...(spec.allowReenter !== undefined ? { allowReenter: spec.allowReenter } : {}),
    ...(spec.objectiveId !== undefined ? { objectiveId: spec.objectiveId } : {}),
    ...(spec.label !== undefined ? { label: spec.label } : {}),
  }
}

function cloneProvenance(p: DeliveryProvenance): DeliveryProvenance {
  return {
    ...p,
    senderPosition: clonePoint(p.senderPosition),
    recipientPosition: clonePoint(p.recipientPosition),
  }
}

export function cloneSocialMessage(msg: SocialMessage): SocialMessage {
  const base = {
    id: msg.id,
    from: msg.from,
    to: msg.to,
    sentTick: msg.sentTick,
    ttlTicks: msg.ttlTicks,
    expiresAtTick: msg.expiresAtTick,
    provenance: cloneProvenance(msg.provenance),
    sourceActionId: msg.sourceActionId,
  }
  switch (msg.type) {
    case 'request':
      return {
        ...base,
        type: 'request',
        requestKind: msg.requestKind,
        targetObjectId: msg.targetObjectId,
        targetPosition: msg.targetPosition ? clonePoint(msg.targetPosition) : null,
        commitmentSpec: msg.commitmentSpec ? cloneSyncSpec(msg.commitmentSpec) : null,
        note: msg.note,
      }
    case 'offer':
      return {
        ...base,
        type: 'offer',
        offerKind: msg.offerKind,
        targetObjectId: msg.targetObjectId,
        targetPosition: msg.targetPosition ? clonePoint(msg.targetPosition) : null,
        commitmentSpec: msg.commitmentSpec ? cloneSyncSpec(msg.commitmentSpec) : null,
        note: msg.note,
      }
    case 'clue':
      return {
        ...base,
        type: 'clue',
        ...(msg.relayChain ? { relayChain: [...msg.relayChain] } : {}),
        clue: {
          subject: msg.clue.subject,
          position: clonePoint(msg.clue.position),
          observedTick: msg.clue.observedTick,
          confidence: msg.clue.confidence,
          source: msg.clue.source,
          originAgentId: msg.clue.originAgentId,
          hops: msg.clue.hops,
          ...(msg.clue.object !== undefined ? { object: cloneWorldObject(msg.clue.object) } : {}),
        },
      }
    case 'acknowledgment':
      return {
        ...base,
        type: 'acknowledgment',
        inReplyTo: msg.inReplyTo,
        status: msg.status,
        reason: msg.reason,
        proposalId: msg.proposalId,
        commitmentId: msg.commitmentId,
      }
    case 'allianceProposal':
      return {
        ...base,
        type: 'allianceProposal',
        proposalId: msg.proposalId,
        scope: msg.scope,
        objectiveId: msg.objectiveId,
        commitmentSpec: msg.commitmentSpec ? cloneSyncSpec(msg.commitmentSpec) : null,
        expectedCooperationGain: msg.expectedCooperationGain,
        expectedCost: msg.expectedCost,
        terms: msg.terms,
      }
  }
}

export function isValidSyncSpec(spec: SynchronizedPositionSpec, currentTick: number): boolean {
  const entries = Object.entries(spec.targetPositions)
  if (entries.length < 2) return false
  for (const [, pt] of entries) {
    if (!isFinitePoint(pt)) return false
  }
  if (!Number.isFinite(spec.toleranceRadius) || spec.toleranceRadius <= 0) return false
  if (!Number.isInteger(spec.requiredHoldTicks) || spec.requiredHoldTicks <= 0) return false
  if (!Number.isInteger(spec.windowStartTick) || spec.windowStartTick < 0) return false
  if (!Number.isInteger(spec.expiresAtTick) || spec.expiresAtTick <= currentTick) return false
  if (spec.windowStartTick > spec.expiresAtTick) return false
  return true
}

function effectiveMaxRange(config: MessagingConfig, type: SocialMessageType): number {
  return config.rangeByType[type] ?? config.maxRange
}

function effectivePairCooldown(config: MessagingConfig, type: SocialMessageType): number {
  const typeCd = config.perTypeCooldownTicks[type]
  if (typeCd !== undefined) return typeCd
  return config.pairCooldownTicks
}

function recordRejection(state: MessagingState, provenance: DeliveryProvenance): void {
  state.rejectedHistory.push(cloneProvenance(provenance))
  if (state.rejectedHistory.length > state.config.maxMessageHistory) {
    state.rejectedHistory.splice(0, state.rejectedHistory.length - state.config.maxMessageHistory)
  }
}

function pruneMessageIndex(state: MessagingState): void {
  const maxIndex = Math.max(state.config.maxMessageHistory * 2, 128)
  if (state.messageIndex.size <= maxIndex) return
  const historyIds = new Set(state.history.map(m => m.id))
  const candidates = [...state.messageIndex.values()]
    .filter(m => !historyIds.has(m.id) && !state.pendingTrackers.has(m.id))
    .sort((a, b) => a.sentTick - b.sentTick || byLexicalId(a.id, b.id))
  let overflow = state.messageIndex.size - maxIndex
  for (const old of candidates) {
    if (overflow <= 0) break
    state.messageIndex.delete(old.id)
    overflow -= 1
  }
}

function recordMessageInHistory(state: MessagingState, message: SocialMessage): void {
  state.messageIndex.set(message.id, message)
  state.history.push(message)
  if (state.history.length > state.config.maxMessageHistory) {
    const evicted = state.history.splice(0, state.history.length - state.config.maxMessageHistory)
    for (const old of evicted) {
      if (!state.pendingTrackers.has(old.id) && old.type !== 'allianceProposal') {
        state.messageIndex.delete(old.id)
      }
    }
  }
  pruneMessageIndex(state)
}

function updateStoredMessage(state: MessagingState, updated: SocialMessage): void {
  state.messageIndex.set(updated.id, updated)
  const historyIndex = state.history.findIndex(m => m.id === updated.id)
  if (historyIndex >= 0) state.history[historyIndex] = updated
}

function pushToInbox(state: MessagingState, recipientId: AgentId, message: SocialMessage): void {
  if (message.type === 'acknowledgment') {
    const tracker = state.pendingTrackers.get(message.inReplyTo)
    if (tracker?.status === 'pending' && (message.provenance.deliveredTick ?? Infinity) < tracker.expiresAtTick) {
      tracker.status = message.status === 'expired' ? 'expired' : 'acknowledged'
    }
  }
  let inbox = state.inboxByAgent.get(recipientId)
  if (!inbox) {
    inbox = []
    state.inboxByAgent.set(recipientId, inbox)
  }
  inbox.push(message)
  if (inbox.length > state.config.maxInboxPerAgent) {
    inbox.splice(0, inbox.length - state.config.maxInboxPerAgent)
  }
}

export interface MessageCooldownStatus {
  readonly blocked: boolean
  readonly readyAtTick: number
  readonly reason: 'global' | 'pairType' | 'rateLimit' | null
}

export function getMessageCooldownStatus(
  state: MessagingState,
  from: AgentId,
  to: AgentId,
  type: SocialMessageType,
  tick: number,
): MessageCooldownStatus {
  const lastGlobal = state.lastSentTickBySender.get(from)
  const globalReady =
    lastGlobal !== undefined && type !== 'acknowledgment'
      ? lastGlobal + state.config.globalCooldownTicks
      : 0
  const lastPair = state.lastSentTickByPairType.get(pairTypeKey(from, to, type))
  const pairCd = effectivePairCooldown(state.config, type)
  const pairReady = lastPair !== undefined ? lastPair + pairCd : 0
  const countEntry = state.sentCountThisTick.get(from)
  const rateReady =
    countEntry !== undefined && countEntry.tick === tick && countEntry.count >= state.config.maxMessagesPerTickPerSender
      ? tick + 1
      : 0
  const readyAtTick = Math.max(globalReady, pairReady, rateReady)
  if (readyAtTick <= tick) return { blocked: false, readyAtTick: tick, reason: null }
  if (rateReady === readyAtTick) return { blocked: true, readyAtTick, reason: 'rateLimit' }
  if (pairReady === readyAtTick) return { blocked: true, readyAtTick, reason: 'pairType' }
  return { blocked: true, readyAtTick, reason: 'global' }
}

export type EnqueueMessageResult =
  | {
      readonly ok: true
      readonly message: SocialMessage
      readonly deliveredImmediately: boolean
    }
  | {
      readonly ok: false
      readonly reason: MessageRejectionReason
      readonly provenance: DeliveryProvenance
    }

export function sendMessage(
  state: MessagingState,
  input: SendSocialMessageInput,
  tick: number,
  worldView: MessageWorldView,
  options?: {
    readonly cooperationAllowed?: boolean | undefined
    readonly allocatedProposalId?: ProposalId | undefined
    readonly informationExchange?: InformationExchangeState | undefined
    readonly bypassCooldown?: boolean | undefined
  },
): EnqueueMessageResult {
  if (!Number.isInteger(tick) || tick < 0) {
    throw new RangeError('Message tick must be a non-negative integer')
  }
  const { config } = state
  const maxRange = effectiveMaxRange(config, input.type)
  const senderPosRaw = worldView.positions.get(input.from)
  const recipientPosRaw = worldView.positions.get(input.to)
  const senderPos: Point = senderPosRaw ? clonePoint(senderPosRaw) : { x: 0, y: 0 }
  const recipientPos: Point = recipientPosRaw ? clonePoint(recipientPosRaw) : { x: 0, y: 0 }
  const distanceAtSend =
    senderPosRaw && recipientPosRaw ? Math.hypot(recipientPos.x - senderPos.x, recipientPos.y - senderPos.y) : Infinity
  const rawTtl = input.ttlTicks ?? config.defaultTtlTicks
  const ttlTicks = Number.isInteger(rawTtl) && rawTtl > 0 ? Math.min(rawTtl, config.maxTtlTicks) : 0
  const expiresAtTick = tick + ttlTicks
  const messageId: MessageId = `msg:${tick}:${state.nextMessageSeq++}`
  const isRelay = input.type === 'clue' && (input.clue.hops > 0 || input.clue.originAgentId !== input.from)
  const originAgentId: AgentId = input.type === 'clue' ? input.clue.originAgentId : input.from
  const hops = input.type === 'clue' ? input.clue.hops : 0
  let relayChain: readonly AgentId[] | undefined
  let forwardedFromMessageId: MessageId | null =
    input.type === 'clue' ? (input.forwardedFromMessageId ?? null) : null

  const buildProvenance = (
    status: DeliveryProvenance['status'],
    rejectionReason: MessageRejectionReason | null,
    deliveredTick: number | null,
    lineOfSightClear: boolean | null,
  ): DeliveryProvenance => ({
    messageId,
    runId: state.runId,
    channel: isRelay ? 'relay' : 'direct',
    sentTick: tick,
    deliveredTick,
    expiresAtTick,
    distanceAtSend: Number.isFinite(distanceAtSend) ? distanceAtSend : 0,
    maxRange,
    lineOfSightClear,
    senderPosition: senderPos,
    recipientPosition: recipientPos,
    originAgentId,
    hops,
    forwardedFromMessageId,
    latencyTicks: config.deliveryLatencyTicks,
    status,
    rejectionReason,
  })

  const reject = (reason: MessageRejectionReason, lineOfSightClear: boolean | null = null): EnqueueMessageResult => {
    const provenance = buildProvenance('rejected', reason, null, lineOfSightClear)
    recordRejection(state, provenance)
    return { ok: false, reason, provenance }
  }

  if (input.from === input.to) return reject('selfTarget')
  if (!senderPosRaw) return reject('unknownSender')
  if (!recipientPosRaw) return reject('unknownRecipient')
  if (!worldView.activeAgents.has(input.from)) return reject('inactiveSender')
  if (!worldView.activeAgents.has(input.to)) return reject('inactiveRecipient')
  if (!isFinitePoint(senderPos) || !isFinitePoint(recipientPos)) return reject('invalidPosition')
  if (ttlTicks <= 0 || config.deliveryLatencyTicks >= ttlTicks) return reject('expiredAtSend')
  if (input.type === 'allianceProposal' && options?.cooperationAllowed === false) {
    return reject('cooperationDisabled')
  }

  if (!options?.bypassCooldown) {
    const cd = getMessageCooldownStatus(state, input.from, input.to, input.type, tick)
    if (cd.blocked) {
      return reject(cd.reason === 'rateLimit' ? 'rateLimited' : 'cooldown')
    }
  }

  if (distanceAtSend > maxRange + EPSILON) return reject('outOfRange')

  let lineOfSightClear: boolean | null = null
  if (worldView.isLineOfSightClear) {
    lineOfSightClear = worldView.isLineOfSightClear(senderPos, recipientPos)
    if (config.requireLineOfSight && !lineOfSightClear) {
      return reject('occluded', false)
    }
  }

  if (config.deliveryLatencyTicks > 0 && state.inTransit.length >= config.maxPendingMessages) {
    return reject('queueFull', lineOfSightClear)
  }

  if (input.type === 'clue') {
    const { clue } = input
    if (clue.originAgentId === input.to) return reject('invalidMessage', lineOfSightClear)
    if (!Number.isInteger(clue.observedTick) || clue.observedTick < 0 || clue.observedTick > tick) {
      return reject('invalidMessage', lineOfSightClear)
    }
    if (tick - clue.observedTick > config.maxClueAgeTicks) {
      return reject('staleClue', lineOfSightClear)
    }
    if (!Number.isInteger(clue.hops) || clue.hops < 0 || clue.hops > config.maxClueHops) {
      return reject('maxHopsExceeded', lineOfSightClear)
    }
    if ((clue.hops === 0) !== (clue.originAgentId === input.from) ||
        (clue.hops === 0) !== (clue.source === 'sight') || (clue.hops === 0 && forwardedFromMessageId)) {
      return reject('invalidMessage', lineOfSightClear)
    }
    if (!isFinitePoint(clue.position) || !Number.isFinite(clue.confidence) || clue.confidence <= 0 || clue.confidence > 1) {
      return reject('invalidMessage', lineOfSightClear)
    }
    const exchange = options?.informationExchange
    if (exchange && clue.hops > 0) {
      const prior = forwardedFromMessageId
        ? findLatestClaimByMessageId(exchange, forwardedFromMessageId)
        : getInformationClaimsForAgent(exchange, input.from, { subject: clue.subject }).find(claim =>
            claim.originAgentId === clue.originAgentId && claim.observedTick === clue.observedTick &&
            claim.hops + 1 === clue.hops && claim.receivedTick <= tick)
      if (!prior || prior.receivedTick > tick || prior.originAgentId !== clue.originAgentId ||
          prior.subject !== clue.subject || prior.observedTick !== clue.observedTick || prior.hops + 1 !== clue.hops ||
          prior.reportedPosition.x !== clue.position.x || prior.reportedPosition.y !== clue.position.y ||
          clue.confidence > prior.rawConfidence + EPSILON) return reject('invalidMessage', lineOfSightClear)
      const relay = buildRelayedInformation(prior, input.from, exchange.config.maxHops, { nextRecipientId: input.to })
      if (!relay.ok) return reject('invalidMessage', lineOfSightClear)
      relayChain = relay.draft.relayChain
      forwardedFromMessageId = prior.messageId
    }
  } else if (input.type === 'acknowledgment') {
    const targetMsg = state.messageIndex.get(input.inReplyTo)
    if (!targetMsg || targetMsg.provenance.status !== 'delivered' ||
        ((targetMsg.type === 'request' || targetMsg.type === 'offer') && tick >= targetMsg.expiresAtTick)) {
      return reject('invalidReplyTarget', lineOfSightClear)
    }
    const directMatch = targetMsg.to === input.from && targetMsg.from === input.to
    const departureMatch =
      input.status === 'departed' &&
      ((targetMsg.from === input.from && targetMsg.to === input.to) || directMatch)
    if (!directMatch && !departureMatch) {
      return reject('invalidReplyTarget', lineOfSightClear)
    }
  } else if (input.type === 'allianceProposal') {
    if (input.commitmentSpec && !isValidSyncSpec(input.commitmentSpec, tick)) {
      return reject('invalidMessage', lineOfSightClear)
    }
  } else if (input.commitmentSpec && !isValidSyncSpec(input.commitmentSpec, tick)) {
    return reject('invalidMessage', lineOfSightClear)
  }

  const deliveredImmediately = config.deliveryLatencyTicks === 0
  const provenance = buildProvenance(
    deliveredImmediately ? 'delivered' : 'pending',
    null,
    deliveredImmediately ? tick : null,
    lineOfSightClear,
  )

  const base = {
    id: messageId,
    from: input.from,
    to: input.to,
    sentTick: tick,
    ttlTicks,
    expiresAtTick,
    provenance,
    sourceActionId: input.sourceActionId ?? null,
  }

  let message: SocialMessage
  switch (input.type) {
    case 'request': {
      const msg: RequestMessage = {
        ...base,
        type: 'request',
        requestKind: input.requestKind,
        targetObjectId: input.targetObjectId ?? null,
        targetPosition: input.targetPosition ? clonePoint(input.targetPosition) : null,
        commitmentSpec: input.commitmentSpec ? cloneSyncSpec(input.commitmentSpec) : null,
        note: input.note ? input.note.slice(0, MAX_TEXT_FIELD) : null,
      }
      message = msg
      break
    }
    case 'offer': {
      const msg: OfferMessage = {
        ...base,
        type: 'offer',
        offerKind: input.offerKind,
        targetObjectId: input.targetObjectId ?? null,
        targetPosition: input.targetPosition ? clonePoint(input.targetPosition) : null,
        commitmentSpec: input.commitmentSpec ? cloneSyncSpec(input.commitmentSpec) : null,
        note: input.note ? input.note.slice(0, MAX_TEXT_FIELD) : null,
      }
      message = msg
      break
    }
    case 'clue': {
      const msg: ClueMessage = {
        ...base,
        type: 'clue',
        ...(relayChain ? { relayChain } : {}),
        clue: {
          subject: input.clue.subject,
          position: clonePoint(input.clue.position),
          observedTick: input.clue.observedTick,
          confidence: clamp(input.clue.confidence, 0, 1),
          source: input.clue.source,
          originAgentId: input.clue.originAgentId,
          hops: input.clue.hops,
          ...(input.clue.object !== undefined ? { object: cloneWorldObject(input.clue.object) } : {}),
        },
      }
      message = msg
      break
    }
    case 'acknowledgment': {
      const msg: AcknowledgmentMessage = {
        ...base,
        type: 'acknowledgment',
        inReplyTo: input.inReplyTo,
        status: input.status,
        reason: input.reason ? input.reason.slice(0, MAX_TEXT_FIELD) : null,
        proposalId: input.proposalId ?? null,
        commitmentId: input.commitmentId ?? null,
      }
      message = msg
      break
    }
    case 'allianceProposal': {
      const proposalId: ProposalId = input.proposalId ?? options?.allocatedProposalId ?? `prop:${tick}:${messageId.slice(4)}`
      const msg: AllianceProposalMessage = {
        ...base,
        type: 'allianceProposal',
        proposalId,
        scope: input.scope,
        objectiveId: input.objectiveId ?? null,
        commitmentSpec: input.commitmentSpec ? cloneSyncSpec(input.commitmentSpec) : null,
        expectedCooperationGain: clamp(input.expectedCooperationGain ?? 0.5, 0, 1),
        expectedCost: clamp(input.expectedCost ?? 0.15, 0, 1),
        terms: input.terms ? input.terms.slice(0, MAX_TEXT_FIELD) : null,
      }
      message = msg
      break
    }
  }

  // Update cooldown & rate-limit trackers strictly on accepted sends.
  if (input.type !== 'acknowledgment') {
    state.lastSentTickBySender.set(input.from, tick)
  }
  state.lastSentTickByPairType.set(pairTypeKey(input.from, input.to, input.type), tick)
  const prevCount = state.sentCountThisTick.get(input.from)
  if (prevCount && prevCount.tick === tick) prevCount.count += 1
  else state.sentCountThisTick.set(input.from, { tick, count: 1 })

  if (message.type === 'request' || message.type === 'offer') {
    state.pendingTrackers.set(message.id, {
      messageId: message.id,
      from: message.from,
      to: message.to,
      type: message.type,
      sentTick: tick,
      expiresAtTick,
      status: 'pending',
    })
  }

  recordMessageInHistory(state, message)
  if (deliveredImmediately) {
    pushToInbox(state, message.to, message)
  } else {
    state.inTransit.push(message)
  }
  if (tick > state.lastTick) state.lastTick = tick

  return {
    ok: true,
    message: cloneSocialMessage(message),
    deliveredImmediately,
  }
}

export interface AdvanceMessagesResult {
  readonly delivered: SocialMessage[]
  readonly rejected: { messageId: MessageId; from: AgentId; to: AgentId; type: SocialMessageType; provenance: DeliveryProvenance }[]
  readonly expired: { messageId: MessageId; from: AgentId; to: AgentId; type: SocialMessageType }[]
  readonly expiredTrackers: PendingRequestTracker[]
}

/**
 * Deliver ready in-transit messages, enforce delivery-time range/active checks,
 * expire overdue messages, and expire unanswered request/offer trackers.
 */
export function advanceMessages(
  state: MessagingState,
  tick: number,
  worldView: MessageWorldView,
): AdvanceMessagesResult {
  const delivered: SocialMessage[] = []
  const rejected: AdvanceMessagesResult['rejected'] = []
  const expired: AdvanceMessagesResult['expired'] = []
  const remaining: SocialMessage[] = []

  for (const msg of state.inTransit) {
    if (tick >= msg.expiresAtTick) {
      const updated: SocialMessage = {
        ...msg,
        provenance: { ...msg.provenance, status: 'expired', rejectionReason: null },
      }
      updateStoredMessage(state, updated)
      expired.push({ messageId: updated.id, from: updated.from, to: updated.to, type: updated.type })
      continue
    }
    const deliverAt = msg.sentTick + msg.provenance.latencyTicks
    if (tick < deliverAt) {
      remaining.push(msg)
      continue
    }
    const rejectInTransit = (
      reason: MessageRejectionReason,
      lineOfSightClear: boolean | null = msg.provenance.lineOfSightClear,
    ): void => {
      const prov: DeliveryProvenance = {
        ...msg.provenance,
        status: 'rejected',
        rejectionReason: reason,
        lineOfSightClear,
      }
      const updated: SocialMessage = { ...msg, provenance: prov }
      updateStoredMessage(state, updated)
      recordRejection(state, prov)
      rejected.push({ messageId: msg.id, from: msg.from, to: msg.to, type: msg.type, provenance: cloneProvenance(prov) })
    }
    if (!worldView.activeAgents.has(msg.to)) {
      rejectInTransit('inactiveRecipient')
      continue
    }
    if (!worldView.activeAgents.has(msg.from)) {
      rejectInTransit('inactiveSender')
      continue
    }
    const senderPos = worldView.positions.get(msg.from)
    const recipientPos = worldView.positions.get(msg.to)
    if (state.config.enforceRangeOnDelivery) {
      if (!senderPos || !recipientPos || Math.hypot(recipientPos.x - senderPos.x, recipientPos.y - senderPos.y) > msg.provenance.maxRange + EPSILON) {
        rejectInTransit('recipientLostRange')
        continue
      }
    }
    let deliveryLineOfSight = msg.provenance.lineOfSightClear
    if (state.config.requireLineOfSight && worldView.isLineOfSightClear && senderPos && recipientPos) {
      deliveryLineOfSight = worldView.isLineOfSightClear(senderPos, recipientPos)
      if (!deliveryLineOfSight) {
        rejectInTransit('occluded', false)
        continue
      }
    }
    const updated: SocialMessage = {
      ...msg,
      provenance: {
        ...msg.provenance,
        lineOfSightClear: deliveryLineOfSight,
        deliveredTick: tick,
        status: 'delivered',
        rejectionReason: null,
      },
    }
    updateStoredMessage(state, updated)
    pushToInbox(state, updated.to, updated)
    delivered.push(cloneSocialMessage(updated))
  }
  state.inTransit.length = 0
  state.inTransit.push(...remaining)

  const expiredTrackers: PendingRequestTracker[] = []
  for (const [id, tracker] of state.pendingTrackers.entries()) {
    if (tracker.status === 'pending' && tick >= tracker.expiresAtTick) {
      tracker.status = 'expired'
      expiredTrackers.push({ ...tracker })
      expired.push({ messageId: tracker.messageId, from: tracker.from, to: tracker.to, type: tracker.type })
    }
    if (tracker.status !== 'pending' && tick >= tracker.expiresAtTick) {
      state.pendingTrackers.delete(id)
    }
  }

  // Prune expired unread messages from inboxes.
  for (const [agentId, inbox] of state.inboxByAgent.entries()) {
    const kept = inbox.filter(m => tick < m.expiresAtTick)
    if (kept.length !== inbox.length) state.inboxByAgent.set(agentId, kept)
  }

  if (tick > state.lastTick) state.lastTick = tick
  return { delivered, rejected, expired, expiredTrackers }
}

export function getInbox(state: MessagingState, agentId: AgentId, tick: number): SocialMessage[] {
  const inbox = state.inboxByAgent.get(agentId)
  if (!inbox) return []
  return inbox
    .filter(m => tick < m.expiresAtTick)
    .map(cloneSocialMessage)
}

export function drainInbox(state: MessagingState, agentId: AgentId, tick: number): SocialMessage[] {
  const inbox = state.inboxByAgent.get(agentId)
  if (!inbox) return []
  const result = inbox.filter(m => tick < m.expiresAtTick).map(cloneSocialMessage)
  inbox.length = 0
  return result
}

export function serializeMessagingState(state: MessagingState) {
  const inboxByAgent = [...state.inboxByAgent.entries()]
    .sort((a, b) => byLexicalId(a[0], b[0]))
    .map(([agentId, messages]) => ({ agentId, messages: messages.map(cloneSocialMessage) }))
  const messageIndex = [...state.messageIndex.values()]
    .sort((a, b) => byLexicalId(a.id, b.id))
    .map(cloneSocialMessage)
  const pendingTrackers = [...state.pendingTrackers.values()]
    .sort((a, b) => byLexicalId(a.messageId, b.messageId))
    .map(t => ({ ...t }))
  const lastSentTickBySender = [...state.lastSentTickBySender.entries()]
    .sort((a, b) => byLexicalId(a[0], b[0]))
    .map(([agentId, tick]) => ({ agentId, tick }))
  const lastSentTickByPairType = [...state.lastSentTickByPairType.entries()]
    .sort((a, b) => byLexicalId(a[0], b[0]))
    .map(([key, tick]) => ({ key, tick }))
  const sentCountThisTick = [...state.sentCountThisTick.entries()]
    .sort((a, b) => byLexicalId(a[0], b[0]))
    .map(([agentId, entry]) => ({ agentId, tick: entry.tick, count: entry.count }))
  return {
    config: {
      ...state.config,
      rangeByType: { ...state.config.rangeByType },
      perTypeCooldownTicks: { ...state.config.perTypeCooldownTicks },
    },
    runId: state.runId,
    inTransit: state.inTransit.map(cloneSocialMessage),
    inboxByAgent,
    messageIndex,
    history: state.history.map(cloneSocialMessage),
    rejectedHistory: state.rejectedHistory.map(cloneProvenance),
    pendingTrackers,
    lastSentTickBySender,
    lastSentTickByPairType,
    sentCountThisTick,
    nextMessageSeq: state.nextMessageSeq,
    lastTick: state.lastTick,
  }
}

export function restoreMessagingState(data: ReturnType<typeof serializeMessagingState>): MessagingState {
  const inboxByAgent = new Map<AgentId, SocialMessage[]>()
  for (const entry of data.inboxByAgent) {
    inboxByAgent.set(entry.agentId, entry.messages.map(cloneSocialMessage))
  }
  const messageIndex = new Map<MessageId, SocialMessage>()
  for (const msg of data.messageIndex) {
    messageIndex.set(msg.id, cloneSocialMessage(msg))
  }
  const pendingTrackers = new Map<MessageId, PendingRequestTracker>()
  for (const tracker of data.pendingTrackers) {
    pendingTrackers.set(tracker.messageId, { ...tracker })
  }
  const lastSentTickBySender = new Map<AgentId, number>()
  for (const item of data.lastSentTickBySender) {
    lastSentTickBySender.set(item.agentId, item.tick)
  }
  const lastSentTickByPairType = new Map<string, number>()
  for (const item of data.lastSentTickByPairType) {
    lastSentTickByPairType.set(item.key, item.tick)
  }
  const sentCountThisTick = new Map<AgentId, { tick: number; count: number }>()
  for (const item of data.sentCountThisTick) {
    sentCountThisTick.set(item.agentId, { tick: item.tick, count: item.count })
  }
  return {
    config: defaultMessagingConfig(data.config),
    runId: data.runId,
    inTransit: data.inTransit.map(cloneSocialMessage),
    inboxByAgent,
    messageIndex,
    history: data.history.map(cloneSocialMessage),
    rejectedHistory: data.rejectedHistory.map(cloneProvenance),
    pendingTrackers,
    lastSentTickBySender,
    lastSentTickByPairType,
    sentCountThisTick,
    nextMessageSeq: data.nextMessageSeq,
    lastTick: data.lastTick,
  }
}
