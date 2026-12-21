# Architecture of the first obstacle run

Quick Start builds its configuration from the content catalog. The first-course headless test loads the shipped scenario JSON independently and checks that the two validated configurations match. Both entry points use the same core. The table records package ownership. [Current verification status](../DEVELOPMENT_STATE.md)

The parity tests drain events after each headless step and observe every browser worker frame before the UI bounds its event feed. They check run identity, contiguous sequence numbers and nondecreasing ticks. The SHA-256 input is one compact UTF-8 JSON event per line, including the final newline. Each object has lexically sorted keys. Arrays retain their order and numbers retain JSON precision. The verified per-launch run ID is omitted from each digest record. Terminal snapshots, finish events and visible competition ranks are checked separately. [First-course gate](../HANDOFF.md#first-course-gate--2026-12-21)

The headless timing comparison uses the worker scheduler’s clock interface. Elapsed time determines when whole ticks run. Each emitted snapshot also enters the renderer’s `SnapshotInterpolator`. The test varies how often it samples positions at a fixed playback speed and compares terminal coordinates and the full event history with direct core execution. The browser comparison additionally requires a working Phaser backend and the rendered results table.

| Owner and proposed location | Responsibility and boundary |
| --- | --- |
| Contracts and content · `packages/schema/`, `packages/content/`, `content/` | Schema owns versioned Zod types for config, commands, snapshots, events and replay. Content depends on schema and supplies validated, immutable templates. |
| Authoritative simulation · `packages/core/` | Accept validated inputs through `createSimulation(config)`. Own world state, seeded decisions, collisions, goal crossings, ties and DNF. Expose `dispatch`, `step`, `snapshot`, `events`, `serialize` and `restore`. Import only schema. |
| Worker transport · `apps/web/src/worker/` | Own one core per run and the typed UI bridge. Validate requests, sequence commands, schedule whole ticks and send detached snapshots and ordered events with run ID and tick. Reset assigns a new run ID so clients can discard late replies. |
| Rendering · `packages/renderer/` | Phaser draws and interpolates snapshots, controls the camera and reports input via callbacks. Its only internal dependency is schema. |
| Web UI and persistence · `apps/web/src/` outside `worker/` | React owns Quick Start, controls, inspection and results. A web storage adapter owns IndexedDB, migrations and validated imports/exports. Save original configs separately from replays. Replays hold the engine version, initial config, seed, tick-stamped commands and periodic snapshots/checksums. Core has no storage dependency. |
| Integration · root workspace, CI, `tests/` | Own the workspace manifests, lockfile, scripts and cross-package checks. Compare the headless fixture with the browser run through Quick Start. |

The integration owner alone updates DEVELOPMENT_STATE.md, HANDOFF.md, this architecture and the ADRs. Agree on the versioned schema and worker messages before parallel implementation. Give each independent task its own worktree and nonoverlapping paths from the table. Package owners return diffs and test results to the integration owner, who verifies the combined run and records the milestone.

For the first run, Quick Start sends one validated course config with the six templates and seed to the worker. Phaser consumes positions from snapshots. The results view uses the client’s retained first goal crossings and terminal event to display the finish order and end reason. The browser comparison checks these displayed values after the worker ends.

## Tick and completion rules

The core advances one integer tick of 1/30 s per step. In order, apply queued commands, update timers, perceive within range and occlusion, score feasible actions from observations and memory, resolve intentions, integrate movement and collisions, update memory, evaluate goals and emit events. Retain decision factors for the inspector. Use serializable seeded streams for generation and decisions, deterministic route ties, radius clearance and bounded movement substeps. Rotate stable-ID priority by tick for simultaneous conflicts.

Record each agent’s first goal crossing. Equal finish ticks tie and agents unfinished at the limit receive DNF. Pause stops ticks, single-step advances one and speed changes scheduling. A skipped drawing cannot drop a finish event. Reset allocates fresh runtime state from the immutable templates and seed. Compare two runs sharing a config to catch mutation or state leakage. [Fixed-tick decision](adr/0001-authoritative-core.md)
