import type { EnvironmentObject } from '@traitverse/schema/environment/index'
import { LIMITS } from '@traitverse/schema/shared'
import type { Point } from '../physics/movement'
import { clamp } from '../physics/movement'
import { isRecordSolid } from '../objects/registry'
import type { DynamicObjectRecord, WorldObjectRegistry } from '../objects/types'

export interface WorldAgentBody {
  readonly id: string
  readonly position: Point
  readonly radius: number
  readonly status: 'active' | 'finished' | 'eliminated' | 'dnf'
}

export interface WorldInvariantReport {
  readonly ok: boolean
  readonly issues: readonly string[]
}

export function circleOverlapsRect(
  position: Point,
  radius: number,
  rect: Pick<EnvironmentObject, 'position' | 'width' | 'height'>,
): boolean {
  const nx = clamp(position.x, rect.position.x, rect.position.x + rect.width)
  const ny = clamp(position.y, rect.position.y, rect.position.y + rect.height)
  const dx = position.x - nx
  const dy = position.y - ny
  return dx * dx + dy * dy < radius * radius - 1e-9
}

export function rectsIntersect(
  a: Pick<EnvironmentObject, 'position' | 'width' | 'height'>,
  b: Pick<EnvironmentObject, 'position' | 'width' | 'height'>,
): boolean {
  return (
    a.position.x < b.position.x + b.width &&
    b.position.x < a.position.x + a.width &&
    a.position.y < b.position.y + b.height &&
    b.position.y < a.position.y + a.height
  )
}

export function isPointClearOfSolids(
  point: Point,
  radius: number,
  registry: WorldObjectRegistry,
  ignoreObjectId?: string,
): boolean {
  if (
    point.x < radius - 1e-9 ||
    point.y < radius - 1e-9 ||
    point.x > registry.width - radius + 1e-9 ||
    point.y > registry.height - radius + 1e-9
  ) {
    return false
  }
  for (const rec of registry.records.values()) {
    if (rec.object.id === ignoreObjectId) continue
    if (!isRecordSolid(rec)) continue
    if (circleOverlapsRect(point, radius, rec.object)) return false
  }
  return true
}

/**
 * Find a deterministic, valid clearance exit point outside `obstacle`
 * (preferring authored `preferredExits` first, then orthogonal push vectors).
 */
export function findSafeSeparationPoint(
  agent: Pick<WorldAgentBody, 'position' | 'radius'>,
  obstacle: Pick<EnvironmentObject, 'id' | 'position' | 'width' | 'height'>,
  registry: WorldObjectRegistry,
  preferredExits: readonly Point[] = [],
): Point | null {
  for (const exit of preferredExits) {
    if (!circleOverlapsRect(exit, agent.radius, obstacle) && isPointClearOfSolids(exit, agent.radius, registry, obstacle.id)) {
      return { x: exit.x, y: exit.y }
    }
  }
  const margin = agent.radius + 0.25
  const cx = clamp(agent.position.x, obstacle.position.x, obstacle.position.x + obstacle.width)
  const cy = clamp(agent.position.y, obstacle.position.y, obstacle.position.y + obstacle.height)
  const candidates: Point[] = [
    { x: obstacle.position.x - margin, y: clamp(cy, agent.radius, registry.height - agent.radius) },
    { x: obstacle.position.x + obstacle.width + margin, y: clamp(cy, agent.radius, registry.height - agent.radius) },
    { x: clamp(cx, agent.radius, registry.width - agent.radius), y: obstacle.position.y - margin },
    { x: clamp(cx, agent.radius, registry.width - agent.radius), y: obstacle.position.y + obstacle.height + margin },
  ]
  const sorted = candidates
    .filter(p => !circleOverlapsRect(p, agent.radius, obstacle) && isPointClearOfSolids(p, agent.radius, registry, obstacle.id))
    .sort((a, b) => Math.hypot(a.x - agent.position.x, a.y - agent.position.y) - Math.hypot(b.x - agent.position.x, b.y - agent.position.y))
  return sorted[0] ?? null
}

/**
 * Audit geometry, bounds, agent-vs-solid separation, and retention invariants.
 */
export function auditWorldObjectInvariants(
  registry: WorldObjectRegistry,
  agents: readonly WorldAgentBody[],
): WorldInvariantReport {
  const issues: string[] = []
  let dynamicCount = 0
  if (registry.records.size > LIMITS.objects) {
    issues.push(`Object count ${registry.records.size} exceeds LIMITS.objects (${LIMITS.objects})`)
  }
  const staticSolids: DynamicObjectRecord[] = []
  for (const rec of registry.records.values()) {
    const o = rec.object
    if (o.dynamic) dynamicCount += 1
    if (o.position.x < -1e-9 || o.position.y < -1e-9 ||
        o.position.x + o.width > registry.width + 1e-9 ||
        o.position.y + o.height > registry.height + 1e-9) {
      issues.push(`Object '${o.id}' extends outside world bounds ${registry.width}x${registry.height}`)
    }
    if (isRecordSolid(rec)) {
      if (o.mechanic?.kind !== 'movingObstacle') staticSolids.push(rec)
      for (const agent of agents) {
        if (agent.status !== 'active') continue
        if (circleOverlapsRect(agent.position, agent.radius, o)) {
          issues.push(`Active agent '${agent.id}' overlaps solid object '${o.id}'`)
        }
      }
    }
  }
  for (let i = 0; i < staticSolids.length; i += 1) {
    for (let j = i + 1; j < staticSolids.length; j += 1) {
      const a = staticSolids[i]!.object
      const b = staticSolids[j]!.object
      if (rectsIntersect(a, b)) {
        issues.push(`Static solid objects '${a.id}' and '${b.id}' overlap`)
      }
    }
  }
  if (dynamicCount > registry.retentionLimits.maxDynamicObjects) {
    issues.push(`Dynamic objects ${dynamicCount} exceed maxDynamicObjects ${registry.retentionLimits.maxDynamicObjects}`)
  }
  if (registry.tombstones.length > registry.retentionLimits.maxExpiredTombstones) {
    issues.push(`Tombstone count ${registry.tombstones.length} exceeds maxExpiredTombstones ${registry.retentionLimits.maxExpiredTombstones}`)
  }
  for (const agent of agents) {
    if (agent.status !== 'active') continue
    if (
      agent.position.x < agent.radius - 1e-9 ||
      agent.position.y < agent.radius - 1e-9 ||
      agent.position.x > registry.width - agent.radius + 1e-9 ||
      agent.position.y > registry.height - agent.radius + 1e-9
    ) {
      issues.push(`Active agent '${agent.id}' extends outside world bounds`)
    }
  }
  return { ok: issues.length === 0, issues }
}
