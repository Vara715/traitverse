# Traitverse MVP Release Notes (Candidate · Hold)

**Release status: Hold phases 2–4 (local candidate only; not authorized for external publication).**
**Verification baseline:** `2026-12-26` · Linux x86_64 · Node `v26.14.0` · pnpm `10.28.0` · Chromium `141.0.7390.37` (SwiftShader software WebGL)

These release notes reflect the verified evidence recorded in [docs/acceptance/mvp.md](../acceptance/mvp.md), [docs/benchmarks/ten-agents.md](../benchmarks/ten-agents.md), [DEVELOPMENT_STATE.md](../../DEVELOPMENT_STATE.md), and [HANDOFF.md](../../HANDOFF.md). Subsequent static-hosting base-path, documentation, licensing, and release-notes changes added in this worktree await verifier rebuild and re-verification.

## Included in this MVP candidate

### Simulation, scenarios, and controls (Phases 0–3)

- **Seeded setup & fairness controls**: 2–10 autonomous named circles (6 by default), seed validation (`0`–`4294967295`), randomized starting order, equal default capabilities or configured alternatives, equal-budget or unrestricted trait intensities, custom trait builder, and one-click Quick Start.
- **Deterministic fixed-tick core** (`packages/core/`): `1/30 s` integer ticks, range/occlusion perception, belief memory, trait-weighted utility decisions, bounded depth/node planning, contextual episodic learning, emergent traits (e.g. Pathfinder), social messaging/alliances with delayed clue integration, finite resources/recovery, swept collisions, ties (`=1`), and DNF outcomes.
- **Verified parity**: Quick Start matched the fresh core at tick `390`, `279` events, and digest `d61b1815b472aef60f8d1eade079b44106400e699ceee7f023a90e2c71e92e2b` across `1× stride 1`, `10× stride 1`, and `10× stride 4`. Native movement/bounds checks and social determinism (2,048 ticks, SHA-256 `d5854411a6cfb8fcd6eafe723421a1b7afeed1c25660f55fc838c257c15ee422`) passed.
- **Curated content**: `Tri-Lane Obstacle Course`, `Cooperative Gate Arena`, `Clue & Key Vault`, `Twin-Gate Relay (Cooperative Incentives)`, and `Twin-Gate Trials (Exploration & Persistence)`, plus `Tri-Lane Endurance` (unlimited ticks) and `Balanced Preset Lab` in the Scenario Browser.
- **Interactive editor & live edits**: palette drag/click placement, snapping, undo/redo, keyboard nudging, JSON envelope import/export, 12-tick test-play, and validated paused/live add/remove edits.
- **Phaser 3 arena & inspection**: camera fit/zoom/pan/follow, Spectator vs. Agent knowledge views, pause/step/resume/stop/restart, speed `0.5×`–`10×`, Ranking, Inspector, Messages, Events, and Results panels.

### Offline delivery, sharing, experiments, and packaging (Phase 4)

- **Seeded batch experiments**: bounded Web Worker pool (`experiment.worker.ts`) executing 100+ seeded runs with start-slot rotation, cooperative cancellation, confirmed worker creation/closure (`2` created, `2` closed per batch in Chromium), Wilson/normal confidence intervals, Recharts views, and CSV/JSON exports.
- **Offline shell & worker caching**: service worker precaching of shell and both workers, offline relaunch (`navigator.onLine === false`), external-request/WebSocket guard, and non-HTML `404`/`503` response for uncached JS assets.
- **Production bundle credential scan**: checked all 6 built assets in `apps/web/dist/` cleanly; synthetic tests exercised all 7 detector categories.
- **Static hosting base-path support (added after 2026-12-26 run; pending verifier rebuild)**: `VITE_BASE_PATH` normalization in `apps/web/vite.config.ts` and `apps/web/src/offline/basePath.ts`, explicit ES module worker output (`worker.format: 'es'`), scope-aware discovery/warmup, and subpath-aware service worker registration.
- **Licensing & documentation (added after 2026-12-26 run)**: MIT [LICENSE](../../LICENSE), [THIRD_PARTY_LICENSES.md](../../THIRD_PARTY_LICENSES.md) (pending installed `pnpm licenses list` export before external release), [CONTRIBUTING.md](../../CONTRIBUTING.md), updated [README.md](../../README.md), [docs/ARCHITECTURE.md](../ARCHITECTURE.md), and [docs/deployment/static-hosting.md](../deployment/static-hosting.md).

