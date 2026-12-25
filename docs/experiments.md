# Seeded batch experiments and measured analytics

This document describes the headless batch experiment pipeline, bounded worker pool, statistical definitions, dashboard views, and CSV/JSON exports implemented under:

- `packages/analytics/src/` — experiment planning, physical start-slot rotation, per-run metric extraction, uncertainty calculations, batch aggregation, and CSV/JSON serialization.
- `apps/web/src/batch-worker/` — cooperative headless runner, Web Worker entrypoint (`experiment.worker.ts`), typed worker protocol, and bounded worker pool (`pool.ts`).
- `apps/web/src/experiments/` — Recharts analytics dashboard (`ExperimentsDashboard`), charts, filterable/paginated run tables, runner hook, and browser download helpers.

> **Integration note.** Mounting `ExperimentsDashboard` into `apps/web/src/App.tsx` (for example behind a setup navigation toggle or route) is intentionally left to the integration owner because `apps/web/src/App.tsx` is outside this task's write scope. The dashboard module and Web Worker chunk both compile cleanly under `tsc -b`, pass `oxlint`, and bundle with Vite (`experiment.worker.ts` emits as a standalone module worker asset).

## Seed sets, start rotation, and run identity

`buildExperimentPlan` (`packages/analytics/src/plan.ts`) expands an explicit seed set and rotation list into deterministic `ExperimentJob` entries:

- **Seeds**: `parseSeedSet` accepts arrays of integers or strings containing comma/space/semicolon-separated values and inclusive ranges (`20261220-20261236`). Seeds are validated to integers in `[0, 4294967295]` and deduplicated in order.
- **Rotated starts**: for each rotation `r ∈ [0, startCount - 1]`, `createStartAssignments` shifts every character from its baseline start index `i` to slot `(i + r) % startCount` and assigns the **physical coordinates** of `scenario.starts[(i + r) % startCount]` to that character's `templateId`. `baselineTemplateId` records which template originally held that physical slot.
- **Run IDs**: every job receives a unique `RunIdSchema`-compatible identifier: `run:exp-<index4>-s<seed>-r<rotation>`.
- **100+ run presets**: the dashboard defaults to `20261220-20261236` across all 6 rotations (**102 runs**) and includes one-click presets for `100 runs (100×1)` and `12 runs (2×6 smoke)`.

## Bounded worker pool, cancellation, and cleanup

`startExperimentBatch` / `runExperimentBatch` (`apps/web/src/batch-worker/pool.ts`) executes jobs in a bounded pool:

- **Pool sizing**: `maxWorkers` defaults to `clamp(navigator.hardwareConcurrency, 1, 4)` (2 when unavailable), clamped to `[1, 16]` and capped at `plan.runCount`.
- **Modes**:
  - `worker` / `auto` (browser): spawns module Web Workers via `new Worker(new URL('./experiment.worker.ts', import.meta.url), { type: 'module' })`.
  - `direct` (Node / fallback when `Worker` is undefined): interleaves concurrent `runExperimentJob` calls using cooperative event-loop yields (`yieldEveryMs`).
  - Custom `createWorker`: injectable factory implementing `BatchWorkerLike` for deterministic lifecycle and fault-injection tests.
- **Protocol** (`apps/web/src/batch-worker/protocol.ts`): `init` / `ready`, `run`, `progress`, `result`, `cancel`, `dispose` / `disposed`, and `error`.
- **Cooperative cancellation**:
  1. Immediately stops dispatching queued jobs and records every remaining queued job as `status: 'cancelled'`, `started: false`, `partial: false`, `ticksSimulated: 0`, `cancelledAtTick: null`.
  2. Sends `{ type: 'cancel', runId }` to each active worker; `runHeadlessSimulation` checks the abort signal between cooperative yields and returns a labelled partial record (`status: 'cancelled'`, `started: true`, `partial: true`, `cancelledAtTick: ticksSimulated`).
  3. Starts a `cancelGraceMs` (default 250 ms) watchdog per active worker. If a worker does not settle in time, the pool terminates it and synthesizes a partial cancelled record from the latest reported `progress.tick` (or a queued cancelled record if tick `0`).
  4. Never overwrites a `completed` or `incomplete` record that finished before cancellation settled.
- **Cleanup guarantees**: every worker receives `dispose` (when healthy), has listeners removed, and is terminated with `worker.terminate()`. On settle, `result.cleanup` reports `maxWorkers`, `workersCreated`, `workersReleased`, `activeWorkers === 0`, `queuedCancelled`, and `disposed === true`. The `useExperimentRunner` hook also cancels and releases active workers on unmount.

## Run status classification

