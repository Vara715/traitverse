import type {
  DynamicObjectBlueprint,
  EnvironmentObject,
  ObjectTemplate,
  PeriodicWindow,
  RetentionLimits,
} from '@traitverse/schema/environment/index'
import type { WorldObject } from '@traitverse/schema/content'
import { LIMITS } from '@traitverse/schema/shared'
import type { AgentId } from '@traitverse/schema/shared'
import type { Point } from '../physics/movement'
import type {
  DynamicObjectRecord,
  ExpiredTombstone,
  MovingObstaclePose,
  WindowStatus,
  WorldObjectRegistry,
} from './types'

export function isPeriodicWindowOpen(window: PeriodicWindow, tick: number): boolean {
  if (!Number.isSafeInteger(tick) || tick < 0) return false
  if (window.periodTicks < 1 || window.openTicks < 1 || window.openTicks > window.periodTicks) return false
  if (window.phaseOffsetTicks < 0 || window.phaseOffsetTicks >= window.periodTicks) return false
  const phase = (tick + window.phaseOffsetTicks) % window.periodTicks
  return phase < window.openTicks
}

export function getPeriodicWindowStatus(window: PeriodicWindow, tick: number): WindowStatus {
  const safeTick = Math.max(0, Math.trunc(tick))
  const phase = (safeTick + window.phaseOffsetTicks) % window.periodTicks
  if (phase < window.openTicks) {
    return { isOpen: true, remainingOpenTicks: window.openTicks - phase, nextOpenTick: safeTick }
  }
  const wait = window.periodTicks - phase
  const nextOpenTick = safeTick + wait <= LIMITS.tick ? safeTick + wait : null
  return { isOpen: false, remainingOpenTicks: 0, nextOpenTick }
}

/**
 * Stateless, drift-free moving obstacle pose solver.
 * Produces identical coordinates across arbitrary tick counts (no incremental drift).
 */
export function computeMovingObstaclePose(
  spec: Extract<NonNullable<EnvironmentObject['mechanic']>, { readonly kind: 'movingObstacle' }>,
  tick: number,
): MovingObstaclePose {
  const pts = spec.waypoints
  const n = pts.length
  if (n === 0) {
    return { position: { x: 0, y: 0 }, velocity: { x: 0, y: 0 }, segmentIndex: 0, paused: true, completed: true }
  }
  if (n === 1) {
    return { position: { x: pts[0]!.x, y: pts[0]!.y }, velocity: { x: 0, y: 0 }, segmentIndex: 0, paused: true, completed: true }
  }

  interface Segment {
    readonly from: Point
    readonly to: Point
    readonly length: number
    readonly travelTicks: number
    readonly pauseTicks: number
    readonly idx: number
  }
  const buildSeg = (from: Point, to: Point, idx: number): Segment => {
    const length = Math.hypot(to.x - from.x, to.y - from.y)
    const travelTicks = length > 0 ? Math.max(1, Math.ceil(length / spec.speedPerTick)) : 0
    return { from, to, length, travelTicks, pauseTicks: spec.pauseTicksAtWaypoint, idx }
  }

  const segments: Segment[] = []
  for (let i = 0; i < n - 1; i += 1) {
    segments.push(buildSeg(pts[i]!, pts[i + 1]!, i))
  }
  if (spec.mode === 'loop') {
    segments.push(buildSeg(pts[n - 1]!, pts[0]!, n - 1))
  } else if (spec.mode === 'pingPong') {
    for (let i = n - 1; i > 0; i -= 1) {
      segments.push(buildSeg(pts[i]!, pts[i - 1]!, i - 1))
    }
  }

  const totalCycleTicks = segments.reduce((sum, s) => sum + s.travelTicks + s.pauseTicks, 0)
  if (totalCycleTicks <= 0) {
    return { position: { x: pts[0]!.x, y: pts[0]!.y }, velocity: { x: 0, y: 0 }, segmentIndex: 0, paused: true, completed: spec.mode === 'once' }
  }

  const rawTick = Math.max(0, Math.trunc(tick) + spec.phaseOffsetTicks)
  if (spec.mode === 'once' && rawTick >= totalCycleTicks) {
    const last = pts[n - 1]!
    return { position: { x: last.x, y: last.y }, velocity: { x: 0, y: 0 }, segmentIndex: n - 2, paused: true, completed: true }
  }

  let cursor = spec.mode === 'once' ? rawTick : rawTick % totalCycleTicks
  for (const seg of segments) {
    if (cursor < seg.travelTicks) {
      const t = seg.travelTicks > 0 ? cursor / seg.travelTicks : 1
      const position: Point = {
        x: seg.from.x + (seg.to.x - seg.from.x) * t,
        y: seg.from.y + (seg.to.y - seg.from.y) * t,
      }
      const velocity: Point =
        seg.travelTicks > 0
          ? {
              x: (seg.to.x - seg.from.x) / seg.travelTicks,
              y: (seg.to.y - seg.from.y) / seg.travelTicks,
            }
          : { x: 0, y: 0 }
      return { position, velocity, segmentIndex: seg.idx, paused: false, completed: false }
    }
    cursor -= seg.travelTicks
    if (cursor < seg.pauseTicks) {
      return { position: { x: seg.to.x, y: seg.to.y }, velocity: { x: 0, y: 0 }, segmentIndex: seg.idx, paused: true, completed: false }
    }
    cursor -= seg.pauseTicks
  }
  const end = pts[0]!
  return { position: { x: end.x, y: end.y }, velocity: { x: 0, y: 0 }, segmentIndex: 0, paused: true, completed: false }
}

