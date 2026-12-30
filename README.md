# Traitverse

A free, open-source, offline-first 2D sandbox where 2–10 autonomous named circles navigate obstacle courses, cooperative gate arenas, and puzzle vaults using limited perception, memory, bounded planning, learning, social messages, and fictional behavioral traits.

> **Release status (2026-12-27): Hold Phases 0–7 & V2 polish (awaiting verifier install/build/test/E2E and native desktop runners).** All seven modes (ten curated/variant scenarios), game home menu, interactive character roster & build workshop (including offline concept-to-trait helper), cosmetic local achievements, SVG map previews, optional sensor vision overlay, cached trail rendering, chronological run storytelling & rematch controls, optional AI assistant + `services/ai-proxy`, local-first gallery + `services/gallery`, tabular Q-learning policies, video export, and minimal Tauri 2 desktop wrapper are in source. Long share-URL offline navigation is fixed in `apps/web/public/sw.js` (pending verifier Chromium E2E). Remaining open items: software-rendered frame rate (`16.17` FPS vs. `60` FPS target), full workspace lint/typecheck/build/test/E2E in verifier, and unverified native desktop installers. See [docs/V2_DEVELOPMENT_PLAN.md](docs/V2_DEVELOPMENT_PLAN.md), [docs/acceptance/full-product.md](docs/acceptance/full-product.md), [docs/releases/full-product-rc-notes.md](docs/releases/full-product-rc-notes.md), and [HANDOFF.md](HANDOFF.md).

All traits (**Ego**, **Discipline**, **Talent**, **Hard Work**, **Obsession**, **Motivation**), capabilities, states, rewards, and emergence rules are **fictional game mechanics** designed for repeatable sandbox experiments—not psychological models or measurements.

## Shipped MVP vs. later phases

### Shipped (verified or partially verified in Phases 0–4)

- **Setup & Demo**: 2–10 named circles (6 by default), seeded starting order, equal starting capabilities or configured alternatives, equal-budget or unrestricted trait intensities, custom trait builder, Quick Start / One-click demo, and Scenario Browser (`Tri-Lane Obstacle Course`, `Tri-Lane Endurance`, `Balanced Preset Lab`).
- **Authoritative fixed-tick core** (`packages/core/`): pure ES2022 simulation at 30 ticks/s with range/occlusion perception, belief memory, trait-weighted utility decisions, bounded multi-step planning, episodic learning, emergent traits, social messaging/alliances, collision sweeps, deterministic event digests, ties, and DNF results.
- **Worker-backed arena** (`apps/web/src/worker/`, `packages/renderer/`): Phaser 3 WebGL/Canvas rendering with snapshot interpolation, Spectator vs. Agent knowledge views, playback speed controls (`0.5×`–`10×`), single-step, pause/resume/stop, validated live object edits, Ranking, Inspector, Messages, Events, and Results tabs.
- **Curated maps & scenarios**: five validated maps/configurations in `content/` (`obstacle-course`, `coop-gate`, `clue-puzzle`, `incentive-coop`, `incentive-solo`).
- **Editor**: drag-and-drop palette placement, snapping, undo/redo, keyboard nudging, JSON export/import, and test-play launch.
- **Sharing & Replays**: versioned `traitverse-share` v1 JSON envelopes, `#scenario=v1.` compressed URL fragments, deterministic V1 replay format with FNV-1a checkpoints, exact/snapshot-only/unsupported compatibility modes, and separate IndexedDB stores (note open UI upgrade defect below).
- **Experiments**: bounded Web Worker pool (`experiment.worker.ts`) for 100+ seeded runs with start-slot rotation, cooperative cancellation, cleanup verification, Wilson/normal confidence intervals, Recharts views, and CSV/JSON exports.
- **Offline delivery & configurable hosting base paths**: service worker (`apps/web/public/sw.js`) precaching shell and worker bundles, runtime warmup helper, `VITE_BASE_PATH` build support in `apps/web/vite.config.ts`, subpath-aware offline URL discovery/registration, and production credential scanning (`tests/acceptance/bundle.ts`).

### Open MVP gaps (holding release of Phases 2–4)