| Status | `terminal` | `partial` | Meaning |
| --- | :---: | :---: | --- |
| `completed` | `true` | `false` | Core emitted `ended` with `reason: 'completed'` (all agents finished). |
| `incomplete` | `true` | `false` | Core emitted `ended` with `reason: 'tickLimit'` or `'stopped'` before all agents finished. |
| `cancelled` (mid-run) | `false` | `true` | Cancelled after starting (`ticksSimulated > 0`); `cancelledAtTick` records stop tick. |
| `cancelled` (queued) | `false` | `false` | Cancelled before starting (`started: false`, `ticksSimulated: 0`). |
| `failed` | `false` | `ticksSimulated > 0` | Exception, invalid config, or worker crash; `error` holds the truncated message. |

## Metrics, denominators, and uncertainty calculations

The dashboard charts, Agent Summary table, and default exports compute all outcome metrics strictly from **completed runs** (`status === 'completed'`). Non-completed records remain visible in the run status counters, warning banner, filterable Runs table, opt-in CSV exports, and separated JSON export sections.

| Metric group | Numerator / measurement | Denominator | Uncertainty |
| --- | --- | --- | --- |
| Batch completion / status rates | Count of records with each status (`completed`, `incomplete`, `partial`, `cancelled`, `failed`) | Planned runs (`plan.runCount`) | Wilson score CI |
| Agent win rate | Runs where `agent.rank === 1` (includes shared rank-1 ties) | Completed runs containing the agent | Wilson score CI |
| Top-tie / any-tie rates | Completed runs with `winners.length > 1` or `tieGroups.length > 0` | Completed runs | Wilson score CI |
| Agent DNF rate (aggregate API) | Terminal runs where `agent.status === 'dnf'` | Terminal runs containing the agent | Wilson score CI |
| Completion time | Run `terminalTick` for completed runs | Completed runs | Sample SD (`n - 1`), normal CI |
| Finish tick | Agent's first `goalCrossed` tick | Finished appearances in completed runs | Sample SD (`n - 1`), normal CI |
| Start-slot balance | Wins (`rank === 1`) and finish ticks grouped by physical `startIndex` | Completed agent starts in that slot | Wilson score CI / normal CI |
| Progress final & progress area | Normalized distance-to-goal `[0, 1]` at end and time-averaged trapezoidal integral over `[firstTick, lastTick]` | Completed runs (dashboard) or terminal runs (aggregate API) | Sample SD (`n - 1`), normal CI |
| Energy metrics | Final, minimum, mean, and delta energy across sampled snapshots | Completed runs (dashboard) or terminal runs (aggregate API) | Sample SD (`n - 1`), normal CI |
| Action mix & pacing | Decision counts, selected actions, null selections, categories (`move`, `wait`, `rest`, `resource`, `puzzle`, `switch`, `interact`, `other`), and 10 normalized time buckets | Selected actions / completed runs | Exact counts & shares |
| Resource consumption | Resources initially active and observed `active === false` at end snapshot | Observed resource instances | Wilson score CI |
| Evolution series | Mean progress, mean energy, and finished agent share per sampled tick | Completed runs contributing at that tick (`runs` reported in tooltip) | Mean across contributing runs |
| Alliances / reports | Decision observations with `source.type === 'report'` and directed `from -> to` edges | Completed runs (dashboard) or terminal runs (aggregate API) | Counts / Wilson CI |

### Uncertainty formulas (`packages/analytics/src/uncertainty.ts`)

- **Proportions (`wilsonInterval`)**: Wilson score interval at confidence `c ∈ (0, 1)` (selectable `90%`, `95%`, `99%` in the dashboard; default `95%`):
  - `z = Φ⁻¹(1 - (1 - c) / 2)` via Acklam's rational approximation.
  - `denom = 1 + z² / n`, `center = (p + z² / (2n)) / denom`, `margin = (z · √((p(1-p) + z²/(4n)) / n)) / denom`.
  - Clamped to `[0, 1]`. Returns `value: null, lower: null, upper: null` when `n === 0`.
- **Continuous summaries (`summarize`)**:
  - Sample variance uses `n - 1` (`sd = √(Σ(xᵢ - x̄)² / (n - 1))`).
  - `stderr = sd / √n`, interval `x̄ ± z · stderr` (normal approximation).
  - Returns `sd: null, stderr: null, lower: null, upper: null` when `n < 2`, and `mean: null` when `n === 0`.

## CSV and JSON exports (`packages/analytics/src/export.ts`)

All CSV output uses RFC 4180 escaping (`csvCell`).

