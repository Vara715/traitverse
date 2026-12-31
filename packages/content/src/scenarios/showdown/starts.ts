import { shuffleStartingOrder } from '@traitverse/content/characters/index'
import type { StartPoint } from '@traitverse/content/characters/index'

export type ShowdownStartArrangement = 'fixed' | 'rotate' | 'random'

export const SHOWDOWN_START_ARRANGEMENTS: readonly ShowdownStartArrangement[] = Object.freeze([
  'fixed',
  'rotate',
  'random',
])

export const SHOWDOWN_DEFAULT_START_ARRANGEMENT: ShowdownStartArrangement = 'rotate'
export const SHOWDOWN_DEFAULT_ROTATION_OFFSET = 1

export interface ShowdownStartOptions {
  readonly arrangement: ShowdownStartArrangement
  readonly seed: number
  readonly rotationOffset?: number
}

export interface ShowdownStartAssignment {
  readonly templateId: string
  readonly slotIndex: number
  readonly position: StartPoint
}

export function normalizeStartRotation(offset: number, count: number): number {
  if (!Number.isFinite(offset)) return 0
  const rounded = Math.trunc(offset)
  return ((rounded % count) + count) % count
}

export function resolveShowdownStartOrder(
  characterIds: readonly string[],
  arrangement: ShowdownStartArrangement,
  seed: number,
  rotationOffset = SHOWDOWN_DEFAULT_ROTATION_OFFSET,
): readonly string[] {
  if (arrangement === 'random') return shuffleStartingOrder(characterIds, seed >>> 0)
  if (arrangement === 'rotate') {
    const offset = normalizeStartRotation(rotationOffset, characterIds.length)
    return Object.freeze([
      ...characterIds.slice(characterIds.length - offset),
      ...characterIds.slice(0, characterIds.length - offset),
    ])
  }
  return Object.freeze([...characterIds])
}

export function assignShowdownStarts(
  characterIds: readonly string[],
  slots: readonly StartPoint[],
  options: ShowdownStartOptions,
): readonly ShowdownStartAssignment[] {
  if (characterIds.length !== slots.length) {
    throw new RangeError(`Expected ${characterIds.length} start slots, received ${slots.length}`)
  }
  const seenPositions = new Set<string>()
  for (const slot of slots) {
    const key = `${slot.x}:${slot.y}`
    if (seenPositions.has(key)) throw new Error(`Duplicate start slot at (${slot.x}, ${slot.y})`)
    seenPositions.add(key)
  }
  const order = resolveShowdownStartOrder(
    characterIds,
    options.arrangement,
    options.seed,
    options.rotationOffset,
  )
  return Object.freeze(order.map((templateId, index) => ({
    templateId,
    slotIndex: index,
    position: slots[index]!,
  })))
}

export function describeStartArrangement(arrangement: ShowdownStartArrangement): string {
  if (arrangement === 'random') return 'Seeded random slots'
  if (arrangement === 'rotate') return 'Rotating slots'
  return 'Fixed slots'
}
