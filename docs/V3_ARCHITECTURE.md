# V3 simulation contracts

**Phase C candidate · 2026-12-31.** The [Phase C checkpoint](v3/milestones/phase-c.md) integrates world actions, [environment mechanics](v3/milestones/environment.md), and [social systems](v3/milestones/social.md) into `Run` (`EnvironmentDirector`, `v3.environment`, engine `1.2.0`), building on the [Phase B intelligence checkpoint](v3/milestones/phase-b.md) (engine `1.1.0`). The [contract gate](#contract-gate) and the [existing integration gate](V3_DEVELOPMENT_PLAN.md#7-integrated-stabilization-checkpoint--2026-12-30) remain open.

## Authority and compatibility

The worker schedules calls to the synchronous ES2022 core. A run advances at 30 logical ticks per second. Only the validated initial configuration, accepted tick commands, seeded streams and compiled deterministic simulation code can affect outcomes. Rendering, clocks, frame stride, telemetry polling, networks, provider output and persistent UI settings have no role in a step. Authoring can produce declarative content before launch. The existing recorded policy identity and artifact checks still apply.

Use the [schema barrel](../packages/schema/src/index.ts) for wire data and [core barrel](../packages/core/src/index.ts) for simulation APIs. The optional extension has its own version, currently 1. V3 names the product milestone. The configuration, replay, worker protocol and share envelope retain their V1 tags. The replay writer and recorder use engine `1.2.0` when `config.environment`, `socialKnowledge`, or enabled `worldActions` overrides are configured, engine `1.1.0` when any other Phase B intelligence flag is enabled, and engine `1.0.0` for all other runs. The exact reader checks this pairing. Old projection-only recordings with enabled intelligence flags and readable checkpoints support snapshot playback.

| Boundary | Reader and ownership | Migration and limits |
| --- | --- | --- |
| Scenario and stored scenario | `parseConfiguration` validates `Configuration.runtime.v3` under runtime version 1. `ScenarioRecordSchema`, share import, worker start and replay embed that same configuration. | 256 KiB, 2–10 characters, 256 objects, 64 actions, 64 traits, 16 objectives. Leave absent fields absent. Resolve defaults on a detached, frozen copy with `resolveV3Options`. No IndexedDB upgrade. |
| Snapshot | `parseSnapshot` accepts the original shape or a versioned `v3` projection. `Run.snapshot()` detaches all values. `legacySnapshot` validates and removes the projection from a copy. | Match the exact agent set, run and time. Current views only, with a bounded feature event tail. No RNG words, callbacks, maps, plans or mutable memory stores. Never checksum a downgraded projection. |
| Replay | `parseReplay` accepts the initial configuration, ordered command journal and increasing checkpoints. Full canonical snapshots including any extension are covered by the existing FNV-1a checksum. | 4 MiB, 108,000 ticks, 8,192 commands, 128 checkpoints. Exact playback reconstructs and compares. Unsupported runtime or engine versions may allow readable snapshot-only playback. An unknown replay format cannot play. A checksum checks consistency. It cannot authenticate the source. |
| Local save | `parseSimulationSave` also accepts a replay prefix alone and the legacy optional `continuation`. Enabled saves carry `saveVersion` and ordered `streams` together. Pending commands must belong to the next tick. | Same 4 MiB total. Rebuild in a fresh Run, check checkpoints and stream words, restore pending work and sequence counters, then replace the live run. Reject mismatches atomically. Export only `serializeReplay()` for worker restore and sharing. Internal subsystem serialization is diagnostic and incomplete for resume. |
| Worker and batch | `parseWorkerRequest` and `parseWorkerResponse` check run and tick correlation. Batch jobs take their options from the job configuration. | 5 MiB per message, 256 frame events. Existing transport windows and error handling remain in force. No second set of worker flags. |
| Tournament | `buildTournamentCarryover` reconstructs a terminal replay and projects allowlisted catalog traits and action summaries. `parseTournamentCarryover` validates the result. The next configuration embeds it as `tournament.previous`. | One preceding round only, same tournament and exact roster by template ID, fresh run ID, at most 1,024 rounds. A disabled category must be empty. Exclude transient state, social reports, raw episodes, world state, scores, commands, and RNG. Applying priors belongs to the future learning and evolution implementations. |

All import entry points use plain compact JSON with the existing UTF-8, depth (40), node (250,000), property (64) and dense array (8,192) checks before recursive interpretation. Use the boundary parsers for untrusted bytes or objects. Reject unknown operations, nonfinite values, extra fields, accessors, functions, reserved keys, incompatible versions, duplicate IDs and broken references. Content names and descriptions are inert text. World actions refer to an existing offered action and target. They cannot supply handlers, expressions, scripts or module names. Never pass imported data to a decision hook. V1 predicates and effects remain the only authored rule language.

## Stable identity and random draws

A template ID persists through slot rotation and tournament rounds. Its actor ID is `agent:<templateId>`. World instances use `object:<contentId>`. Use content IDs in catalogs and prefixed IDs in runtime views. Resolve references by ID, never by array position, label or color. Run IDs scope ticks and command sequences. A V1 event is identified by run and sequence. A feature event has its own sequence scoped to the run and feature history. The decision key is run, agent and decision tick. Batch jobs retain seed and rotation and add the round to tournament run IDs. Compare IDs in ascending UTF-16 code-unit order without locale collation.

Each actor owns a [NamedStreams](../packages/core/src/random/named.ts) bank. `decision` uses the historical key `agent:<templateId>` for utility jitter and exploration. All other names use `v3/1/<name>/agent:<templateId>`. The registry reserves `perception`, `choice`, `execution`, `learning`, `evolution`, `social` and `world`. World draws here are actor-scoped interactions. A future global environment process needs a separately versioned owner. Derivation starts at seed XOR 0x811c9dc5, applies FNV-1a with Math.imul by 16777619 over key code units, then uses the unsigned result as Mulberry32 state. Seed and words include both uint32 endpoints. No parent draw, run ID, slot, wall time or enumeration index enters the key.

Allocate lazily, draw only at a documented eligible operation, and use stable target order. Disabled features, inspectors, serialization and explanations consume zero draws. Each serialized bank contains a version, owner, seed and exactly eight uint32 words within 2 KiB. The registry order and vectors are pinned in [native tests](../tests/v3/contracts/native.spec.mjs). Reordering another stream's calls cannot advance this stream.

## Step order and extension points

[Run.advance](../packages/core/src/simulation/run.ts) owns the following order. [TICK_PHASES](../packages/schema/src/v3/keys.ts) names the integration points. The two decision phases run together per actor. Existing social and action learning callbacks stay at their original call sites.

1. **Commands and resources** increment the tick and apply queued commands by increasing sequence. An accepted stop evaluates the roster and terminates immediately, skipping ordinary work. Otherwise refresh timed resources. On decision ticks sample any configured range reduction once per active observer. Advance or expire the eligible world change using that same range, then decrement durations.
2. **Social and decay** deliver messages, integrate clues, settle commitments and record their outcomes, then decay learning and check emergence for each actor.
3. **Perception and decision** run on ticks 1, 7, 13 and every sixth tick thereafter. In sorted active actor order, freeze the adaptive profile for this round, sense, update beliefs and collect an intention. All offers precede execution. Preserve the existing feasible-action checks, tie handling and incumbent margin.
4. **Actions** resolve reservations in sorted roster order rotated by decision round modulo roster size. Apply social or registered actions and record immediate outcomes. Invalidate affected geometry once per committed change.
5. **Movement and outcomes** steer in roster order rotated by tick minus one modulo roster size. Filter inactive actors after rotation. Record stuck and confirmed movement outcomes. Future feedback must not rescore earlier offers in the same round.
6. **Decision events, objectives and termination** project decision explanations from the recorded decision, stage the ordinary decision events, evaluate resource timers, zones, crossings, goal learning and end conditions. A terminal event is last.
7. **Checkpoint and publish** sample any due checkpoint, then publish staged events in emission order. Repeated snapshot reads do not advance time, record events or change the next decision.

[FeaturePorts](../packages/core/src/simulation/features.ts) defines synchronous input and output types for trusted implementations. Each call gets run ID, tick, agent ID and resolved settings plus a read-only input. Return one typed proposal or null. Lead integration owns phase placement, random draws, validation, commit and event stamping. The uncertainty and explanation ports stamp samples and decisions. RunFeatures also projects validated learning outcomes, state signals and trait transitions. The lifecycle adapter tracks the current world change beyond event eviction. All implementations are compiled into core.

| Experiment | Phase and input | Output and bounds |
| --- | --- | --- |
| uncertainty | Perception, choice, execution or world interaction, named draw and unit noise or failure controls | One bounded sample. All four controls default to zero. |
| traits | Before scoring, configured assignments and signed weights | Trait change with cause and before/after intensities in [0,1]. Up to 64 unique IDs. Preserve the original template. |
| transientStates | Decay or outcomes, elapsed ticks and six unit values | One stat change. Energy, morale, focus, frustration, confidence and commitment reset per run. Default maximum change 0. |
| learning | Outcome, action, signed reward and prior value | Signed action estimate, confidence and sample count. Rate 0, retention 1. Up to 64 projected aggregates per actor, existing 512 context ceiling. |
| evolution | Prior evidence and current trait intensity at a learning boundary | Trait delta bounded by the configured maximum, default 0. Evidence threshold 1–112 and positive tick cooldown. |
| socialKnowledge | Social delivery, subject, sender, observed and received ticks, relay count and confidence | Applied reports only in views, newest 32 per agent, default TTL 240 ticks and 2 relays. Direct reports have zero relays. No hidden world query. |
| worldActions | Action execution, registered action ID, target object ID and draw | Applied, failed or blocked outcome. At most 64 overrides. Use existing handler, predicate, effects and reservations. Enabled targets are protected from live removal. |
| explanations | Decision event, recorded feasible selection and observations | Selected utility, nine signed factors and optional recorded contributions or null, option count and first 8 observed subjects. No additional scoring. |
| tournament | Terminal round, tournament ID and round | Round completion and opt-in carryover summaries as specified above. No recursive history. |

All experiments default to false, including when parameters are present. Existing `adaptive`, capabilities, rulesets, emergence, learning and policy options retain their legacy meanings. `buildFeatureExperimentPlan` validates explicit overrides once before seed and slot expansion. Up to 100,000 jobs use the same resolved configuration fields. Feature history evicts the oldest entry first at `explanations.history` (default 16, maximum 64 per run). It never renumbers the V1 outbox or displaces goal and terminal events. A consumer that misses entries can detect a sequence gap. Consumers needing a full trace must replay the journal from the start.

## Write ownership after the gate

Paths below are relative to the repository. Within a team scope, use focused modules and colocated tests. A shared change goes to the lead for review and integration. These assignments do not grant additional workspace access.

| Workstream | Exclusive implementation scope |
| --- | --- |
| Perception and uncertainty | `packages/core/src/perception/**`, `packages/core/src/memory/beliefs/**`, new uncertainty helpers in `packages/core/src/decision/uncertainty/**` |
| Traits and transient state | `packages/core/src/personality/**`, `packages/content/src/characters/**` |
| Learning and evolution | `packages/core/src/learning/**`, `packages/core/src/memory/episodic/**` |
| Social knowledge | `packages/core/src/social/**`, `packages/core/src/memory/shared/**`, `packages/core/src/actions/social/**` |
| World actions | `packages/core/src/interactions/**`, `packages/core/src/world/**`, `packages/core/src/actions/execute.ts`, `packages/content/src/validation/**` |
| Decision explanations | `packages/core/src/decision/evidence.ts`, new `packages/core/src/decision/explanations/**` |
| Experiments and tournament | `packages/analytics/src/experiments.ts`, `packages/analytics/src/tournament.ts`, new analytics modules under `packages/analytics/src/tournament/**` |

**Lead only** owns all `packages/schema/**`, package barrels and manifests, core `simulation/**`, `random/**`, `replay/**`, `decision/kernel.ts`, `decision/utility.ts`, `actions/registry.ts`, content catalog assembly, analytics `plan.ts`, `types.ts` and record assembly. Also reserve web `replays/**`, `storage/**`, `sharing/**`, `simulation-client/**`, `worker/**` and `batch-worker/protocol.ts` under `apps/web/src/`, plus shared contracts, verification scripts, docs and handoff. Renderer, UI and provider changes are separate work. Unlisted orchestration or cross-scope changes need a lead integration patch.

## Contract gate

Run `node scripts/v3/verify.mjs contracts-native` for dependency-free vectors, rotation and phase checks. On a provisioned verifier run `node scripts/v3/verify.mjs contracts` followed by `node scripts/v3/verify.mjs static`. Require all cases to execute and pass, including legacy schema, core, replay, first-course and [round-trip fixtures](../tests/v3/contracts/roundtrip.test.ts). Check the default seed 20261220 at tick 390 with 279 events and digest `d61b1815b472aef60f8d1eade079b44106400e699ceee7f023a90e2c71e92e2b`. Record the exact candidate and results in the integration ledger. Keep the existing baseline and release gates independent.