## Verified test snapshot (2026-12-26 baseline)

| Check | Result |
| --- | --- |
| `pnpm lint`, `pnpm typecheck`, `pnpm build` | Pass (`6` built assets) |
| `checkBundle('apps/web/dist')` | Pass (`6` assets scanned) |
| `pnpm test` (Vitest) | Pass (`40` files / `269` tests) |
| Dependency-free Node & syntax checks | Pass (`20` cases) |
| Native movement/perception timing | Diagnostic only (`3,960.16` and `4,343.16` iterations/s) |
| Quick Start browser parity (3 modes) | Pass (tick `390`, `279` events, digest match) |
| `pnpm test:e2e` (19 smoke cases) | Exit `0`: `14` pass, `5` annotated expected failures (`test.fail(true, ...)`) |
| Ten-agent core capacity (≥30 ticks/s) | Pass (`321.90` ticks/s slowest isolated; `340.44` full suite) |
| Ten-agent browser benchmark | **Fail FPS**: `30.0135` ticks/s (pass, no margin), `16.1739` FPS (fail vs. `60` FPS on SwiftShader; p95 draw gap `81.8 ms`, 8 lag reports) |

## Known defects and limitations

1. **IndexedDB v1→v2 upgrade blocked (4 expected failures)**: `apps/web/src/preferences.ts` keeps a v1 `idb-keyval` connection open, blocking `apps/web/src/storage/database.ts` v2 upgrade (`Local storage upgrade is waiting for another Traitverse tab to close.`). Affects migration and UI Save Replay / durable reload flows (Quick Start, tie, unreachable).
2. **Long share-URL offline reload (1 expected failure)**: a generated share URL (`2,795`-character hash) exceeds the `2,048`-character raw-URL limit in `apps/web/public/sw.js`, so offline `page.reload()` fails with `net::ERR_FAILED`. Use JSON export/import envelopes for offline sharing until fixed.
3. **Ten-agent rendering target unmet on SwiftShader**: `16.17` FPS vs. `60` FPS target and essentially zero tick-rate headroom (`30.01` vs. `30.00` ticks/s) under software WebGL; hardware-GPU verification and/or rendering optimization remain open.
4. **Team scoring & end-to-end elimination gaps**: `packages/core/src/simulation/objectives.ts` sets `teams: []`, `teamRule: null`, and `eliminationWhen: null`, and actor conversion sets no elimination tick.
5. **Service-worker subpath static array limit**: `apps/web/public/sw.js` `assetPathRegex` matches `(?:\/|\.\.?\/)?assets/...` only (not `/<base>/assets/...` literals in static Vite `mapDeps` arrays); runtime `CACHE_URLS` warmup and dynamic-import / `new URL(..., import.meta.url)` patterns still cover chunks and workers.
6. **Undemonstrated or manual checks**: browser procedural-generation UI, drag-pan/touch camera gestures, manual screen-reader/zoom/contrast review, indefinite heap/storage-quota soak, ten-agent start-slot fairness claims, cold first visit without cached assets, and pattern-matcher blind spots for unknown/encoded credentials.
7. **License audit pending install**: `THIRD_PARTY_LICENSES.md` documents direct dependencies from manifests/lockfile; full transitive `pnpm licenses list --json` / Apache-2.0 `NOTICE` export must run after `pnpm install --frozen-lockfile` before external redistribution.
8. **Fictional mechanics disclaimer**: traits, dimensions, capabilities, learning, and emergence are fictional game mechanics and do not model real human psychology.

## Not included (later phases)

- **Phases 5–7**: expanded survival, resource competition, and custom scoring modes; indefinite long-run stability and quota recovery; optional AI/learning integrations (opt-in with explicit consent); Tauri 2 desktop packaging; video export; and an opt-in moderated gallery.

## Deployment authorization status

Artifacts are prepared locally only. **Do not deploy, push release tags, or publish externally** until explicit authorization is granted and open release-gate items (or formal waivers) are recorded in [HANDOFF.md](../../HANDOFF.md).
