# Traitverse Architecture

Traitverse separates declarative content, deterministic simulation, Web Worker scheduling, Phaser rendering, local persistence/replay/sharing, experiment analytics, and offline asset delivery into strict package boundaries. Quick Start and headless tests load the same validated scenario configuration and execute the same simulation core. [Current development state](../DEVELOPMENT_STATE.md) · [MVP acceptance matrix](acceptance/mvp.md)

## Package ownership and dependency graph

```mermaid
flowchart TD
  Schema["packages/schema (Zod contracts)"]
  Content["packages/content + content/ (maps, traits, validation, generation)"]
  Core["packages/core (pure ES2022 fixed-tick engine)"]
  Renderer["packages/renderer (Phaser 3 + interpolation)"]
  Analytics["packages/analytics (plans, stats, policy eval, exports)"]
  AiProviders["packages/ai-providers (opt-in consent, validation, proxy/desktop)"]
  Desktop["apps/desktop (minimal Tauri 2 wrapper)"]
  Web["apps/web (React UI, create, gallery, editor, replays, sharing, capture, settings)"]
  SimWorker["apps/web/src/worker (simulation.worker.ts, policy.worker.ts)"]
  ExpWorker["apps/web/src/batch-worker (experiment.worker.ts)"]

  Content --> Schema
  Core --> Schema
  Renderer --> Schema
  Analytics --> Core
  Analytics --> Schema
  SimWorker --> Core
  SimWorker --> Schema
  ExpWorker --> Analytics
  ExpWorker --> Core
  Web --> AiProviders
  Web --> Analytics
  Web --> Content
  Web --> Core
  Web --> Renderer
  Web --> Schema
  Web --> SimWorker
  Web --> ExpWorker
  Desktop -. "wraps apps/web/dist" .-> Web
```

