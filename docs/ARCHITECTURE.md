# Architecture of the first obstacle run

Quick Start and the headless test will use the same validated course, six character templates, seed and simulation step. The integration branch currently contains the design. Both uncommitted workspace scaffolds declare web, schema, core, content and renderer packages. Their setup UI and verification status are recorded in [development state](../DEVELOPMENT_STATE.md#implementation-found-outside-this-branch). The table assigns responsibility for completing the slice.

| Owner and proposed location | Responsibility and boundary |
| --- | --- |
| Contracts and content · `packages/schema/`, `packages/content/`, `content/` | Schema owns versioned Zod types for config, commands, snapshots, events and replay. Content depends on schema and supplies validated, immutable templates. |
| Authoritative simulation · `packages/core/` | Accept validated inputs through `createSimulation(config)`. Own world state, seeded decisions, collisions, goal crossings, ties and DNF. Expose `dispatch`, `step`, `snapshot`, `events`, `serialize` and `restore`. Import only schema. |
| Worker transport · `apps/web/src/worker/` | Own one core per run and the typed UI bridge. Validate requests, sequence commands, schedule whole ticks and send detached snapshots and ordered events with run ID and tick. Reset assigns a new run ID so clients can discard late replies. |
| Rendering · `packages/renderer/` | Phaser draws and interpolates snapshots, controls the camera and reports input via callbacks. Its only internal dependency is schema. |
| Web UI and persistence · `apps/web/src/` outside `worker/` | React owns Quick Start, controls, inspection and results. A web storage adapter owns IndexedDB, migrations and validated imports/exports. Save original configs separately from replays. Replays hold the engine version, initial config, seed, tick-stamped commands and periodic snapshots/checksums. Core has no storage dependency. |
| Integration · root workspace, CI, `tests/` | Own the workspace manifests, lockfile, scripts and cross-package checks. Compare the headless fixture with the browser run through Quick Start. |

The integration owner alone updates DEVELOPMENT_STATE.md, HANDOFF.md, this architecture and the ADRs. Agree on the versioned schema and worker messages before parallel implementation. Give each independent task its own worktree and nonoverlapping paths from the table. Package owners return diffs and test results to the integration owner, who verifies the combined run and records the milestone.

For the first run, Quick Start sends one validated course config with the six templates and seed to the worker. The headless test passes that fixture directly to the same core. Phaser consumes positions from snapshots. The results view consumes ordered core events, including each first goal crossing and the run’s termination tick, so a slow frame cannot change the rankings. The profile workspace already declares schema dependencies in core, content and renderer. Its web manifest still needs the workspace imports when those packages expose implementations.

## Tick and completion rules

The core advances one integer tick of 1/30 s per step. In order, apply queued commands, update timers, perceive within range and occlusion, score feasible actions from observations and memory, resolve intentions, integrate movement and collisions, update memory, evaluate goals and emit events. Retain decision factors for the inspector. Use serializable seeded streams for generation and decisions, deterministic route ties, radius clearance and bounded movement substeps. Rotate stable-ID priority by tick for simultaneous conflicts.

Record each agent’s first goal crossing. Equal finish ticks tie and agents unfinished at the limit receive DNF. Pause stops ticks, single-step advances one and speed changes scheduling. A skipped drawing cannot drop a finish event. Reset allocates fresh runtime state from the immutable templates and seed. Compare two runs sharing a config to catch mutation or state leakage. [Fixed-tick decision](adr/0001-authoritative-core.md)
