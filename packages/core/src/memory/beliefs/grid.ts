import type { WorldObject } from '@traitverse/schema/index'
import { clamp, distanceToRect } from '../../physics/movement'
import type { Point } from '../../physics/movement'
import { byLexicalId } from '../../perception/authoritative'
import { CELL_BLOCKED, CELL_FREE, CELL_UNKNOWN } from './types'
import type { CellState, ExplorationGrid, Frontier, FrontierOptions } from './types'

const EPSILON = 1e-9

export function resolveGridCellSize(
  width: number,
  height: number,
  requestedCellSize: number | undefined,
  maxGridCells: number,
): number {
  const safeMax = Math.max(1, Math.floor(maxGridCells))
  let cellSize =
    requestedCellSize !== undefined && Number.isFinite(requestedCellSize) && requestedCellSize > 0
      ? requestedCellSize
      : Math.max(1, Math.max(width, height) / 48)
  while (Math.ceil(width / cellSize) * Math.ceil(height / cellSize) > safeMax) {
    cellSize *= 1.5
  }
  return cellSize
}

export function createExplorationGrid(
  width: number,
  height: number,
  requestedCellSize: number | undefined,
  maxGridCells: number,
): ExplorationGrid {
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
    throw new RangeError('Exploration grid dimensions must be finite and positive')
  }
  const cellSize = resolveGridCellSize(width, height, requestedCellSize, maxGridCells)
  const cols = Math.max(1, Math.ceil(width / cellSize))
  const rows = Math.max(1, Math.ceil(height / cellSize))
  const count = cols * rows
  const lastSeenTicks = new Int32Array(count)
  lastSeenTicks.fill(-1)
  return {
    width,
    height,
    cellSize,
    cols,
    rows,
    states: new Uint8Array(count),
    confidences: new Float64Array(count),
    lastSeenTicks,
  }
}

export function cellIndex(grid: ExplorationGrid, gx: number, gy: number): number {
  return gy * grid.cols + gx
}

export function worldToCell(grid: ExplorationGrid, p: Point): { gx: number; gy: number } {
  const gx = clamp(Math.floor(p.x / grid.cellSize), 0, grid.cols - 1)
  const gy = clamp(Math.floor(p.y / grid.cellSize), 0, grid.rows - 1)
  return { gx, gy }
}

export function cellCenter(grid: ExplorationGrid, gx: number, gy: number): Point {
  return {
    x: Math.min(grid.width, (gx + 0.5) * grid.cellSize),
    y: Math.min(grid.height, (gy + 0.5) * grid.cellSize),
  }
}

export function getCellState(grid: ExplorationGrid, gx: number, gy: number): CellState {
  if (gx < 0 || gy < 0 || gx >= grid.cols || gy >= grid.rows) return CELL_BLOCKED
  const raw = grid.states[cellIndex(grid, gx, gy)] ?? CELL_UNKNOWN
  if (raw === CELL_FREE) return CELL_FREE
  if (raw === CELL_BLOCKED) return CELL_BLOCKED
  return CELL_UNKNOWN
}

export function setCell(
  grid: ExplorationGrid,
  gx: number,
  gy: number,
  state: CellState,
  confidence: number,
  tick: number,
): void {
  if (gx < 0 || gy < 0 || gx >= grid.cols || gy >= grid.rows) return
  const idx = cellIndex(grid, gx, gy)
  grid.states[idx] = state
  grid.confidences[idx] = clamp(confidence, 0, 1)
  grid.lastSeenTicks[idx] = state === CELL_UNKNOWN ? -1 : tick
}

/**
 * Mark all grid cells overlapping an axis-aligned rectangle (including thin
 * walls narrower than cellSize).
 */
