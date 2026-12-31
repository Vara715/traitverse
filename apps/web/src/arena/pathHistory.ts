import type { AgentId, Snapshot } from '@traitverse/schema/index'

export interface PathPoint {
  readonly tick: number
  readonly x: number
  readonly y: number
}

export interface AgentPathHistory {
  runId: string | null
  readonly maxPointsPerAgent: number
  readonly pointsByAgent: Map<AgentId, PathPoint[]>
}

export const DEFAULT_MAX_PATH_POINTS = 120

export function createPathHistory(maxPointsPerAgent = DEFAULT_MAX_PATH_POINTS): AgentPathHistory {
  return {
    runId: null,
    maxPointsPerAgent: Math.max(8, Math.floor(maxPointsPerAgent)),
    pointsByAgent: new Map<AgentId, PathPoint[]>(),
  }
}

export function clearPathHistory(history: AgentPathHistory, runId: string | null = null): void {
  history.runId = runId
  history.pointsByAgent.clear()
}

/**
 * Record committed snapshot positions into a bounded per-agent ring buffer.
 * Automatically resets on runId changes or backward jumps (replay scrub/restart).
 */
export function recordSnapshotPaths(history: AgentPathHistory, snapshot: Snapshot | null): boolean {
  if (!snapshot) {
    if (history.runId === null && history.pointsByAgent.size === 0) return false
    clearPathHistory(history, null)
    return true
  }

  let reset = false
  if (history.runId !== snapshot.runId) {
    clearPathHistory(history, snapshot.runId)
    reset = true
  } else {
    for (const points of history.pointsByAgent.values()) {
      const last = points.at(-1)
      if (last && snapshot.tick < last.tick) {
        clearPathHistory(history, snapshot.runId)
        reset = true
        break
      }
    }
  }

  let changed = reset
  for (const agent of snapshot.agents) {
    let list = history.pointsByAgent.get(agent.id)
    if (!list) {
      list = []
      history.pointsByAgent.set(agent.id, list)
    }
    const last = list.at(-1)
    if (last && last.tick === snapshot.tick) continue
    if (last && Math.hypot(agent.position.x - last.x, agent.position.y - last.y) < 0.15) continue
    list.push({ tick: snapshot.tick, x: agent.position.x, y: agent.position.y })
    if (list.length > history.maxPointsPerAgent) {
      list.splice(0, list.length - history.maxPointsPerAgent)
    }
    changed = true
  }
  return changed
}
