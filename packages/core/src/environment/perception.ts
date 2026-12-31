import { ENVIRONMENT_LIMITS } from '@traitverse/schema/environment/index'
import type { ItemQuantity, ToolKind } from '@traitverse/schema/environment/index'
import type { AgentId } from '@traitverse/schema/shared'
import { getActionsForObject } from '../actions/environment/registry'
import { overlapsObject } from '../interactions/geometry'
import { evaluateCoopSwitchOccupancy, areSupportsActive, getPeriodicWindowStatus, isPeriodicWindowOpen, isRecordOccluding, isRecordSolid, toV1WorldObject } from '../objects/registry'
import type { WindowStatus } from '../objects/types'
import { defaultSensorConfig, headingFromVelocity, perceiveWorld } from '../perception/sensor'
import type { PerceptionFrame, SensorConfig } from '../perception/types'
import { distanceToRect } from '../physics/movement'
import type {
  EnvironmentPerceptionFact,
  EnvironmentPerceptionFrame,
  EnvironmentRuntimeState,
} from './types'

export interface PerceiveEnvironmentOptions {
  readonly onSight?: (frame: PerceptionFrame) => void
  readonly sensor?: Partial<SensorConfig>
  readonly maxFacts?: number
}

/**
 * Compute perception facts strictly bounded by range, FOV, and occlusion via
 * the existing `perceiveWorld` sensor sweep. Never leaks unperceived objects or
 * hidden authoritative states behind closed walls/gates/passages.
 */