export function markRectCells(
  grid: ExplorationGrid,
  position: Point,
  width: number,
  height: number,
  state: CellState,
  confidence: number,
  tick: number,
): void {
  const minGx = clamp(Math.floor(position.x / grid.cellSize), 0, grid.cols - 1)
  const maxGx = clamp(Math.floor(Math.max(position.x, position.x + width - EPSILON) / grid.cellSize), 0, grid.cols - 1)
  const minGy = clamp(Math.floor(position.y / grid.cellSize), 0, grid.rows - 1)
  const maxGy = clamp(Math.floor(Math.max(position.y, position.y + height - EPSILON) / grid.cellSize), 0, grid.rows - 1)
  for (let gy = minGy; gy <= maxGy; gy++) {
    for (let gx = minGx; gx <= maxGx; gx++) {
      const idx = cellIndex(grid, gx, gy)
      const prevState = grid.states[idx] ?? CELL_UNKNOWN
      const prevConf = grid.confidences[idx] ?? 0
      if (state === CELL_UNKNOWN || state !== prevState || confidence >= prevConf || tick >= (grid.lastSeenTicks[idx] ?? -1)) {
        setCell(grid, gx, gy, state, confidence, tick)
      }
    }
  }
}

export function markCircleFree(
  grid: ExplorationGrid,
  center: Point,
  radius: number,
  confidence: number,
  tick: number,
): void {
  const safeRadius = Math.max(0, radius)
  const minGx = clamp(Math.floor((center.x - safeRadius) / grid.cellSize), 0, grid.cols - 1)
  const maxGx = clamp(Math.floor((center.x + safeRadius) / grid.cellSize), 0, grid.cols - 1)
  const minGy = clamp(Math.floor((center.y - safeRadius) / grid.cellSize), 0, grid.rows - 1)
  const maxGy = clamp(Math.floor((center.y + safeRadius) / grid.cellSize), 0, grid.rows - 1)
  for (let gy = minGy; gy <= maxGy; gy++) {
    for (let gx = minGx; gx <= maxGx; gx++) {
      const c = cellCenter(grid, gx, gy)
      if (Math.hypot(c.x - center.x, c.y - center.y) <= safeRadius + grid.cellSize * 0.25) {
        setCell(grid, gx, gy, CELL_FREE, confidence, tick)
      }
    }
  }
  const own = worldToCell(grid, center)
  setCell(grid, own.gx, own.gy, CELL_FREE, confidence, tick)
}

export interface RayGridTraceResult {
  readonly traversedBlockedCells: { gx: number; gy: number; point: Point }[]
  readonly hitCellWasFree: boolean
  readonly hitCell: { gx: number; gy: number } | null
}

/**
 * Amanatides & Woo grid traversal along a visibility ray. Marks interior cells
 * strictly before a hit point as free and reports contradictions with prior
 * cell states.
 */
export function traceRayIntoGrid(
  grid: ExplorationGrid,
  origin: Point,
  end: Point,
  hit: boolean,
  confidence: number,
  tick: number,
): RayGridTraceResult {
  const traversedBlockedCells: { gx: number; gy: number; point: Point }[] = []
  const startCell = worldToCell(grid, origin)
  const endCell = worldToCell(grid, end)
  const dx = end.x - origin.x
  const dy = end.y - origin.y
  const totalDist = Math.hypot(dx, dy)

  let gx = startCell.gx
  let gy = startCell.gy
  const stepX = dx > EPSILON ? 1 : dx < -EPSILON ? -1 : 0
  const stepY = dy > EPSILON ? 1 : dy < -EPSILON ? -1 : 0
  const tDeltaX = stepX !== 0 ? grid.cellSize / Math.abs(dx) : Infinity
  const tDeltaY = stepY !== 0 ? grid.cellSize / Math.abs(dy) : Infinity
  let tMaxX =
    stepX > 0
      ? ((gx + 1) * grid.cellSize - origin.x) / dx
      : stepX < 0
        ? (gx * grid.cellSize - origin.x) / dx
        : Infinity
  let tMaxY =
    stepY > 0
      ? ((gy + 1) * grid.cellSize - origin.y) / dy
      : stepY < 0
        ? (gy * grid.cellSize - origin.y) / dy
        : Infinity

  const maxSteps = Math.abs(endCell.gx - startCell.gx) + Math.abs(endCell.gy - startCell.gy) + 2
  const stopAtEndCell = hit && totalDist > EPSILON

  for (let step = 0; step < maxSteps; step++) {
    if (gx < 0 || gy < 0 || gx >= grid.cols || gy >= grid.rows) break
    const isEndCell = gx === endCell.gx && gy === endCell.gy
    if (stopAtEndCell && isEndCell) break

    const idx = cellIndex(grid, gx, gy)
    const prevState = grid.states[idx] ?? CELL_UNKNOWN
    if (prevState === CELL_BLOCKED) {
      traversedBlockedCells.push({ gx, gy, point: cellCenter(grid, gx, gy) })
    }
    setCell(grid, gx, gy, CELL_FREE, Math.max(confidence, prevState === CELL_FREE ? (grid.confidences[idx] ?? 0) : 0), tick)

    if (isEndCell) break
    if (tMaxX < tMaxY) {
      if (tMaxX > 1 + EPSILON) break
      tMaxX += tDeltaX
      gx += stepX
    } else if (tMaxY < tMaxX) {
      if (tMaxY > 1 + EPSILON) break
      tMaxY += tDeltaY
      gy += stepY
    } else {
      if (tMaxX > 1 + EPSILON && tMaxY > 1 + EPSILON) break
      tMaxX += tDeltaX
      tMaxY += tDeltaY
      gx += stepX
      gy += stepY
    }
  }

  let hitCellWasFree = false
  let hitCell: { gx: number; gy: number } | null = null
  if (hit) {
    hitCell = endCell
    const hitIdx = cellIndex(grid, endCell.gx, endCell.gy)
    hitCellWasFree = (grid.states[hitIdx] ?? CELL_UNKNOWN) === CELL_FREE
  }
  return { traversedBlockedCells, hitCellWasFree, hitCell }
}