export function createObjectRecord(object: EnvironmentObject, tick: number): DynamicObjectRecord {
  const m = object.mechanic
  return {
    object: m?.kind === 'movingObstacle'
      ? { ...object, position: computeMovingObstaclePose(m, tick).position }
      : object,
    createdAtTick: tick,
    expiredAtTick: null,
    passage: m?.kind === 'temporaryPassage'
      ? {
          open: m.startsOpen,
          openedAtTick: m.startsOpen ? tick : null,
          closesAtTick: m.startsOpen ? tick + m.defaultOpenDurationTicks : null,
          usedOnce: false,
          heldOpenByOccupant: false,
        }
      : null,
    coop: m?.kind === 'coopSwitch'
      ? { active: false, holdingSinceTick: null, latchedUntilTick: null, occupiedPlates: [], activeHolderIds: [] }
      : null,
    puzzle: m?.kind === 'puzzle'
      ? { completedStepIds: [], solved: false, lastProgressTick: null, resetCount: 0 }
      : null,
    construction: m?.kind === 'constructionSite'
      ? { completedStageIds: [], completed: false, builtObjectId: null, builtAtTick: null, dismantled: false }
      : null,
    exchange: m?.kind === 'exchange'
      ? {
          remainingStockByOfferId: Object.fromEntries(m.offers.map(o => [o.id, o.maxStock])),
          cooldownUntilByOfferId: Object.fromEntries(m.offers.map(o => [o.id, 0])),
        }
      : null,
    pickup: m?.kind === 'pickup'
      ? { remainingQuantity: object.active ? m.quantity : 0, pickupsTaken: 0, respawnAtTick: null }
      : null,
    container: m?.kind === 'container'
      ? { locked: m.locked, contents: m.contents.map(c => ({ itemId: c.itemId, quantity: c.quantity })) }
      : null,
    opportunity: m?.kind === 'timedOpportunity'
      ? { claimCount: 0, claimedBy: [], expired: false, missedApplied: false }
      : null,
    rest: m?.kind === 'rest'
      ? { usesTaken: 0, cooldownUntilTick: 0 }
      : null,
    obstaclePose: m?.kind === 'movingObstacle' ? computeMovingObstaclePose(m, tick) : null,
  }
}

export function createWorldObjectRegistry(params: {
  readonly width: number
  readonly height: number
  readonly retentionLimits: RetentionLimits
  readonly templates?: readonly ObjectTemplate[]
  readonly objects: readonly EnvironmentObject[]
  readonly protectedObjectIds?: readonly string[]
  readonly initialTick?: number
}): WorldObjectRegistry {
  const tick = params.initialTick ?? 0
  const templates = new Map<string, ObjectTemplate>()
  for (const tpl of params.templates ?? []) {
    if (templates.has(tpl.id)) throw new RangeError(`Duplicate object template '${tpl.id}'`)
    templates.set(tpl.id, tpl)
  }
  const records = new Map<string, DynamicObjectRecord>()
  const sorted = [...params.objects].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  for (const obj of sorted) {
    if (records.has(obj.id)) throw new RangeError(`Duplicate object '${obj.id}'`)
    records.set(obj.id, createObjectRecord(obj, tick))
  }
  return {
    width: params.width,
    height: params.height,
    retentionLimits: { ...params.retentionLimits },
    templates,
    protectedObjectIds: new Set(params.protectedObjectIds ?? []),
    records,
    tombstones: [],
  }
}

