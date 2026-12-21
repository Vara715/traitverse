import { CELL_BLOCKED, CELL_FREE, CELL_UNKNOWN } from '../memory/beliefs/types'
import { clamp } from '../physics/movement'
import type { Point } from '../physics/movement'
import {
  evaluateSegmentGrid,
  isPointClearOfObstacles,
  isSegmentClearOfObstacles,
  isStartEscapeSegmentClear,
  minObstacleClearance,
  sampleKnownGridState,
  sortSolidObstacles,
} from './clearance'
import { DeterministicMinHeap } from './heap'
import type { NavigationMap, PathfindingConfig } from './types'

const EPSILON = 1e-9
const START_NODE = 0
const GOAL_NODE = 1
const GRID_OFFSET = 2

export function defaultPathfindingConfig(clearance: number, overrides?: Partial<PathfindingConfig>): PathfindingConfig {
  const safeClearance = Number.isFinite(clearance) && clearance >= 0 ? clearance : 0.5
  return {
    clearance: safeClearance,
    clearancePenaltyWeight: 0.35,
    maxGridCells: 8192,
    maxIterations: 16_384,
    allowDiagonal: true,
    tieBreakEpsilon: 1e-9,
    smoothPath: true,
    maxSmoothingIterations: 64,
    unknownTraversalPolicy: 'penalize',
    unknownCostMultiplier: 2.5,
    ...overrides,
  }
}

function resolveNavCellSize(
  width: number,
  height: number,
  clearance: number,
  requested: number | undefined,
  maxGridCells: number,
  knownGridCellSize?: number,
): number {
  const safeMax = Math.max(4, Math.floor(maxGridCells))
  let cellSize =
    requested !== undefined && Number.isFinite(requested) && requested > 0
      ? requested
      : knownGridCellSize !== undefined && Number.isFinite(knownGridCellSize) && knownGridCellSize > 0
        ? knownGridCellSize
        : Math.max(clearance * 2, 1)
  while (Math.ceil(width / cellSize) * Math.ceil(height / cellSize) > safeMax) {
    cellSize *= 1.5
  }
  return cellSize
}

function edgeClearanceMultiplier(
  point: Point,
  width: number,
  height: number,
  clearance: number,
  preferredClearance: number,
  weight: number,
  obstacles: ReturnType<typeof sortSolidObstacles>,
): number {
  if (weight <= 0 || preferredClearance <= clearance + EPSILON) return 1
  const dist = minObstacleClearance(point, width, height, obstacles)
  if (dist >= preferredClearance) return 1
  const ratio = clamp((dist - clearance) / (preferredClearance - clearance), 0, 1)
  return 1 + weight * (1 - ratio)
}

/**
 * Deterministic clearance-aware A* pathfinder operating strictly on a
 * belief-derived NavigationMap. Never accepts authoritative world state or
 * mutates agent beliefs.
 *
 * Returns a polyline starting at `start` and ending at `goal`, or `null` if
 * no collision-free path exists within the configured iteration limit.
 */
