import type { AgentId, Snapshot } from '@traitverse/schema/index'
import type { ArenaViewMode } from '@traitverse/renderer/index'
import { clampCameraView, computeFitCamera } from '@traitverse/renderer/camera'
import type { CameraBounds, CameraView } from '@traitverse/renderer/camera'
import type { SimulationTelemetry } from '../worker/telemetry'

export type CameraDirectorMode = 'free' | 'follow' | 'leader' | 'action' | 'overview' | 'broadcast'

export interface CameraDirectorOption {
  readonly id: CameraDirectorMode
  readonly label: string
  readonly description: string
}

export const CAMERA_DIRECTOR_OPTIONS: readonly CameraDirectorOption[] = [
  { id: 'free', label: 'Free', description: 'Manual pan and zoom with full control' },
  { id: 'overview', label: 'Overview', description: 'Frame the entire course' },
  { id: 'leader', label: 'Leader', description: 'Smoothly track the leading active character' },
  { id: 'action', label: 'Action', description: 'Frame the busiest cluster or latest highlight' },
  { id: 'follow', label: 'Follow', description: 'Lock onto the selected character' },
  { id: 'broadcast', label: 'Director', description: 'Gentle auto-cuts between leader and key moments' },
] as const

export interface CameraDirectorState {
  lastCutAtMs: number
  broadcastShot: 'leader' | 'cluster' | 'highlight'
  lastHighlightTick: number
}

export const BROADCAST_DWELL_MS = 3800

export function createCameraDirectorState(): CameraDirectorState {
  return {
    lastCutAtMs: 0,
    broadcastShot: 'cluster',
    lastHighlightTick: -1,
  }
}

export interface CameraDirectorTarget {
  readonly view: CameraView
  readonly label: string
  readonly focusAgentId: AgentId | null
}

function findLeader(
  snapshot: Snapshot,
  telemetry: SimulationTelemetry | null,
): Snapshot['agents'][number] | null {
  const active = snapshot.agents.filter((a) => a.result.status === 'active')
  const pool = active.length > 0 ? active : snapshot.agents
  if (pool.length === 0) return null

  const ranked = telemetry?.rankings?.rankings
  if (ranked && ranked.length > 0) {
    const byId = new Map(pool.map((a) => [a.id, a]))
    const best = ranked
      .filter((r) => byId.has(r.agentId))
      .sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999) || b.progress - a.progress)[0]
    if (best) return byId.get(best.agentId) ?? null
  }
  return pool.reduce((best, curr) => (curr.position.x > best.position.x ? curr : best))
}

function findClusterCenter(agents: readonly Snapshot['agents'][number][]): {
  readonly x: number
  readonly y: number
  readonly spanW: number
  readonly spanH: number
} | null {
  if (agents.length === 0) return null
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  let sumX = 0
  let sumY = 0
  for (const agent of agents) {
    if (agent.position.x < minX) minX = agent.position.x
    if (agent.position.x > maxX) maxX = agent.position.x
    if (agent.position.y < minY) minY = agent.position.y
    if (agent.position.y > maxY) maxY = agent.position.y
    sumX += agent.position.x
    sumY += agent.position.y
  }
  return {
    x: sumX / agents.length,
    y: sumY / agents.length,
    spanW: Math.max(24, maxX - minX + 18),
    spanH: Math.max(20, maxY - minY + 16),
  }
}

function findRecentHighlightPoint(
  snapshot: Snapshot,
  telemetry: SimulationTelemetry | null,
): { readonly x: number; readonly y: number; readonly tick: number; readonly agentId: AgentId | null } | null {
  if (!telemetry) return null
  const activeBubble = [...telemetry.activeBubbles]
    .filter((b) => snapshot.tick >= b.tick && snapshot.tick < b.expiresAtTick)
    .sort((a, b) => b.tick - a.tick)[0]
  if (activeBubble) {
    const speaker = snapshot.agents.find((a) => a.id === activeBubble.speakerId)
    if (speaker) {
      return { x: speaker.position.x, y: speaker.position.y, tick: activeBubble.tick, agentId: speaker.id }
    }
  }
  let latestEvo: { x: number; y: number; tick: number; agentId: AgentId } | null = null
  for (const [id, learning] of Object.entries(telemetry.learningByAgent)) {
    const rec = learning.emergence.provenance.at(-1)
    if (!rec || snapshot.tick - rec.tick > 90) continue
    const agent = snapshot.agents.find((a) => a.id === id)
    if (!agent) continue
    if (!latestEvo || rec.tick > latestEvo.tick) {
      latestEvo = { x: agent.position.x, y: agent.position.y, tick: rec.tick, agentId: agent.id }
    }
  }
  return latestEvo
}

/**
 * Pure camera director target calculation. Never mutates simulation state.
 * Respects `knowledge` view mode by refusing to target unobserved agents.
 */