export function toV1WorldObject(record: DynamicObjectRecord): WorldObject {
  const o = record.object
  const isOpenPassage = o.mechanic?.kind === 'temporaryPassage' && record.passage?.open === true
  const active = o.mechanic?.kind === 'temporaryPassage' ? !isOpenPassage : o.active
  return {
    id: o.id,
    kind: o.v1Kind,
    position: { x: o.position.x, y: o.position.y },
    width: o.width,
    height: o.height,
    active,
    actionIds: [...o.actionIds],
  }
}

export function isRecordSolid(record: DynamicObjectRecord): boolean {
  const o = record.object
  if (!o.active || !o.solid) return false
  if (o.mechanic?.kind === 'temporaryPassage') return record.passage?.open !== true
  return true
}

export function isRecordOccluding(record: DynamicObjectRecord): boolean {
  const o = record.object
  if (!o.active || !o.occludes) return false
  if (o.mechanic?.kind === 'temporaryPassage') return record.passage?.open !== true
  return true
}

export function projectObjectsToV1(registry: WorldObjectRegistry): WorldObject[] {
  return [...registry.records.values()]
    .sort((a, b) => (a.object.id < b.object.id ? -1 : a.object.id > b.object.id ? 1 : 0))
    .map(toV1WorldObject)
}

export function countDynamicObjects(registry: WorldObjectRegistry): number {
  let count = 0
  for (const record of registry.records.values()) {
    if (record.object.dynamic) count += 1
  }
  return count
}

export function recordTombstone(
  registry: WorldObjectRegistry,
  tombstone: ExpiredTombstone,
): void {
  if (registry.retentionLimits.maxExpiredTombstones === 0) return
  registry.tombstones.push(tombstone)
  while (registry.tombstones.length > registry.retentionLimits.maxExpiredTombstones) {
    registry.tombstones.shift()
  }
}

/**
 * Enforce bounded dynamic object retention deterministically:
 * expired non-permanent dynamic objects are evicted first (oldest expiry, then lexical ID),
 * followed by oldest unprotected dynamic objects if still above maxDynamicObjects.
 */
export function enforceDynamicRetention(
  registry: WorldObjectRegistry,
  tick: number,
): readonly string[] {
  const evicted: string[] = []
  const maxDyn = registry.retentionLimits.maxDynamicObjects
  const maxTotal = LIMITS.objects

  const canEvict = (rec: DynamicObjectRecord): boolean =>
    rec.object.dynamic && !rec.object.permanent && !registry.protectedObjectIds.has(rec.object.id)

  // Always drop expired non-permanent dynamic records when over budget, or prune opportunities past eviction window.
  for (const rec of [...registry.records.values()].sort((a, b) => (a.object.id < b.object.id ? -1 : 1))) {
    if (!canEvict(rec)) continue
    if (rec.object.mechanic?.kind === 'timedOpportunity' && rec.opportunity?.expired) {
      const grace = rec.object.mechanic.evictAfterExpiryTicks
      if (grace !== null && rec.expiredAtTick !== null && tick >= rec.expiredAtTick + grace) {
        registry.records.delete(rec.object.id)
        recordTombstone(registry, { objectId: rec.object.id, kind: rec.object.kind, expiredAtTick: tick, reason: 'expired' })
        evicted.push(rec.object.id)
      }
    }
  }

  while (countDynamicObjects(registry) > maxDyn || registry.records.size > maxTotal) {
    const candidates = [...registry.records.values()]
      .filter(canEvict)
      .sort((a, b) => {
        const aExp = a.expiredAtTick !== null ? 0 : 1
        const bExp = b.expiredAtTick !== null ? 0 : 1
        if (aExp !== bExp) return aExp - bExp
        const aTime = a.expiredAtTick ?? a.createdAtTick
        const bTime = b.expiredAtTick ?? b.createdAtTick
        if (aTime !== bTime) return aTime - bTime
        return a.object.id < b.object.id ? -1 : a.object.id > b.object.id ? 1 : 0
      })
    const victim = candidates[0]
    if (!victim) break
    registry.records.delete(victim.object.id)
    recordTombstone(registry, {
      objectId: victim.object.id,
      kind: victim.object.kind,
      expiredAtTick: victim.expiredAtTick ?? tick,
      reason: victim.expiredAtTick !== null ? 'expired' : 'evicted',
    })
    evicted.push(victim.object.id)
  }

  while (registry.tombstones.length > registry.retentionLimits.maxExpiredTombstones) {
    registry.tombstones.shift()
  }
  return evicted
}

