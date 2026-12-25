import { distanceToRect, type Point, type Rect } from './geometry'

export interface FreeGrid {
  readonly width: number
  readonly height: number
  readonly step: number
  readonly cols: number
  readonly rows: number
  readonly clearance: number
  readonly free: Uint8Array
}

export interface ReachGrid {
  readonly grid: FreeGrid
  readonly reachable: Uint8Array
  readonly seedCells: readonly number[]
}

export function chooseGridStep(width: number, height: number, clearance: number, requested?: number): number {
  let step = requested !== undefined && Number.isFinite(requested) && requested > 0
    ? requested
    : Math.max(0.25, Math.min(1, clearance > 0 ? clearance : 1))
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return step
  const maxCells = 60_000
  while ((width / step) * (height / step) > maxCells) step *= 2
  return step
}

export function buildFreeGrid(
  width: number,
  height: number,
  clearance: number,
  blockers: readonly Rect[],
  requestedStep?: number,
): FreeGrid {
  const step = chooseGridStep(width, height, clearance, requestedStep)
  const cols = Math.max(1, Math.ceil(width / step))
  const rows = Math.max(1, Math.ceil(height / step))
  const free = new Uint8Array(cols * rows)
  for (let row = 0; row < rows; row += 1) {
    const y = (row + 0.5) * step
    for (let col = 0; col < cols; col += 1) {
      const x = (col + 0.5) * step
      if (x < clearance - 1e-9 || x > width - clearance + 1e-9) continue
      if (y < clearance - 1e-9 || y > height - clearance + 1e-9) continue
      const point = { x, y }
      let blocked = false
      for (const rect of blockers) {
        const distance = distanceToRect(point, rect)
        if (distance < clearance - 1e-9 || distance <= 1e-9) {
          blocked = true
          break
        }
      }
      if (!blocked) free[row * cols + col] = 1
    }
  }
  return { width, height, step, cols, rows, clearance, free }
}

function nearestFreeCell(grid: FreeGrid, point: Point, maxRadius: number): number | null {
  const baseCol = Math.floor(point.x / grid.step)
  const baseRow = Math.floor(point.y / grid.step)
  let best: number | null = null
  let bestDistance = Number.POSITIVE_INFINITY
  const ring = Math.max(1, Math.ceil(maxRadius / grid.step))
  for (let dr = -ring; dr <= ring; dr += 1) {
    for (let dc = -ring; dc <= ring; dc += 1) {
      const col = baseCol + dc
      const row = baseRow + dr
      if (col < 0 || row < 0 || col >= grid.cols || row >= grid.rows) continue
      const index = row * grid.cols + col
      if (!grid.free[index]) continue
      const cx = (col + 0.5) * grid.step
      const cy = (row + 0.5) * grid.step
      const distance = Math.hypot(cx - point.x, cy - point.y)
      if (distance < bestDistance) {
        bestDistance = distance
        best = index
      }
    }
  }
  return best
}

export function computeReachability(
  grid: FreeGrid,
  seeds: readonly Point[],
  maxSeedDistance?: number,
): ReachGrid {
  const reachable = new Uint8Array(grid.cols * grid.rows)
  const queue: number[] = []
  const seedCells: number[] = []
  const searchRadius = maxSeedDistance ?? Math.max(grid.step * 2, grid.clearance * 2)
  for (const seed of seeds) {
    const index = nearestFreeCell(grid, seed, searchRadius)
    if (index === null || reachable[index]) continue
    reachable[index] = 1
    queue.push(index)
    seedCells.push(index)
  }
  for (let head = 0; head < queue.length; head += 1) {
    const index = queue[head]!
    const col = index % grid.cols
    const row = Math.floor(index / grid.cols)
    if (col > 0) {
      const next = index - 1
      if (grid.free[next] && !reachable[next]) {
        reachable[next] = 1
        queue.push(next)
      }
    }
    if (col + 1 < grid.cols) {
      const next = index + 1
      if (grid.free[next] && !reachable[next]) {
        reachable[next] = 1
        queue.push(next)
      }
    }
    if (row > 0) {
      const next = index - grid.cols
      if (grid.free[next] && !reachable[next]) {
        reachable[next] = 1
        queue.push(next)
      }
    }
    if (row + 1 < grid.rows) {
      const next = index + grid.cols
      if (grid.free[next] && !reachable[next]) {
        reachable[next] = 1
        queue.push(next)
      }
    }
  }
  return { grid, reachable, seedCells }
}

export function isRectReachable(reach: ReachGrid, rect: Rect, tolerance: number): boolean {
  const grid = reach.grid
  const maxDistance = Math.max(tolerance, 0)
  const minCol = Math.max(0, Math.floor((rect.position.x - maxDistance) / grid.step))
  const maxCol = Math.min(grid.cols - 1, Math.floor((rect.position.x + rect.width + maxDistance) / grid.step))
  const minRow = Math.max(0, Math.floor((rect.position.y - maxDistance) / grid.step))
  const maxRow = Math.min(grid.rows - 1, Math.floor((rect.position.y + rect.height + maxDistance) / grid.step))
  for (let row = minRow; row <= maxRow; row += 1) {
    const y = (row + 0.5) * grid.step
    for (let col = minCol; col <= maxCol; col += 1) {
      if (!reach.reachable[row * grid.cols + col]) continue
      const x = (col + 0.5) * grid.step
      if (distanceToRect({ x, y }, rect) <= maxDistance + grid.step * 0.5) return true
    }
  }
  return false
}

export function isPointReachable(reach: ReachGrid, point: Point, tolerance: number): boolean {
  return isRectReachable(reach, { position: point, width: 0, height: 0 }, tolerance)
}

export function isCellReachableAt(reach: ReachGrid, point: Point): boolean {
  const grid = reach.grid
  const col = Math.floor(point.x / grid.step)
  const row = Math.floor(point.y / grid.step)
  if (col < 0 || row < 0 || col >= grid.cols || row >= grid.rows) return false
  return reach.reachable[row * grid.cols + col] === 1
}