/**
 * Returns true if segment origin -> end enters and exits the rectangle before
 * ending (proving no solid obstacle currently occupies that interior).
 */
export function rayPassesThroughRect(origin: Point, end: Point, rect: WorldObject): boolean {
  const dx = end.x - origin.x
  const dy = end.y - origin.y
  let enter = 0
  let exit = 1
  for (const axis of ['x', 'y'] as const) {
    const start = axis === 'x' ? origin.x : origin.y
    const delta = axis === 'x' ? dx : dy
    const low = axis === 'x' ? rect.position.x : rect.position.y
    const high = low + (axis === 'x' ? rect.width : rect.height)
    if (Math.abs(delta) <= 1e-15) {
      if (start <= low || start >= high) return false
    } else {
      const inv = 1 / delta
      let t1 = (low - start) * inv
      let t2 = (high - start) * inv
      if (t1 > t2) {
        const tmp = t1
        t1 = t2
        t2 = tmp
      }
      if (t1 > enter) enter = t1
      if (t2 < exit) exit = t2
      if (enter > exit) return false
    }
  }
  return enter >= 0 && exit < 1 - EPSILON && exit >= enter
}

function isFrontierCell(grid: ExplorationGrid, gx: number, gy: number, minConfidence: number): boolean {
  const idx = cellIndex(grid, gx, gy)
  if ((grid.states[idx] ?? CELL_UNKNOWN) !== CELL_FREE) return false
  if ((grid.confidences[idx] ?? 0) < minConfidence) return false
  const neighbors: readonly (readonly [number, number])[] = [
    [gx + 1, gy],
    [gx - 1, gy],
    [gx, gy + 1],
    [gx, gy - 1],
  ]
  for (const [nx, ny] of neighbors) {
    if (nx < 0 || ny < 0 || nx >= grid.cols || ny >= grid.rows) continue
    if ((grid.states[cellIndex(grid, nx, ny)] ?? CELL_UNKNOWN) === CELL_UNKNOWN) return true
  }
  return false
}

function hasObstacleClearance(
  p: Point,
  width: number,
  height: number,
  clearance: number,
  solidObstacles: readonly WorldObject[],
): boolean {
  if (p.x < clearance || p.x > width - clearance || p.y < clearance || p.y > height - clearance) return false
  for (const obs of solidObstacles) {
    if (distanceToRect(p, obs) < clearance) return false
  }
  return true
}

/**
 * Deterministically cluster free cells adjacent to unknown cells into
 * exploration frontiers. Reads strictly from the agent's own grid and known
 * solid obstacles.
 */