export function findPathAStar(
  start: Point,
  goal: Point,
  map: NavigationMap,
  config: PathfindingConfig,
): Point[] | null {
  if (
    !Number.isFinite(start.x) ||
    !Number.isFinite(start.y) ||
    !Number.isFinite(goal.x) ||
    !Number.isFinite(goal.y) ||
    !Number.isFinite(map.width) ||
    !Number.isFinite(map.height) ||
    map.width <= 0 ||
    map.height <= 0
  ) {
    return null
  }
  const clearance = Math.max(0, config.clearance)
  const preferredClearance = config.preferredClearance ?? clearance * 2
  const obstacles = sortSolidObstacles(map.obstacles)

  // Check if goal itself lies inside a known solid obstacle or outside clearance bounds.
  if (!isPointClearOfObstacles(goal, map.width, map.height, clearance, obstacles)) {
    return null
  }
  if (start.x < 0 || start.x > map.width || start.y < 0 || start.y > map.height) {
    return null
  }
  if (map.knownGrid && config.unknownTraversalPolicy === 'avoid') {
    if (sampleKnownGridState(map, goal) !== CELL_FREE) return null
  }

  if (Math.hypot(goal.x - start.x, goal.y - start.y) <= EPSILON) {
    return [{ x: start.x, y: start.y }, { x: goal.x, y: goal.y }]
  }

  // Direct clear line-of-sight fast path when allowed by the unknown-space policy.
  if (isStartEscapeSegmentClear(start, goal, map.width, map.height, clearance, obstacles)) {
    const gridCheck = evaluateSegmentGrid(
      start,
      goal,
      map,
      config.unknownTraversalPolicy,
      config.unknownTraversalPolicy === 'allow',
    )
    if (!gridCheck.blocked && (config.unknownTraversalPolicy !== 'penalize' || !gridCheck.hasUnknown)) {
      return [{ x: start.x, y: start.y }, { x: goal.x, y: goal.y }]
    }
  }

  const cellSize = resolveNavCellSize(
    map.width,
    map.height,
    clearance,
    config.cellSize,
    config.maxGridCells,
    map.knownGrid?.cellSize,
  )
  const cols = Math.max(1, Math.ceil(map.width / cellSize))
  const rows = Math.max(1, Math.ceil(map.height / cellSize))
  const gridCount = cols * rows
  const totalNodes = GRID_OFFSET + gridCount

  // 0 = blocked, 1 = free, 2 = unknown (penalized)
  const cellClass = new Uint8Array(gridCount)
  const nodePos = (id: number): Point => {
    if (id === START_NODE) return start
    if (id === GOAL_NODE) return goal
    const gIdx = id - GRID_OFFSET
    const gx = gIdx % cols
    const gy = Math.floor(gIdx / cols)
    return {
      x: Math.min(map.width, (gx + 0.5) * cellSize),
      y: Math.min(map.height, (gy + 0.5) * cellSize),
    }
  }

  for (let gy = 0; gy < rows; gy++) {
    for (let gx = 0; gx < cols; gx++) {
      const gIdx = gy * cols + gx
      const center: Point = {
        x: Math.min(map.width, (gx + 0.5) * cellSize),
        y: Math.min(map.height, (gy + 0.5) * cellSize),
      }
      if (!isPointClearOfObstacles(center, map.width, map.height, clearance, obstacles)) {
        cellClass[gIdx] = 0
        continue
      }
      if (map.knownGrid) {
        const knownState = sampleKnownGridState(map, center)
        if (knownState === CELL_BLOCKED) {
          cellClass[gIdx] = 0
        } else if (knownState === CELL_UNKNOWN) {
          cellClass[gIdx] = config.unknownTraversalPolicy === 'avoid' ? 0 : config.unknownTraversalPolicy === 'penalize' ? 2 : 1
        } else {
          cellClass[gIdx] = 1
        }
      } else {
        cellClass[gIdx] = 1
      }
    }
  }

  const gScore = new Float64Array(totalNodes)
  gScore.fill(Infinity)
  const parent = new Int32Array(totalNodes)
  parent.fill(-1)
  const closed = new Uint8Array(totalNodes)

  const heuristic = (p: Point): number => Math.hypot(goal.x - p.x, goal.y - p.y)
  const open = new DeterministicMinHeap(config.tieBreakEpsilon)
  gScore[START_NODE] = 0
  open.push({ id: START_NODE, f: heuristic(start), h: heuristic(start) })

  const startGx = clamp(Math.floor(start.x / cellSize), 0, cols - 1)
  const startGy = clamp(Math.floor(start.y / cellSize), 0, rows - 1)
  const goalGx = clamp(Math.floor(goal.x / cellSize), 0, cols - 1)
  const goalGy = clamp(Math.floor(goal.y / cellSize), 0, rows - 1)

  const directions: readonly (readonly [number, number])[] = config.allowDiagonal
    ? [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
        [1, 1],
        [1, -1],
        [-1, 1],
        [-1, -1],
      ]
    : [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]

  const tryRelax = (fromId: number, toId: number, fromPos: Point, toPos: Point, unknownMultiplier: number): void => {
    if (closed[toId] === 1) return
    const dist = Math.hypot(toPos.x - fromPos.x, toPos.y - fromPos.y)
    const mid: Point = { x: (fromPos.x + toPos.x) * 0.5, y: (fromPos.y + toPos.y) * 0.5 }
    const clearMult = edgeClearanceMultiplier(
      mid,
      map.width,
      map.height,
      clearance,
      preferredClearance,
      config.clearancePenaltyWeight,
      obstacles,
    )
    const tentativeG = (gScore[fromId] ?? Infinity) + dist * unknownMultiplier * clearMult
    if (tentativeG + EPSILON < (gScore[toId] ?? Infinity)) {
      gScore[toId] = tentativeG
      parent[toId] = fromId
      const h = heuristic(toPos)
      open.push({ id: toId, f: tentativeG + h, h })
    }
  }

  let iterations = 0
  let found = false
  const unknownPenalty = Math.max(1, config.unknownCostMultiplier)

  while (open.size > 0 && iterations < config.maxIterations) {
    const current = open.pop()
    if (!current) break
    const u = current.id
    if (closed[u] === 1) continue
    closed[u] = 1
    iterations += 1

    if (u === GOAL_NODE) {
      found = true
      break
    }

    const uPos = nodePos(u)

    if (u === START_NODE) {
      // Allow direct connection to goal when penalized unknown space is still shorter than detour.
      if (isStartEscapeSegmentClear(start, goal, map.width, map.height, clearance, obstacles)) {
        const directGrid = evaluateSegmentGrid(
          start,
          goal,
          map,
          config.unknownTraversalPolicy,
          config.unknownTraversalPolicy !== 'avoid',
        )
        if (!directGrid.blocked) {
          const mult = directGrid.hasUnknown && config.unknownTraversalPolicy === 'penalize' ? unknownPenalty : 1
          tryRelax(START_NODE, GOAL_NODE, start, goal, mult)
        }
      }
      // Connect start to clear grid centers in a 3x3 (or 5x5 if start sits in a blocked contact cell) window.
      for (const radius of [1, 2]) {
        let connected = 0
        for (let dy = -radius; dy <= radius; dy++) {
          for (let dx = -radius; dx <= radius; dx++) {
            const nx = startGx + dx
            const ny = startGy + dy
            if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue
            const gIdx = ny * cols + nx
            const cls = cellClass[gIdx] ?? 0
            if (cls === 0) continue
            const v = GRID_OFFSET + gIdx
            const vPos = nodePos(v)
            if (!isStartEscapeSegmentClear(start, vPos, map.width, map.height, clearance, obstacles)) continue
            connected += 1
            tryRelax(START_NODE, v, start, vPos, cls === 2 ? unknownPenalty : 1)
          }
        }
        if (connected > 0) break
      }
      continue
    }

    const gIdx = u - GRID_OFFSET
    const ux = gIdx % cols
    const uy = Math.floor(gIdx / cols)

    // Direct connection to goal when inside goal's 3x3 or 5x5 neighborhood.
    if (Math.abs(ux - goalGx) <= 2 && Math.abs(uy - goalGy) <= 2) {
      if (isSegmentClearOfObstacles(uPos, goal, map.width, map.height, clearance, obstacles)) {
        const gridCheck = evaluateSegmentGrid(
          uPos,
          goal,
          map,
          config.unknownTraversalPolicy,
          config.unknownTraversalPolicy !== 'avoid',
        )
        if (!gridCheck.blocked) {
          const mult = gridCheck.hasUnknown && config.unknownTraversalPolicy === 'penalize' ? unknownPenalty : 1
          tryRelax(u, GOAL_NODE, uPos, goal, mult)
        }
      }
    }

    for (const [dx, dy] of directions) {
      const nx = ux + dx
      const ny = uy + dy
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue
      const nIdx = ny * cols + nx
      const nCls = cellClass[nIdx] ?? 0
      if (nCls === 0) continue

      // Prevent diagonal corner cutting around obstacles or contact-blocked cells.
      if (dx !== 0 && dy !== 0) {
        if ((cellClass[uy * cols + nx] ?? 0) === 0 || (cellClass[ny * cols + ux] ?? 0) === 0) {
          continue
        }
      }

      const v = GRID_OFFSET + nIdx
      if (closed[v] === 1) continue
      const vPos = nodePos(v)

      // Exact continuous segment check prevents crossing thin walls lying between cell centers.
      if (!isSegmentClearOfObstacles(uPos, vPos, map.width, map.height, clearance, obstacles)) {
        continue
      }
      tryRelax(u, v, uPos, vPos, nCls === 2 ? unknownPenalty : 1)
    }
  }

  if (!found) return null

  const reversed: Point[] = []
  let cursor = GOAL_NODE
  while (cursor !== -1) {
    const p = nodePos(cursor)
    reversed.push({ x: p.x, y: p.y })
    if (cursor === START_NODE) break
    cursor = parent[cursor] ?? -1
  }
  reversed.reverse()
  return reversed
}
