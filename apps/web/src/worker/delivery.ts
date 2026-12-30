import { TICKS_PER_SECOND } from '@traitverse/schema/index'
import type { SpeedMultiplier } from './scheduler'

export function presentationStride(speed: SpeedMultiplier): number {
  return Math.ceil(TICKS_PER_SECOND * speed / 60)
}

// Transport controls are negotiated outside the V1 simulation protocol.
// Count scheduled frames across run changes, since old messages still occupy
// the same FIFO. Request-correlated frames use the client's request bound.
export const ENABLE_FRAME_WINDOW = 'traitverse:enableFrameWindow'
export const CONSUMED_FRAME_BATCH = 'traitverse:consumedFrameBatch'
export const FRAME_BATCH = 4
export const FRAME_WINDOW = 2 * FRAME_BATCH
export const MAX_PENDING_REQUESTS = 256

export function isScheduledFrame(message: unknown): boolean {
  return typeof message === 'object' && message !== null
    && Object.getOwnPropertyDescriptor(message, 'type')?.value === 'frame'
    && Object.getOwnPropertyDescriptor(message, 'requestId')?.value === null
}
