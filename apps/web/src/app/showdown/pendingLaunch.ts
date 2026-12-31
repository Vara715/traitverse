import type { SpeedMultiplier } from '../../worker/scheduler'
import type { ShowdownSetupState } from './showdownModel'

export interface PendingShowdownLaunch {
  readonly state: ShowdownSetupState
  readonly autoLaunch: boolean
  readonly initialSpeed: SpeedMultiplier
}

let pending: PendingShowdownLaunch | null = null

export function requestShowdownLaunch(request: PendingShowdownLaunch): void {
  pending = request
}

export function consumeShowdownLaunch(): PendingShowdownLaunch | null {
  const current = pending
  pending = null
  return current
}

export function peekShowdownLaunch(): PendingShowdownLaunch | null {
  return pending
}