export function spawnDynamicObjectFromBlueprint(
  registry: WorldObjectRegistry,
  blueprint: DynamicObjectBlueprint,
  tick: number,
  options?: {
    readonly isInsideBounds?: boolean
    readonly checkOverlap?: boolean
  },
): { readonly ok: true; readonly record: DynamicObjectRecord; readonly evicted: readonly string[] } | { readonly ok: false; readonly reason: string } {
  if (registry.records.has(blueprint.id)) {
    return { ok: false, reason: `Duplicate object ID '${blueprint.id}'` }
  }
  if (
    options?.isInsideBounds !== false &&
    (blueprint.position.x < 0 ||
      blueprint.position.y < 0 ||
      blueprint.position.x + blueprint.width > registry.width ||
      blueprint.position.y + blueprint.height > registry.height)
  ) {
    return { ok: false, reason: `Blueprint '${blueprint.id}' extends outside world bounds` }
  }
  if (options?.checkOverlap && blueprint.solid && blueprint.active) {
    for (const existing of registry.records.values()) {
      if (!isRecordSolid(existing)) continue
      const b = existing.object
      if (
        blueprint.position.x < b.position.x + b.width &&
        b.position.x < blueprint.position.x + blueprint.width &&
        blueprint.position.y < b.position.y + b.height &&
        b.position.y < blueprint.position.y + blueprint.height
      ) {
        return { ok: false, reason: `Blueprint '${blueprint.id}' overlaps solid object '${b.id}'` }
      }
    }
  }
  if (registry.retentionLimits.maxDynamicObjects === 0) {
    return { ok: false, reason: 'Dynamic object retention limit is 0' }
  }
  const v1Kind: WorldObject['kind'] =
    blueprint.kind === 'barrier' ? 'gate'
      : blueprint.kind === 'bridge' ? 'checkpoint'
        : blueprint.kind === 'shelter' ? 'rest'
          : blueprint.kind === 'itemPickup' || blueprint.kind === 'container' ? 'resource'
            : blueprint.kind === 'coopSwitch' ? 'switch'
              : blueprint.kind === 'temporaryPassage' ? 'gate'
                : blueprint.kind === 'movingObstacle' ? 'wall'
                  : blueprint.kind === 'constructionSite' || blueprint.kind === 'clue' || blueprint.kind === 'timedOpportunity' || blueprint.kind === 'exchange' ? 'puzzle'
                    : blueprint.kind
  const obj: EnvironmentObject = {
    id: blueprint.id,
    name: blueprint.id,
    kind: blueprint.kind,
    v1Kind,
    position: { x: blueprint.position.x, y: blueprint.position.y },
    width: blueprint.width,
    height: blueprint.height,
    active: blueprint.active,
    solid: blueprint.solid,
    occludes: blueprint.solid,
    dynamic: true,
    permanent: false,
    actionIds: [...blueprint.actionIds],
    tags: [...blueprint.tags],
    mechanic: null,
    expiresAtTick: blueprint.ttlTicks !== null ? tick + blueprint.ttlTicks : null,
  }
  const rec = createObjectRecord(obj, tick)
  registry.records.set(obj.id, rec)
  const evicted = enforceDynamicRetention(registry, tick)
  if (!registry.records.has(obj.id)) {
    return { ok: false, reason: `Dynamic object '${obj.id}' could not be retained` }
  }
  return { ok: true, record: rec, evicted }
}