- **IndexedDB v1→v2 migration & Save Replay UI**: `AppShell.tsx` queues the v2 `getStorage().open()` before legacy `loadPreference()` and the four stale `test.fail` annotations were removed; awaiting verifier `pnpm test:e2e` confirmation.
- **Long share URL offline reload**: `apps/web/public/sw.js` now allows navigation URLs carrying compressed `#scenario=v1.` fragments (up to `64 KiB + 2 KiB`, stripping query/hash and enforcing `<= 2,048`-char pathnames and subresource URLs) and enforces subpath scope prefix checks; its `test.fail` annotation was removed from `tests/smoke/player.spec.ts` pending verifier Chromium E2E.
- **Ten-agent browser performance**: isolated core passed (`321.90` ticks/s), while Chromium on SwiftShader software WebGL delivered `30.01` ticks/s (pass with no margin) and `16.17` FPS (fail vs. 60 FPS target). See [docs/benchmarks/ten-agents.md](docs/benchmarks/ten-agents.md).
- **Team scoring & end-to-end elimination**: objective adapter currently sets `teams: []`, `teamRule: null`, and `eliminationWhen: null`.
- **Procedural generation in UI & manual review**: deterministic lane/gauntlet/courtyard generation passes in headless tests; browser generation UI, drag-pan/touch, screen-reader/contrast checks, and indefinite heap soak remain open.

### Later phases (implemented in source; pending full verifier & native runner checks)

- **Phases 5–7**: seven playable modes (`obstacle-course`, `coop-gate`, `maze-puzzle`, `resource-survival`, `resource-competition`, `long-term-progression`, `custom-sandbox`), configurable long-run compaction/checkpoint bounds, four creation methods (curated, procedural, drag-and-drop editor with rules panel, optional AI assistant with explicit consent & secret scan), optional tabular Q-learning policies (`heuristic-utility@1.0.0` remains default), local-first gallery with opt-in `services/gallery` reference adapter, live/replay video export (`webm`/`mp4` when browser codecs exist), and minimal unsigned Tauri 2 desktop wrapper (`apps/desktop/`). External deployment, signing, notarization, and hosted services remain separate and NOT authorized.

## Prerequisites

Verified baseline runtime:

- **Node.js**: `^22.12.0 || ^24.0.0 || ^26.0.0` (verified on `v26.14.0`, Linux x86_64)
- **pnpm**: `10.28.0` (pinned in `package.json` `packageManager`)
- **Playwright Chromium** (for E2E/benchmark suites only): Chromium revision matched to `@playwright/test@1.56.1` (`141.0.7390.37`)

Local play requires no account, backend server, or paid API key.

## Install

```sh
pnpm install --frozen-lockfile
```

For browser smoke and benchmark tests on Ubuntu 24.04 (run once):

```sh
pnpm exec playwright install --with-deps --only-shell chromium
```

## Development

Start the Vite dev server for `@traitverse/web`:

```sh
pnpm dev
```

To test under a hosting subpath during development:

```sh
VITE_BASE_PATH=/traitverse/ pnpm dev
```

## Build and preview

### Default root hosting (`/`)

```sh
pnpm build
pnpm preview
```

Output lands in `apps/web/dist/` (six assets: `index.html`, `sw.js`, `assets/index-*.js`, `assets/index-*.css`, `assets/simulation.worker-*.js`, and `assets/experiment.worker-*.js`).

### Subpath static hosting (for example `/traitverse/`)

```sh
VITE_BASE_PATH=/traitverse/ pnpm build
VITE_BASE_PATH=/traitverse/ pnpm preview
```

`apps/web/vite.config.ts` normalizes `VITE_BASE_PATH` via `normalizeHostingBasePath` (`apps/web/src/offline/basePath.ts`), emits ES module workers (`worker.format: 'es'`), and configures Vite's `import.meta.env.BASE_URL` so `registerOfflineServiceWorker()` registers `<base>/sw.js` at scope `<base>`. Accepted forms include `/`, `./`, `/traitverse/`, `traitverse`, or an `https://` origin+path URL. See [docs/deployment/static-hosting.md](docs/deployment/static-hosting.md) for hosting headers, `sw.js` caveats, and artifact checks.

> **Important:** The default unit test (`apps/web/src/offline/offline.test.ts`) and smoke suite (`tests/smoke/offline.ts`) expect `apps/web/dist/` built at the default root base `/`. Rebuild with `pnpm build` (no `VITE_BASE_PATH`) after testing a subpath build before running `pnpm test` or `pnpm test:e2e`.

## Verification commands

Run from the repository root. Build before `pnpm test` because `apps/web/src/offline/offline.test.ts` inspects `apps/web/dist/`.

```sh
pnpm lint
pnpm typecheck
pnpm build
pnpm test
node --input-type=module -e "import {checkBundle} from './tests/acceptance/bundle.ts'; console.info('Production assets checked', checkBundle('apps/web/dist'))"
node --test apps/desktop/scripts/verify-config.mjs
node --test services/ai-proxy/test/*.test.mjs services/gallery/test/*.test.mjs
node --test --test-isolation=none --test-reporter=spec tests/core/primitives.spec.mjs tests/acceptance/native.mjs
rustc --edition 2021 -D warnings --test apps/desktop/src-tauri/src/security.rs -o /tmp/security_tests && /tmp/security_tests && rm -f /tmp/security_tests
pnpm test:e2e
```

