# Uncertainty in a simulation run

Use `createUncertaintySimulation(config, runId, settings)` from [the core uncertainty entry point](../../../packages/core/src/uncertainty.ts). The ordinary simulation and worker keep their existing behavior. The opt-in driver uses the same `Run`, action registry, sensor, snapshots, commands, named streams and feature port.

Set `runtime.v3.experiments.uncertainty` to true and supply the existing four unit controls in `runtime.v3.uncertainty`. A positive `environmentVariability` scales the probabilities below. Its shared default is zero. The other three controls do not generate world changes. With the switch off, mode disabled, or zero variability, there are no draws, uncertainty samples, lifecycle entries or world writes.

## Settings

[Settings validation](../../../packages/schema/src/uncertainty.ts) accepts five modes. When the experiment is enabled and the caller omits settings, the driver uses moderate.

| Mode | Chance per eligible decision round at full variability | Severity | Duration limit in ticks | Cooldown in ticks |
| --- | ---: | ---: | ---: | ---: |
| disabled | 0 | 0 | — | — |
| low | 0.025 | 0.25 | 120 | 300 |
| moderate | 0.08 | 0.5 | 180 | 180 |
| high | 0.2 | 0.75 | 240 | 90 |
| custom | 0–1 for each kind | 0–1 | 1–1,800 | 0–3,600 |

An example with advanced settings follows.

```ts
const simulation = createUncertaintySimulation(config, 'run:valley', {
  mode: 'custom',
  probabilities: {
    temporaryRoute: 0.1, resourceChange: 0.08, obstacleVariation: 0,
    discovery: 0.15, interactionOpportunity: 0.1, minorSetback: 0.02,
  },
  severity: 0.5, durationTicks: 120, cooldownTicks: 90,
  eligibleObjectIds: ['ford', 'spring', 'marker'],
})
simulation.step()
const changes = simulation.uncertaintyEvents()
```

An omitted allowlist considers all initial scenario IDs. An empty list excludes everything. Duplicate and unknown references are errors. Optional `individualModifiers` contains `enabled` and a list of `entries` with unique roster `agentId` values and signed `adjustment` values from −0.5 to 0.5. Only explicit enablement changes the probability. Multiply by one plus the adjustment for favorable changes and one minus it for setbacks, then cap at one. This changes the triggering actor's chance. The resulting object state is shared.

## What changes

| Category | Kind | Eligible change |
| --- | --- | --- |
| Environment | temporaryRoute | Open an unbound closed gate. |
| Environment | obstacleVariation | Temporarily deactivate an unbound solid wall. |
| Environment | resourceChange | Make an inactive resource available. |
| Opportunity | discovery | Activate a dormant checkpoint as a visible destination. |
| Opportunity | interactionOpportunity | Activate a dormant puzzle or rest site in contact with a character who can use its bound action. |
| Setback | minorSetback | Briefly deactivate an unoccupied active resource or rest site outside a current commitment. |

The [world adapter](../../../packages/core/src/uncertainty/world.ts) excludes goals, switches, objective and runtime references, scheduled objects, and objects controlled by other actions. For interaction opportunities it checks observed predicates, contact, current capabilities, energy, action locks, cooldowns and the authoritative execution evaluator against a detached proposal. Only `EffectSchema`-validated `setObjectActive` changes are committed. A normal action must still be selected and pass execution checks to consume an opportunity. Nothing writes stats, capabilities, memories, goals, results, scores or rankings directly.

## Timing, perception and replay

The scoped driver runs the world phase immediately before `Run.step()`. It skips an accepted stop. Queued edits and normal actions can supersede the change that tick. On decision ticks 1, 7, 13 and so on, rotate through the sorted active roster. Use the observer's ordinary range and line of sight to find eligible objects in content ID order. A single actor-owned `world` draw selects a uniform candidate and tests the fractional remainder against its chance. Zero-probability kinds are excluded. The feature port records the original draw. The subsequent normal sensor sweep supplies all character knowledge. The lifecycle stream is for replay and inspection only.

Only one change can be active. Its scheduled duration is the ceiling of severity times the duration limit, capped at 60 ticks for setbacks. Zero severity disables generation. Expiry precedes new generation. If a character occupies a returning solid, emit one deferred event and retry the closure each tick until clear. This safety delay can exceed the scheduled duration. Cooldown follows restoration. A consumed, removed or replaced object cancels the inverse write and retains the original cooldown deadline.

`uncertaintyEvents()` drains a separate 256-entry queue. Each record identifies the run, observer, sequence, target, kind, category, draw, probability, severity, start, scheduled expiry, transition tick and committed effect if any. Phases are `started`, `deferred`, `expired`, `superseded` and `ended`. A terminal run freezes the final world. Snapshot reads and draining do not affect the schedule.

Use the entire version 1 `uncertaintyRun` record with this driver's `restore()`. The strict shared V3 schema has no preset or lifecycle fields, so the companion record keeps the settings and lifecycle checksum alongside the shared replay or save. `serializeReplay()` omits pending work and stream state. `serialize()` preserves them. Restore rebuilds the accepted prefix, checks checkpoints, lifecycle and any saved stream words, and replaces the session only after validation. Replaying from tick zero recovers evicted events. The stock V1 replay reader cannot reproduce this additional phase on its own.

## Verification

Run the [native scheduler fixtures](../../../tests/v3/luck/native.spec.mjs) with `node --test tests/v3/luck/native.spec.mjs`. With workspace dependencies provisioned, run `pnpm exec vitest run tests/v3/luck/uncertainty.test.ts` for the [simulation integration fixtures](../../../tests/v3/luck/uncertainty.test.ts).