export function computeDirectorCameraTarget(input: {
  readonly mode: CameraDirectorMode
  readonly directorState: CameraDirectorState
  readonly snapshot: Snapshot | null
  readonly telemetry: SimulationTelemetry | null
  readonly bounds: CameraBounds
  readonly viewportWidth: number
  readonly viewportHeight: number
  readonly selectedAgentId: AgentId | null
  readonly viewMode: ArenaViewMode
  readonly nowMs: number
}): CameraDirectorTarget | null {
  const { mode, directorState, snapshot, telemetry, bounds, viewportWidth, viewportHeight, selectedAgentId, viewMode, nowMs } = input
  if (mode === 'free') return null

  const fit = computeFitCamera(bounds, Math.max(120, viewportWidth), Math.max(120, viewportHeight))
  if (mode === 'overview' || !snapshot || snapshot.agents.length === 0) {
    return { view: fit.view, label: 'Full course', focusAgentId: null }
  }

  const scale = bounds.scale
  const clampToBounds = (worldX: number, worldY: number, desiredZoom: number): CameraView =>
    clampCameraView(
      { centerX: worldX * scale, centerY: worldY * scale, zoom: desiredZoom },
      bounds,
      fit.minZoom,
      Math.min(fit.maxZoom, 2.2),
    )

  // Privacy invariant: in knowledge view, camera directors only ever track the selected agent.
  if (viewMode === 'knowledge') {
    const selected = selectedAgentId
      ? snapshot.agents.find((a) => a.id === selectedAgentId) ?? null
      : null
    if (!selected) return { view: fit.view, label: 'Full course (knowledge)', focusAgentId: null }
    const zoom = Math.max(fit.view.zoom * 1.35, fit.minZoom)
    return {
      view: clampToBounds(selected.position.x, selected.position.y, zoom),
      label: 'Agent knowledge lock',
      focusAgentId: selected.id,
    }
  }

  if (mode === 'follow') {
    const selected = selectedAgentId
      ? snapshot.agents.find((a) => a.id === selectedAgentId) ?? null
      : null
    if (!selected) return null
    const zoom = Math.max(fit.view.zoom * 1.45, fit.minZoom)
    return {
      view: clampToBounds(selected.position.x, selected.position.y, zoom),
      label: 'Following selected',
      focusAgentId: selected.id,
    }
  }

  if (mode === 'leader') {
    const leader = findLeader(snapshot, telemetry)
    if (!leader) return { view: fit.view, label: 'Full course', focusAgentId: null }
    const zoom = Math.max(fit.view.zoom * 1.35, fit.minZoom)
    return {
      view: clampToBounds(leader.position.x, leader.position.y, zoom),
      label: 'Leader cam',
      focusAgentId: leader.id,
    }
  }

  const active = snapshot.agents.filter((a) => a.result.status === 'active')
  const pool = active.length > 0 ? active : snapshot.agents

  if (mode === 'action') {
    const highlight = findRecentHighlightPoint(snapshot, telemetry)
    if (highlight && snapshot.tick - highlight.tick <= 45) {
      return {
        view: clampToBounds(highlight.x, highlight.y, Math.max(fit.view.zoom * 1.4, fit.minZoom)),
        label: 'Highlight focus',
        focusAgentId: highlight.agentId,
      }
    }
    const cluster = findClusterCenter(pool)
    if (!cluster) return { view: fit.view, label: 'Full course', focusAgentId: null }
    const zoomX = viewportWidth / (cluster.spanW * scale)
    const zoomY = viewportHeight / (cluster.spanH * scale)
    const zoom = Math.max(fit.view.zoom * 1.05, Math.min(1.65, Math.min(zoomX, zoomY)))
    return {
      view: clampToBounds(cluster.x, cluster.y, zoom),
      label: 'Action cluster',
      focusAgentId: null,
    }
  }

  // Broadcast director: cycle calmly with hysteresis dwell window.
  const highlight = findRecentHighlightPoint(snapshot, telemetry)
  const elapsed = nowMs - directorState.lastCutAtMs
  if (elapsed >= BROADCAST_DWELL_MS) {
    directorState.lastCutAtMs = nowMs
    if (highlight && highlight.tick > directorState.lastHighlightTick) {
      directorState.broadcastShot = 'highlight'
      directorState.lastHighlightTick = highlight.tick
    } else if (directorState.broadcastShot === 'leader') {
      directorState.broadcastShot = 'cluster'
    } else {
      directorState.broadcastShot = 'leader'
    }
  }

  if (directorState.broadcastShot === 'highlight' && highlight) {
    return {
      view: clampToBounds(highlight.x, highlight.y, Math.max(fit.view.zoom * 1.45, fit.minZoom)),
      label: 'Director · moment',
      focusAgentId: highlight.agentId,
    }
  }
  if (directorState.broadcastShot === 'leader') {
    const leader = findLeader(snapshot, telemetry)
    if (leader) {
      return {
        view: clampToBounds(leader.position.x, leader.position.y, Math.max(fit.view.zoom * 1.38, fit.minZoom)),
        label: 'Director · leader',
        focusAgentId: leader.id,
      }
    }
  }
  const cluster = findClusterCenter(pool)
  if (!cluster) return { view: fit.view, label: 'Director · course', focusAgentId: null }
  const zoomX = viewportWidth / (cluster.spanW * scale)
  const zoomY = viewportHeight / (cluster.spanH * scale)
  const zoom = Math.max(fit.view.zoom, Math.min(1.45, Math.min(zoomX, zoomY)))
  return {
    view: clampToBounds(cluster.x, cluster.y, zoom),
    label: 'Director · pack',
    focusAgentId: null,
  }
}