| Owner and location | Responsibility and boundary |
| --- | --- |
| Contracts · `packages/schema/` | Versioned Zod schemas (`configuration`, `runOptions`, `traits`, `replay`, `worker`, `rules`, `runtime`, `lifecycle`, `shared`), limits, and `CreateSimulation`. Imports only `zod`; runtime requires ES2022 only. |
| Content & validation · `packages/content/`, `content/` | Validated immutable catalogs for all seven modes (`obstacle-course`, `coop-gate`, `maze-puzzle`, `resource-survival`, `resource-competition`, `long-term-progression`, `custom-sandbox`) plus variants (`clue-puzzle`, `incentive-coop`, `incentive-solo`), `extensions.ts` authoring rules, built-in/custom traits, presets, geometry & reachability validators, and deterministic procedural generators (`lanes`, `gauntlet`, `courtyard`). Imports only schema. |
| Authoritative simulation · `packages/core/` | Synchronous core created via `createSimulation(config, runId?)`. Owns world state, PRNG streams, perception, belief memory, trait-weighted utility decisions, bounded planning, episodic learning, emergence (including deduplicated `runtime.emergence` rules), social messaging/alliances, physics/collision sweeps, multi-mode objectives/teams/elimination/recovery, optional tabular Q-learning policies (`learning/policies`), and V1 replay/FNV-1a checksums (`canonicalJson` + `fnv1a32`). Imports only schema; rejects browser and Node globals via TypeScript guard. |
| Rendering & capture · `packages/renderer/`, `apps/web/src/capture/` | Phaser 3 (`WEBGL`/`CANVAS` auto) arena view, `SnapshotInterpolator`, camera controls, Spectator vs. Agent knowledge views, dialogue bubbles, presentation layouts (standard/cinematic/9:16), and local video capture (`webm`/`mp4` when browser codecs exist). |
| Experiment analytics & policy evaluation · `packages/analytics/` | Explicit seed-set expansion, physical start-slot rotation, per-run metric extraction, Wilson score and normal confidence intervals, paired policy-vs-heuristic evaluation (`policy-evaluation/`), and RFC 4180 CSV / versioned JSON / Markdown exporters. |
| Optional AI providers · `packages/ai-providers/`, `services/ai-proxy/`, `apps/web/src/ai/` | Opt-in, local-only by default provider contracts with per-transmission consent receipts, bounded JSON/rule validation, secret scanning, desktop secret-store bridge (`__TRAITVERSE_DESKTOP_AI__`), non-secret replay provenance sidecars, and dialogue paraphrase overrides. |
| Simulation & policy workers · `apps/web/src/worker/`, `apps/web/src/simulation-client/` | Dedicated module Web Workers (`simulation.worker.ts` and `policy.worker.ts`). `simulation.worker.ts` runs one core per run ID, `TickScheduler` (`0.5×`–`10×`, lag reporting), detached snapshots and ordered event frames, plus a `MessagePort` telemetry side-channel feeding inspector views and `ModeStandings`. `policy.worker.ts` trains bounded sample tabular Q-policies off the main thread. |
| Batch worker pool · `apps/web/src/batch-worker/` | Bounded ES module Web Worker pool (`experiment.worker.ts`, default `clamp(hardwareConcurrency, 1, 4)`), cooperative cancellation with grace-period watchdog, and guaranteed worker disposal. Falls back to cooperative direct mode when `Worker` is unavailable. |
| Web UI, gallery, settings & storage · `apps/web/src/` | React 19 + Tailwind CSS v4 + Zustand + Recharts. `AppShell` hosts `Setup & Demo`, `Create` (procedural + optional AI), `Gallery` (local fallback + opt-in `services/gallery`), `Editor` (drag-and-drop + rules panel), `Replays` (with mode/policy/generation metadata), `Sharing`, `Experiments`, and `Settings` (display prefs, session Q-policy, desktop/bridge status). `storage/` wraps IndexedDB v2 (`settings`, `templates`, `scenarios`, `replays`, legacy `preferences`); `AppShell` queues v2 opening before legacy `idb-keyval` reads. |
| Desktop shell · `apps/desktop/` | Dependency-free `@traitverse/desktop` workspace member wrapping `apps/web/dist/` in Tauri 2 with zero plugins/custom IPC commands, `window.__TRAITVERSE_DESKTOP__ = true`, strict CSP (`media-src: 'blob:'`), and same-origin `blob:` download filtering (`.json`, `.csv`, `.webm`, `.mp4`). |
| Offline & static hosting · `apps/web/vite.config.ts`, `apps/web/src/offline/`, `apps/web/public/sw.js` | Base-path normalization (`VITE_BASE_PATH`), ES module worker output (`worker.format: 'es'`), scope-aware HTML/bundle asset discovery, service-worker registration (`<base>/sw.js`), cache inspection/warmup/clear helpers, and `OfflineStatusBadge`. |
| Integration & verification · root manifests, `tests/` | Workspace manifests, reconciled `pnpm-lock.yaml`, CI, acceptance/native/bundle/policy/smoke/Quick Start parity/benchmark suites, and state docs. |

The integration owner maintains `DEVELOPMENT_STATE.md`, `HANDOFF.md`, this document, and the ADRs. Concurrent package tasks should run in separate worktrees with non-overlapping paths.

## Simulation tick and completion rules

The core advances one integer tick of `1/30 s` per step ([ADR 0001](adr/0001-authoritative-core.md), [ADR 0002](adr/0002-contracts.md)):

1. Apply staged commands (edits or `stop`) in strictly increasing sequence order.
2. Update timers and perceive within range and occlusion against pre-interaction state.
3. Score feasible actions from observations, belief memory, personality dimensions, bounded planning, and learning estimates ([decision model](decision-model.md), [personality](personality.md), [learning](learning.md)).
4. Resolve intentions in rotating tick order, validate predicates/costs/reservations, and integrate movement with swept collisions.
5. Update memory, learning, social deliveries/alliances, objectives, and emit ordered events with decision provenance.

First `goalCrossed` ticks determine competition ranking; equal finish ticks tie (`=1`), and unfinished agents at `tickLimit` or manual `stop` receive `DNF`. Pause stops ticks, single-step advances one tick, and speed changes only scheduler cadence so skipped renders never drop events. Reset allocates fresh state with a new `runId` from immutable templates and seed.