export function areSupportsActive(
  registry: WorldObjectRegistry,
  supportIds: readonly string[],
): { readonly ok: boolean; readonly missing: readonly string[] } {
  const missing: string[] = []
  for (const sid of supportIds) {
    const rec = registry.records.get(sid)
    if (!rec || !rec.object.active || rec.expiredAtTick !== null) {
      missing.push(sid)
    }
  }
  return { ok: missing.length === 0, missing }
}

export function evaluateCoopSwitchOccupancy(
  record: DynamicObjectRecord,
  registry: WorldObjectRegistry,
  agents: readonly { readonly id: AgentId; readonly position: Point; readonly radius: number; readonly status: string; readonly teamId: string | null }[],
): {
  readonly satisfied: boolean
  readonly occupiedPlates: readonly string[]
  readonly activeHolderIds: readonly AgentId[]
} {
  const m = record.object.mechanic
  if (!m || m.kind !== 'coopSwitch') {
    return { satisfied: false, occupiedPlates: [], activeHolderIds: [] }
  }
  const overlaps = (pos: Point, radius: number, obj: EnvironmentObject): boolean => {
    const nx = Math.max(obj.position.x, Math.min(pos.x, obj.position.x + obj.width))
    const ny = Math.max(obj.position.y, Math.min(pos.y, obj.position.y + obj.height))
    const dx = pos.x - nx
    const dy = pos.y - ny
    return dx * dx + dy * dy <= radius * radius
  }

  const plateOccupants: { plateId: string; agents: typeof agents[number][] }[] = []
  for (const pid of m.plateIds) {
    const plate = registry.records.get(pid)?.object
    if (!plate || !plate.active) continue
    const onPlate = agents.filter(a => a.status === 'active' && overlaps(a.position, a.radius, plate))
    if (onPlate.length > 0) plateOccupants.push({ plateId: pid, agents: onPlate })
  }

  // Match distinct agents to distinct plates so one large agent cannot satisfy two plates simultaneously.
  const searchMatching = (teamFilter: string | null | undefined): { plates: string[]; holders: AgentId[] } | null => {
    const usedAgents = new Set<AgentId>()
    const matchedPlates: string[] = []
    const matchedHolders: AgentId[] = []
    const dfs = (idx: number): boolean => {
      if (matchedPlates.length >= m.requiredAgents) return true
      if (idx >= plateOccupants.length) return false
      const slot = plateOccupants[idx]!
      for (const a of slot.agents) {
        if (usedAgents.has(a.id)) continue
        if (teamFilter !== undefined && a.teamId !== teamFilter) continue
        usedAgents.add(a.id)
        matchedPlates.push(slot.plateId)
        matchedHolders.push(a.id)
        if (dfs(idx + 1)) return true
        usedAgents.delete(a.id)
        matchedPlates.pop()
        matchedHolders.pop()
      }
      return dfs(idx + 1)
    }
    return dfs(0) ? { plates: matchedPlates, holders: matchedHolders } : null
  }

  let match: { plates: string[]; holders: AgentId[] } | null = null
  if (m.teamMode === 'anyTeam') {
    match = searchMatching(undefined)
  } else {
    const teamIds = [...new Set(agents.filter(a => a.status === 'active').map(a => a.teamId))]
      .sort((a, b) => (a ?? '') < (b ?? '') ? -1 : (a ?? '') > (b ?? '') ? 1 : 0)
    for (const tid of teamIds) {
      match = searchMatching(tid)
      if (match) break
    }
  }

  if (!match) {
    return {
      satisfied: false,
      occupiedPlates: plateOccupants.map(p => p.plateId),
      activeHolderIds: [...new Set(plateOccupants.flatMap(p => p.agents.map(a => a.id)))].sort(),
    }
  }
  return {
    satisfied: true,
    occupiedPlates: match.plates,
    activeHolderIds: match.holders,
  }
}

export function cloneObjectRegistry(registry: WorldObjectRegistry): WorldObjectRegistry {
  const records = new Map<string, DynamicObjectRecord>()
  for (const [id, rec] of registry.records) {
    records.set(id, JSON.parse(JSON.stringify(rec)) as DynamicObjectRecord)
  }
  return {
    width: registry.width,
    height: registry.height,
    retentionLimits: { ...registry.retentionLimits },
    templates: registry.templates,
    protectedObjectIds: new Set(registry.protectedObjectIds),
    records,
    tombstones: registry.tombstones.map(t => ({ ...t })),
  }
}
