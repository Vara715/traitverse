import type { FeatureSnapshot } from '@traitverse/schema/index'
import { LIMITS } from '@traitverse/schema/index'
import { canonicalJson, fnv1a32 } from '../replay/checksum'
import { copy } from '../simulation/model'
import type { Run } from '../simulation/run'
import { UncertaintyTimeline } from './schedule'
import type { UncertaintyEvent } from './schedule'
import { UncertaintyWorld } from './world'

/** One timeline for worker, headless, replay and the detailed lifecycle reader. */
export class WorldLifecycle {
  readonly world: UncertaintyWorld
  private readonly timeline: UncertaintyTimeline
  private history: UncertaintyEvent[] = []
  private active: NonNullable<FeatureSnapshot['uncertainty']>['active'] = null
  checksum: string

  constructor(run: Run) {
    const controls = run.features!.options.uncertainty
    const settings = controls.world ?? { mode: 'moderate' as const }
    this.world = new UncertaintyWorld(run, settings)
    this.timeline = new UncertaintyTimeline(run.id, settings, controls.environmentVariability)
    this.checksum = fnv1a32(canonicalJson(settings))
  }

  advance(run: Run, interval: number) {
    this.record(run, this.timeline.advance(run.tick, interval, this.world))
  }

  settle(run: Run) {
    this.record(run, this.timeline.settle(run.tick, run.objects, run.ended))
  }

  private record(run: Run, event: UncertaintyEvent | null) {
    if (!event) return
    const { agentId, tick, kind, startTick, target, phase, expiresAt, category, probability, draw, recipients } = event
    const view = { kind, startTick, target, expiresAt, category, probability, draw, recipients: [...recipients] }
    this.active = phase === 'started' ? { agentId, ...view } : null
    run.features!.record(tick, agentId, { type: 'uncertaintyLifecycle', phase, ...view })
    this.checksum = fnv1a32(this.checksum + canonicalJson(event))
    if (this.history.length === LIMITS.frameEvents) this.history.shift()
    this.history.push(copy(event))
  }

  snapshot() {
    return { lifecycleChecksum: this.checksum, active: this.active }
  }

  drain() {
    const events = this.history
    this.history = []
    return events
  }
}