export function perceiveEnvironment(
  state: EnvironmentRuntimeState,
  observerId: AgentId,
  options: PerceiveEnvironmentOptions = {},
): EnvironmentPerceptionFrame {
  const observer = state.agents.get(observerId)
  if (!observer) throw new RangeError(`Unknown observer '${observerId}'`)

  const baseSensor = defaultSensorConfig(observer.radius)
  const sensor: SensorConfig = { ...baseSensor, ...options.sensor }
  const heading = headingFromVelocity(observer.velocity)

  // Map occluding objects to V1 'wall' so perceiveWorld applies identical occlusion rules
  // for solid barriers, moving obstacles, and closed temporary passages.
  const projectedObjects = [...state.objects.records.values()]
    .sort((a, b) => (a.object.id < b.object.id ? -1 : 1))
    .map(rec => {
      const v1 = toV1WorldObject(rec)
      if (isRecordOccluding(rec)) return { ...v1, kind: 'wall' as const, active: true }
      if (rec.object.mechanic?.kind === 'temporaryPassage' && rec.passage?.open) {
        return { ...v1, active: false }
      }
      return v1
    })

  const frame = perceiveWorld(
    { id: observer.id, position: observer.position, radius: observer.radius, heading },
    {
      width: state.objects.width,
      height: state.objects.height,
      objects: projectedObjects,
      agents: [...state.agents.values()].filter(a => a.status === 'active').map(a => ({
        id: a.id,
        position: a.position,
        radius: a.radius,
      })),
    },
    state.tick,
    sensor,
  )

  options.onSight?.(frame)
  const maxFacts = Math.min(ENVIRONMENT_LIMITS.perceptionFacts, options.maxFacts ?? ENVIRONMENT_LIMITS.perceptionFacts)
  const facts: EnvironmentPerceptionFact[] = []

  const sortedSeen = [...frame.objects].sort((a, b) => a.distance - b.distance || (a.object.id < b.object.id ? -1 : 1))
  for (const seen of sortedSeen) {
    if (facts.length >= maxFacts) break
    const rec = state.objects.records.get(seen.object.id)
    if (!rec) continue
    const obj = rec.object
    const m = obj.mechanic
    const dist = distanceToRect(observer.position, { id: obj.id, kind: obj.v1Kind, position: obj.position, width: obj.width, height: obj.height, active: obj.active, actionIds: [] })
    const inContact = overlapsObject(observer.position, observer.radius + 1e-9, obj)

    let window: WindowStatus | null = null
    if (m?.kind === 'temporaryPassage' && m.window) {
      window = getPeriodicWindowStatus(m.window, state.tick)
    } else if (m?.kind === 'temporaryPassage' && rec.passage?.open && rec.passage.closesAtTick !== null) {
      window = {
        isOpen: true,
        remainingOpenTicks: Math.max(0, rec.passage.closesAtTick - state.tick),
        nextOpenTick: state.tick,
      }
    } else if (m?.kind === 'timedOpportunity' && m.window) {
      window = getPeriodicWindowStatus(m.window, state.tick)
    }

    let obstacle: EnvironmentPerceptionFact['obstacle'] = null
    if (m?.kind === 'movingObstacle' && rec.obstaclePose) {
      const clearWin = m.safeCrossingWindows[0] ? getPeriodicWindowStatus(m.safeCrossingWindows[0], state.tick) : null
      obstacle = {
        position: { ...rec.obstaclePose.position },
        velocity: { ...rec.obstaclePose.velocity },
        paused: rec.obstaclePose.paused,
        estimatedClearTicks: clearWin ? (clearWin.isOpen ? 0 : clearWin.nextOpenTick !== null ? clearWin.nextOpenTick - state.tick : null) : null,
      }
    }

    const occupancy = rec.coop ? evaluateCoopSwitchOccupancy(rec, state.objects, [...state.agents.values()]) : null
    const availableActionIds = getActionsForObject(state.actions, obj.id, obj.actionIds).map(a => a.id)
    facts.push({
      objectId: obj.id,
      kind: obj.kind,
      position: { ...obj.position },
      distance: dist,
      confidence: seen.observation.confidence,
      active: obj.mechanic?.kind === 'temporaryPassage' ? isRecordSolid(rec) : obj.active,
      solid: isRecordSolid(rec),
      inContact,
      expiresAtTick: obj.expiresAtTick,
      window,
      obstacle,
      barrier: m?.kind === 'barrier'
        ? {
            solutionCount: m.solutions.length,
            strategies: m.solutions.map(s => s.strategy),
            allowReroute: m.allowReroute,
          }
        : null,
      pickup: m?.kind === 'pickup' && rec.pickup
        ? { itemId: m.itemId, remainingQuantity: rec.pickup.remainingQuantity }
        : null,
      exchange: m?.kind === 'exchange' && rec.exchange
        ? {
            availableOfferIds: m.offers
              .filter(offer => {
                const stock = rec.exchange!.remainingStockByOfferId[offer.id]
                const cd = rec.exchange!.cooldownUntilByOfferId[offer.id] ?? 0
                return (
                  (stock === null || stock === undefined || stock > 0) &&
                  cd <= state.tick &&
                  (offer.expiresAtTick === null || state.tick < offer.expiresAtTick) &&
                  (!offer.window || isPeriodicWindowOpen(offer.window, state.tick))
                )
              })
              .map(offer => offer.id),
          }
        : null,
      puzzle: m?.kind === 'puzzle' && rec.puzzle
        ? {
            completedSteps: [...rec.puzzle.completedStepIds],
            totalSteps: m.steps.length,
            solved: rec.puzzle.solved,
          }
        : null,
      coop: m?.kind === 'coopSwitch' && rec.coop && occupancy
        ? {
            requiredAgents: m.requiredAgents,
            occupiedPlates: occupancy.occupiedPlates,
            holders: occupancy.activeHolderIds,
            satisfied: occupancy.satisfied,
            active: rec.coop.active,
            teamMode: m.teamMode,
          }
        : null,
      opportunity: m?.kind === 'timedOpportunity' && rec.opportunity
        ? {
            state: rec.opportunity.expired
              ? 'expired'
              : rec.opportunity.claimCount >= m.maxClaims
                ? 'exhausted'
                : state.tick < m.startsAtTick
                  ? 'upcoming'
                  : 'open',
            startsAtTick: m.startsAtTick,
            endsAtTick: m.endsAtTick,
            remainingClaims: Math.max(0, m.maxClaims - rec.opportunity.claimCount),
          }
        : null,
      construction: m?.kind === 'constructionSite' && rec.construction
        ? {
            siteType: m.siteType,
            completedStages: [...rec.construction.completedStageIds],
            totalStages: m.stages.length,
            completed: rec.construction.completed,
            supportsOk: areSupportsActive(state.objects, m.requiredSupportIds).ok,
          }
        : null,
      clue: m?.kind === 'clue'
        ? { clueId: m.clueId, discovered: observer.clues.has(m.clueId) }
        : null,
      rest: m?.kind === 'rest' && rec.rest
        ? {
            energyRestore: m.energyRestore,
            cooldownUntilTick: rec.rest.cooldownUntilTick,
            usesRemaining: m.maxUses === null ? null : Math.max(0, m.maxUses - rec.rest.usesTaken),
          }
        : null,
      availableActionIds,
    })
  }

  // Own inventory summary (always known to self).
  const itemTotals = new Map<string, number>()
  const ownToolDurability: Partial<Record<ToolKind, number>> = {}
  for (const entry of observer.inventory.entries) {
    if (entry.expiresAtTick !== null && state.tick >= entry.expiresAtTick) continue
    itemTotals.set(entry.itemId, (itemTotals.get(entry.itemId) ?? 0) + entry.quantity)
    const def = state.items.get(entry.itemId)
    if (def?.toolKind && entry.durability !== null) {
      ownToolDurability[def.toolKind] = Math.max(ownToolDurability[def.toolKind] ?? 0, entry.durability)
    }
  }
  const ownItems: ItemQuantity[] = [...itemTotals.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([itemId, quantity]) => ({ itemId, quantity }))

  const nearbyPeers = frame.agents.map(a => ({
    agentId: a.observation.subject as AgentId,
    teamId: state.agents.get(a.observation.subject as AgentId)!.teamId,
    position: { ...a.observation.position },
    distance: a.distance,
  }))

  const visibleIds = new Set(facts.map(f => f.objectId))
  const openAssistanceRequests = state.assistanceRequests.filter(
    r => r.status === 'open' && (r.requesterId === observerId || nearbyPeers.some(p => p.agentId === r.requesterId) || visibleIds.has(r.objectId)),
  )

  return {
    tick: state.tick,
    observerId,
    position: { ...observer.position },
    heading,
    stats: { ...observer.stats },
    ownItems,
    ownToolDurability,
    ownClues: [...observer.clues].sort(),
    facts,
    nearbyPeers,
    openAssistanceRequests,
  }
}