export function discoverFrontiersFromGrid(
  grid: ExplorationGrid,
  solidObstacles: readonly WorldObject[],
  fromPosition: Point,
  minCellConfidence: number,
  options?: FrontierOptions,
): Frontier[] {
  const clearance = Math.max(0, options?.clearance ?? 0)
  const minCells = Math.max(1, Math.floor(options?.minCells ?? 1))
  const maxResults = Math.max(1, Math.floor(options?.maxResults ?? 32))
  const sizeWeight = options?.sizeWeight ?? grid.cellSize * 0.5
  const requireReachable = options?.requireReachable ?? true

  const total = grid.cols * grid.rows
  const frontierMask = new Uint8Array(total)
  for (let gy = 0; gy < grid.rows; gy++) {
    for (let gx = 0; gx < grid.cols; gx++) {
      if (isFrontierCell(grid, gx, gy, minCellConfidence)) {
        frontierMask[cellIndex(grid, gx, gy)] = 1
      }
    }
  }

  const visited = new Uint8Array(total)
  const clusters: Frontier[] = []

  for (let gy = 0; gy < grid.rows; gy++) {
    for (let gx = 0; gx < grid.cols; gx++) {
      const startIdx = cellIndex(grid, gx, gy)
      if (frontierMask[startIdx] !== 1 || visited[startIdx] === 1) continue

      const queue: number[] = [startIdx]
      visited[startIdx] = 1
      let sumX = 0
      let sumY = 0
      let minGx = gx
      let maxGx = gx
      let minGy = gy
      let maxGy = gy
      const members: { gx: number; gy: number; point: Point }[] = []

      for (let head = 0; head < queue.length; head++) {
        const idx = queue[head]
        if (idx === undefined) continue
        const cgx = idx % grid.cols
        const cgy = Math.floor(idx / grid.cols)
        const point = cellCenter(grid, cgx, cgy)
        members.push({ gx: cgx, gy: cgy, point })
        sumX += point.x
        sumY += point.y
        if (cgx < minGx) minGx = cgx
        if (cgx > maxGx) maxGx = cgx
        if (cgy < minGy) minGy = cgy
        if (cgy > maxGy) maxGy = cgy

        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue
            const nx = cgx + dx
            const ny = cgy + dy
            if (nx < 0 || ny < 0 || nx >= grid.cols || ny >= grid.rows) continue
            const nIdx = cellIndex(grid, nx, ny)
            if (frontierMask[nIdx] === 1 && visited[nIdx] !== 1) {
              visited[nIdx] = 1
              queue.push(nIdx)
            }
          }
        }
      }

      if (members.length < minCells) continue
      const avgX = sumX / members.length
      const avgY = sumY / members.length

      let bestClear: { gx: number; gy: number; point: Point; dist: number } | null = null
      let bestAny: { gx: number; gy: number; point: Point; dist: number } | null = null
      for (const m of members) {
        const dist = Math.hypot(m.point.x - avgX, m.point.y - avgY)
        const betterAny =
          bestAny === null ||
          dist < bestAny.dist - EPSILON ||
          (Math.abs(dist - bestAny.dist) <= EPSILON && (m.gy < bestAny.gy || (m.gy === bestAny.gy && m.gx < bestAny.gx)))
        if (betterAny) bestAny = { ...m, dist }
        if (hasObstacleClearance(m.point, grid.width, grid.height, clearance, solidObstacles)) {
          const betterClear =
            bestClear === null ||
            dist < bestClear.dist - EPSILON ||
            (Math.abs(dist - bestClear.dist) <= EPSILON &&
              (m.gy < bestClear.gy || (m.gy === bestClear.gy && m.gx < bestClear.gx)))
          if (betterClear) bestClear = { ...m, dist }
        }
      }

      const chosen = bestClear ?? bestAny
      if (!chosen) continue
      const reachable = bestClear !== null
      if (requireReachable && !reachable) continue

      const distance = Math.hypot(chosen.point.x - fromPosition.x, chosen.point.y - fromPosition.y)
      const score = Math.log1p(members.length) * sizeWeight - distance
      clusters.push({
        id: `frontier:${minGx}_${minGy}`,
        centroid: { x: chosen.point.x, y: chosen.point.y },
        cellCount: members.length,
        distance,
        score,
        reachable,
        bounds: {
          minX: minGx * grid.cellSize,
          minY: minGy * grid.cellSize,
          maxX: Math.min(grid.width, (maxGx + 1) * grid.cellSize),
          maxY: Math.min(grid.height, (maxGy + 1) * grid.cellSize),
        },
      })
    }
  }

  clusters.sort((a, b) =>
    b.score - a.score ||
    a.distance - b.distance ||
    byLexicalId(a.id, b.id))
  return clusters.slice(0, maxResults)
}