Separate comparison, core-capacity, and browser-benchmark checks (run serially on an idle host):

```sh
pnpm exec playwright test --config tests/e2e/quick-start/playwright.config.ts --workers=1
pnpm exec vitest run tests/acceptance/runs.test.ts -t 'ten-agent core capacity' --maxWorkers=1 --minWorkers=1
pnpm exec playwright test --config tests/e2e/benchmark/playwright.config.ts --workers=1
```

> **Note:** `tests/e2e/quick-start/playwright.config.ts` writes its build under `tests/e2e/quick-start/build`, which `pnpm lint` also scans. Run `pnpm lint` before that project or remove `tests/e2e/quick-start/build` before rerunning `pnpm lint`.

## Navigation and controls

### Top-level views

Game Home (`Play Simulation`, `Character Workshop`, `Scenario Library`, `Sandbox`, `Experiment Lab`, `Replay Library`, `Achievements`, `Settings`) · Primary nav: `Setup & Demo` · `Create` · `Gallery` · `Editor` · `Replays` · `Sharing` · `Experiments` · `Achievements` · `Settings`

### Arena playback bar

- `Pause` / `Resume` — pause or continue fixed-tick scheduling (`1/30 s` per tick)
- `Step +1` — advance one paused simulation tick
- `Stop Run` — send authoritative stop command (unfinished agents become `DNF`)
- `Restart` — confirm and reset to a fresh run ID using immutable templates and seed
- `Speed`: `0.5×`, `1×`, `2×`, `5×`, `10×`

### Camera, view mode, and display toolbar