- **`runsToCsv` (`Runs CSV`)**: one row per run with `run_id`, `seed`, `rotation`, `start_assignments`, `status`, `end_reason`, `terminal`, `partial`, `completed`, `incomplete`, `cancelled`, `failed`, `ticks_simulated`, `terminal_tick`, `cancelled_at_tick`, `winners`, `top_tie`, `tie_groups`, `finish_ticks`, `ranks`, `agent_statuses`, progress, energy, action category counts, alliance report counts, resources, and `error`. Defaults to `status === 'completed'` only unless `includeIncomplete`, `includePartial`, `includeCancelled`, or `includeFailed` are enabled.
- **`agentMetricsToCsv` (`Agent CSV`)**: one row per `(run, agent)` pair carrying the run traceability columns and per-agent start slot, finish tick, rank, tie flag, progress, energy, action counts, and reports given/received. Uses the same completed-only default and opt-in flags.
- **`agentAggregatesToCsv` (`Summary CSV`)**: one row per agent matching the dashboard summary table and Recharts bars (wins, Wilson CI bounds, denominator, ties, top ties, finish tick stats and CI, progress, energy, resource actions, decisions, reports, confidence).
- **`buildExperimentJsonExport` / `experimentToJson` (`Export JSON`)**: versioned `traitverse.experiment-json` envelope (`exportVersion: 1`) containing:
  - `metadata`: scenario, seeds, rotations, `plannedRuns`, counts per status, explicit `denominators`, and `uncertainty` policy.
  - `aggregate`: computed strictly from **completed runs**.
  - `records`: **completed** `RunRecord` entries only.
  - Separated excluded arrays and `sections`: `incompleteRuns`, `partialRuns`, `cancelledRuns`, `failedRuns`.

## Observed 102-run verification (Node)

Executed `buildExperimentPlan` (`20261220-20261236`, 17 seeds × 6 rotated starts = **102 runs**) through `runExperimentBatch` (`mode: 'direct'`, `maxWorkers: 4`, `sampleInterval: 60`, `yieldEveryMs: 50`) on the Tri-Lane Obstacle Course:

- **Elapsed**: 43.9 s (43,878 ms).
- **Counts**: 102 planned, 102 terminal, **69 completed**, **33 incomplete** (tick limit reached before all six finished), 0 cancelled, 0 failed, 0 partial.
- **Cleanup**: `maxWorkers: 4`, `workersCreated: 4`, `workersReleased: 4`, `activeWorkers: 0`, `queuedCancelled: 0`, `disposed: true`.
- **Completion time (completed, n = 69)**: mean `401.9` ticks, median `355`, range `259–901`, SD `140.7`, 95% CI `[368.7, 435.1]`.
- **Top ties**: `1 / 69` (`1.45%`; Ada and Vex tied for rank 1 once, so total rank-1 wins = 70 across 69 completed runs).
- **Actions (terminal, n = 102)**: 38,579 decisions and selections (`move`: 22,013, `wait`: 9,379, `other`: 6,501, `puzzle`: 204, `switch`: 204, `resource`: 201, `rest`: 77, `interact`: 0).
- **Resources & alliances**: 200 resources consumed; 0 report observations (sight-only core).
- **Start-slot win distribution (completed, n = 69)**: slot 0: 35 (mean finish `220.7`), slot 5: 25 (`198.0`), slot 1: 6 (`218.4`), slot 2: 3 (`252.1`), slot 4: 1 (`354.2`), slot 3: 0 (`280.1`).
- **Agent win distribution (completed, n = 69)**: Koda 22 (`31.9%`), Sol 15 (`21.7%`), Vex 12 (`17.4%`, 1 top tie), Mira 9 (`13.0%`), Ada 8 (`11.6%`, 1 top tie), Lin 4 (`5.8%`).
- **Exports**: completed-only `runsToCsv` emitted 69 rows, `agentMetricsToCsv` emitted 414 rows (`69 × 6`), `agentAggregatesToCsv` emitted 6 rows, and `buildExperimentJsonExport` reported `plannedRuns: 102`, `completedRecords: 69` with non-completed records separated.

## Limitations

- **Alliances / reports**: `packages/core` currently emits `sight` observations during course simulations (`observation.source.type === 'sight'`), so real course batches record `0` report observations and empty alliance edges unless report-emitting runs are supplied.
- **Normal-approximation CIs on small `n`**: continuous confidence intervals use `z` rather than Student's `t` distribution; interpret intervals with small `n` cautiously.
- **Browser execution**: headless simulation, worker pool lifecycle, cancellation, aggregation, exports, TypeScript checks, lint, SSR rendering, and Vite worker bundling are verified on Node; live Chromium UI execution and browser Web Worker execution were not run in this sandbox.