> **Objective-adapter status:** When `Configuration.runtime.ruleset` is present, `ScenarioObjectives.evaluateRoster` (`packages/core/src/simulation/objectives.ts`) wires teams, `teamRule`, zone elimination/recovery rules, and long-duration event bounds into `evaluateObjectivesTick` and streams `RankingReport` snapshots to `ModeStandings`. When `runtime.ruleset` is omitted (such as canonical Quick Start `obstacle-course`), the legacy per-actor objective adapter retains `teams: []`, `teamRule: null`, and `eliminationWhen: null` for backwards parity.

## Parity and replay verification

Parity tests drain events after each headless step and observe every browser worker frame before UI truncation. They verify run identity, contiguous sequence numbers, and nondecreasing ticks. The event-history SHA-256 hashes compact UTF-8 JSON events (one per line, trailing newline, lexically sorted keys, preserved array order, per-launch `runId` omitted). [First-course gate](../HANDOFF.md#first-course-gate--2026-12-21)

The timing comparison drives `TickScheduler` with an explicit clock and feeds emitted snapshots into `SnapshotInterpolator`, varying sampling cadence (including 1× stride 1, 10× stride 1, and 10× stride 4) while asserting identical event digests and terminal positions. Replays embed `replayVersion`, `engineVersion`, `initialConfig` (with `seed`), tick-stamped `commands`, and up to 128 FNV-1a checksummed checkpoints ([replay guide](replay.md)).

## Static hosting base paths, workers, and offline caching

1. **Build-time base path** (`apps/web/vite.config.ts`): reads `VITE_BASE_PATH`, validates/normalizes it with `normalizeHostingBasePath` (`apps/web/src/offline/basePath.ts`), defaults to `'/'`, accepts `'./'`, absolute subpaths (e.g. `'/traitverse/'`), or `http(s)` origin URLs, and rejects traversal (`..`), protocol-relative (`//`), query strings, hashes, backslashes, credentials, and unsupported schemes.
2. **Worker URLs**: both `simulation.worker.ts` and `experiment.worker.ts` are created via `new Worker(new URL(..., import.meta.url), { type: 'module' })` with `worker.format: 'es'`, so Vite rewrites worker URLs using the configured `base`.
3. **Service worker registration** (`apps/web/src/offline/register.ts`): resolves `scriptUrl` and `scope` from `import.meta.env.BASE_URL` via `resolveServiceWorkerUrls`, producing `/sw.js` + `/` at root, `/traitverse/sw.js` + `/traitverse/` on a subpath, or falling back to `./sw.js` + `./` if assets live on a cross-origin CDN.
4. **Asset discovery** (`apps/web/src/offline/discovery.ts`): enforces same-origin, scope-pathname prefix, traversal rejection, `/sw.js` exclusion, and `2048`-character cap while extracting HTML assets, `new URL(..., import.meta.url)`, dynamic `import()`, and base-prefixed `assets/...` references. Runtime `CACHE_URLS` warmup caches loaded resources within scope.
5. **Known `apps/web/public/sw.js` limits**: `sw.js` uses `self.registration.scope` and `self.location.href` (subpath compatible), but rejects raw URLs longer than `2048` characters (breaking offline reload of long `#scenario=v1.` URLs) and its internal `assetPathRegex` only matches `(?:\/|\.\.?\/)?assets/...` literals in static arrays (dynamic `import()`, `new URL(..., import.meta.url)`, and runtime `CACHE_URLS` warmup cover subpath chunks).

See [docs/deployment/static-hosting.md](deployment/static-hosting.md) for deployment headers, MIME requirements, and verification steps.

## Related documents

- [ADR 0001 · Authoritative core](adr/0001-authoritative-core.md)
- [ADR 0002 · Versioned contracts](adr/0002-contracts.md)
- [ADR 0003 · Phases 5–7 integration](adr/0003-phases-5-7-integration.md)
- [Content schema & transport protocol](content-schema.md)
- [Personality model](personality.md) · [Decision model](decision-model.md) · [Learning & emergence](learning.md)
- [Replay, persistence & sharing](replay.md) · [Batch experiments & analytics](experiments.md)
- [Optional AI providers](ai-providers.md) · [Optional learning policies](policy-evaluation.md)
- [Gallery](gallery.md) · [Desktop packaging](desktop.md)
- [Static hosting & deployment](deployment/static-hosting.md) · [MVP release notes](releases/mvp-notes.md)