- `Fit Course`, `−` / `+` zoom, `Center`, `Follow`
- `Spectator` (authoritative snapshot view) vs. `Agent knowledge` (selected agent's observations/reports only)
- `Settings`, `Live tools` (validated paused/live object placement and removal), `Names`, `Bubbles`, `Trails`, `Vision` (sensor range overlay matching core perception radius), `Grid`
- Data panel tabs: `Ranking`, `Inspector`, `Messages`, `Events`, `Results` (with `Left`/`Right` arrow navigation)

### Keyboard shortcuts

| Context | Key | Action |
| --- | --- | --- |
| Arena canvas (focused) | `Arrow` keys | Pan camera |
| Arena canvas | `+` / `=` and `-` / `_` | Zoom in / out |
| Arena canvas | `0` | Fit full course |
| Arena canvas | `Space` | Toggle pause / resume |
| Arena canvas | `Escape` | Exit live placement pick mode |
| Editor | `Ctrl`/`Cmd` + `Z` | Undo |
| Editor | `Ctrl`/`Cmd` + `Shift` + `Z` or `Y` | Redo |
| Editor | `Delete` / `Backspace` | Remove selected object or start slot |
| Editor | `Arrow` keys (`Shift` for `5×`) | Nudge selected object or start by grid step |

## Scenarios

Five curated, schema-validated maps live in `content/maps/`, `content/scenarios/`, and `packages/content/src/catalog/curatedCatalog.ts`:

| Scenario ID | Name | Arena | Highlights |
| --- | --- | --- | --- |
| `obstacle-course` | Tri-Lane Obstacle Course | `120×72` | Default Quick Start demo: north switch-and-gate shortcut, center puzzle weave, south endurance/rest lane |
| `coop-gate` | Cooperative Gate Arena | `96×60` | Messaging, alliances, synchronized twin pressure plates guarding a central gate |
| `clue-puzzle` | Clue & Key Vault | `96×60` | Clue board inspection, timed seal, key pedestal, clue sharing, and locked exit gate |
| `incentive-coop` | Twin-Gate Relay (Cooperative Incentives) | `120×72` | Scenario pair A: identical Twin-Gate arena with low social cost favoring coordination |
| `incentive-solo` | Twin-Gate Trials (Exploration & Persistence) | `120×72` | Scenario pair B: identical Twin-Gate arena with high social cost favoring solo flanks |

In Setup, the Scenario Browser also offers **Tri-Lane Endurance** (unlimited tick limit) and **Balanced Preset Lab** (equal-budget preset characters).

## Content authoring

All scenarios, maps, traits, actions, objectives, and emergence rules are declarative JSON validated against `@traitverse/schema` (no scripts or host callbacks).

- **Maps & scenarios**: `content/maps/*.json` and `content/scenarios/*.json` (schema guide: [docs/content-schema.md](docs/content-schema.md))
- **Built-in traits**: `content/traits/{ego,discipline,talent,hard-work,obsession,motivation}.json` (model: [docs/personality.md](docs/personality.md))
- **Emergence rules**: `content/emergence/registry.json` (model: [docs/learning.md](docs/learning.md))
- **Procedural generation fixtures**: `content/generation/manifest.json` and `packages/content/src/generation/`
- **Interactive authoring**: use the **Editor** tab to drag/place objects, nudge with arrows, undo/redo, run test-play, and export validated `traitverse-share` JSON envelopes.

After editing or adding JSON content, run `pnpm typecheck`, `pnpm test`, and `pnpm build`.

## Troubleshooting

- **`apps/web/src/offline/offline.test.ts` fails looking for `apps/web/dist/assets`**: run `pnpm build` (with default root base `/`) before `pnpm test`.
- **Save Replay or Replays tab reports `Local storage upgrade is waiting for another Traitverse tab to close.`**: close other open Traitverse tabs using an older schema version and retry. `AppShell.tsx` queues the v2 `TraitverseStorage` open ahead of the legacy preference reader, and `database.ts`/`adapter.ts` attach `onversionchange` handlers so upgrades close cleanly across tabs.
- **Offline reload of a generated share link fails (`net::ERR_FAILED`)**: ensure the service worker is updated and active. `apps/web/public/sw.js` accepts canonical `#scenario=v1.` navigation fragments up to `64 KiB + 2 KiB` while retaining the 2,048-char cap on asset fetches and pathnames; JSON envelopes remain supported as an alternative.
- **Playwright fails with port `4173` busy or browser missing**: free port `4173`, ensure Chromium matching `@playwright/test@1.56.1` is installed via `pnpm exec playwright install --with-deps --only-shell chromium`, and run comparison/benchmark suites serially.
- **`pnpm lint` fails after running Quick Start E2E**: remove the generated `tests/e2e/quick-start/build` directory and rerun `pnpm lint`.
- **Low FPS in headless Linux / software WebGL**: SwiftShader renders without a hardware GPU (`16.17` FPS measured vs. `60` FPS target). Re-test on hardware-accelerated graphics when evaluating final frame rate.
- **Assets or workers return `404` on a subpath host (e.g. GitHub Pages `/repo/`)**: rebuild with `VITE_BASE_PATH=/repo/ pnpm build`, ensure the host serves `sw.js` and `assets/*.js` with JavaScript MIME type, and verify service-worker scope matches `/repo/`. See [docs/deployment/static-hosting.md](docs/deployment/static-hosting.md).

## Documentation map

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — package boundaries, worker pools, storage, offline base paths, tick rules
- [docs/deployment/static-hosting.md](docs/deployment/static-hosting.md) — base path config, local artifact prep, headers, publication gate
- [docs/releases/full-product-rc-notes.md](docs/releases/full-product-rc-notes.md) & [docs/releases/mvp-notes.md](docs/releases/mvp-notes.md) — full-product and MVP release notes
- [docs/acceptance/full-product.md](docs/acceptance/full-product.md), [docs/acceptance/mvp.md](docs/acceptance/mvp.md), [docs/benchmarks/long-runs-and-storage.md](docs/benchmarks/long-runs-and-storage.md) & [docs/benchmarks/ten-agents.md](docs/benchmarks/ten-agents.md) — acceptance matrices & measurements
- [docs/desktop.md](docs/desktop.md), [docs/ai-providers.md](docs/ai-providers.md), [docs/gallery.md](docs/gallery.md), [docs/policy-evaluation.md](docs/policy-evaluation.md) — desktop wrapper, opt-in services & policy evaluation guides
- [docs/content-schema.md](docs/content-schema.md) — configuration, rule language, worker protocol & replay limits
- [docs/personality.md](docs/personality.md), [docs/decision-model.md](docs/decision-model.md), [docs/learning.md](docs/learning.md) — simulation models
- [docs/replay.md](docs/replay.md), [docs/experiments.md](docs/experiments.md) — replay/sharing & batch experiment guides
- [CONTRIBUTING.md](CONTRIBUTING.md) — contributor workflow and verification gates
- [DEVELOPMENT_STATE.md](DEVELOPMENT_STATE.md) & [HANDOFF.md](HANDOFF.md) — current state, artifact locations, and resume commands

## License and attribution

Project-owned code, content, and documentation are released under the [MIT License](LICENSE). Third-party packages retain their upstream licenses; see [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md). External publication or deployment requires explicit project authorization.
