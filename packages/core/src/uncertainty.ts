import { RunIdSchema, parseConfiguration } from '@traitverse/schema/index'
import type { CommandEnvelope, Configuration, RunId } from '@traitverse/schema/index'
import { parseUncertaintyRecord, parseUncertaintySettings } from '@traitverse/schema/uncertainty'
import { canonicalJson, fnv1a32 } from './replay/checksum'
import { committedReplay, rebuild, save } from './simulation/replay'
import { Run } from './simulation/run'

export { sampleUncertainty } from './uncertainty/world'
export type { UncertaintyEvent } from './uncertainty/schedule'
export { parseUncertaintyRecord, parseUncertaintySettings }
export type { UncertaintyKind, UncertaintyRecord, UncertaintySettings } from '@traitverse/schema/uncertainty'

type Settings = ReturnType<typeof parseUncertaintySettings>

function configured(config: Configuration, world: Settings) {
  const runtime = config.runtime
  const v3 = runtime?.v3
  if (!v3?.uncertainty) return config
  return parseConfiguration({ ...config, runtime: { ...runtime, v3: {
    ...v3, uncertainty: { ...v3.uncertainty, world },
  } } })
}

/** Compatibility facade for callers that consume full uncertainty lifecycle records. */
export function createUncertaintySimulation(config: Configuration, runId: RunId = 'run:local',
  settings?: Settings) {
  const initial = parseConfiguration(config)
  const embedded = initial.runtime?.v3?.uncertainty?.world
  let policy = parseUncertaintySettings(settings ?? embedded ?? { mode: 'moderate' })
  let run = new Run(settings ? configured(initial, policy) : initial, RunIdSchema.parse(runId))
  const record = (local: boolean) => parseUncertaintyRecord({
    kind: 'uncertaintyRun', version: 1, settings: policy,
    simulation: local ? save(run) : committedReplay(run),
    lifecycleChecksum: run.worldLifecycle?.checksum ?? fnv1a32(canonicalJson(policy)),
  })
  return {
    get mapRevision() { return run.mapRevision },
    step: () => run.step(),
    dispatch: (command: CommandEnvelope) => run.dispatch(command),
    snapshot: () => run.snapshot(),
    telemetry: () => run.telemetry(),
    events: () => run.drain(),
    uncertaintyEvents: () => run.worldLifecycle?.drain() ?? [],
    serialize: () => record(true),
    serializeReplay: () => record(false),
    restore(input: unknown) {
      const saved = parseUncertaintyRecord(input)
      const next = rebuild(saved.simulation)
      const embedded = next.config.runtime?.v3?.uncertainty?.world
      const checksum = next.worldLifecycle?.checksum ?? fnv1a32(canonicalJson(saved.settings))
      if (checksum !== saved.lifecycleChecksum || (embedded && canonicalJson(embedded) !== canonicalJson(saved.settings))) {
        throw new Error('Uncertainty lifecycle mismatch')
      }
      policy = parseUncertaintySettings(saved.settings)
      run = next
    },
    reset(id: RunId) {
      if (id === run.id) throw new Error('Reset requires a fresh run ID')
      run = new Run(run.config, RunIdSchema.parse(id))
    },
  }
}
