# Development state

## Phase C integration · 2026-12-31

The [Phase C candidate](docs/v3/milestones/phase-c.md) integrates world actions, environment mechanics, and social intelligence into perception, utility scoring, bounded planning, learning, cooperation/role negotiation, bounded plan invalidation/fallback, and replay (`EnvironmentDirector`, `PlateAgreements`, `engineVersion: '1.2.0'`, `v3.environment`). Portable checkpoint exported via `docs/v3/phase-c-checkpoints.bundle` from parent `ac1815f4efbd857f2c11467da46759a778eb8e96`. Dependency-free verification suites passed locally; provisioned `static`, `phase-c`, `unit`, and `baseline` checks and host push remain pending.

## Phase B integration · 2026-12-31

The [Phase B candidate](docs/v3/milestones/phase-b.md) integrates uncertainty, traits, internal state and learning in the synchronous Run. Engine 1.1.0 identifies opt-in histories. Verification and publication remain pending. Earlier checkpoint notes below are historical.

## V3 contract candidate · 2026-12-30

Added [versioned opt-in contracts](docs/V3_ARCHITECTURE.md), seeded stream banks, strict save parsing, bounded snapshot history, explanation projection, experiment and carryover adapters, and a dedicated verifier profile. Feature algorithms remain pending. No release or parallel implementation gate has advanced.

Local checks passed 4/4 `contracts-native`, 20/20 `native` and 27/27 `components`. Native observation and social digests remain unchanged. Zod is unavailable in this checkout. Full validated round trips, static checks and the existing integration gate remain pending on the provisioned verifier.

## V2.1 stabilization · 2026-12-30 · Phase B on hold

The integrated source base is `64b042a556e951f19950a959ef4f9a6270ce9d58`. See the [issue ledger](docs/V3_DEVELOPMENT_PLAN.md#7-integrated-stabilization-checkpoint--2026-12-30) and [checkpoint protocol](HANDOFF.md#protocol-for-every-integration-gate).

- **Retention milestone.** The opt-in `soak-native` profile extends the ten-agent component workload to 500,000 ticks and checks retained social structures at each sample. At `cb2fc07`, all 16 tooling tests and both native profiles passed. Ten nonzero samples retained 48 messages, 48 indexed entries, 48 rejections, 32 dialogue records and ten relationship edges each.
- **Browser coverage milestone.** The original browser runner omitted three persistence recovery flows and six web stability flows. The shared production preview and baseline now include both projects.

- **Suite concurrency milestone.** Browser coverage at `ad0473c` passed discovery, static checks and both build scans. The default suite reproduced the two previously reported timeouts. The default now limits Vitest to three workers, preserving collection and all deadlines.

- **Candidate `538dec731cbecb1727c1277fb26a2f490d1a46b2`.** With three workers and unchanged deadlines, `pnpm test` passed 449/449 twice (107.45 s and 99.74 s). The targeted pair passed 11/11. Static checks and both production builds and scans passed. `baseline` still exited 1 at services. The evidence checkpoint retains the raw Node profiles under `benchmarks/v3/v21/` and checks their digests, counts and serialized sizes. The [handoff](HANDOFF.md#recover-the-checkpoint-series) describes bundle recovery. No push occurred. Loopback, the frozen installation and license inventory, hardware rendering and native packaging remain open.
- **Cross-package & memory fixes applied:**
  - `packages/core/src/simulation/subsystems.ts`: wired `longDuration.maxMessageHistory` to `messaging.maxMessageHistory` (matching `dialogue.maxHistorySize`).
  - `packages/core/src/simulation/model.ts`: bounded `episodic.maxEventBuffer` to `Math.min(256, bounds.maxHistoryEntries)` when `longDuration.enabled`.
  - `packages/core/src/simulation/run.ts`: cached periodic snapshot byte sizes in `periodicBytes` to eliminate duplicate `JSON.stringify` allocations during checkpoint eviction.
  - `packages/core/src/objectives/evaluator.ts`: passed fresh `actorView` (with updated `status`/`eliminatedAtTick`/`recoveryCount`) in the `lastActive` completion branch.
  - `packages/renderer/src/scene.ts`: added `scale` to `redrawObjects` and `redrawTrails` cache keys (matching `redrawBackground` and `redrawFov`).
  - `apps/web/src/app/AppShell.tsx`: added monotonic `launchIdRef` keying both `ArenaWorkspace` and `ModeStandings` across launches and rematches; aligned initial share-hash match to `/(?:^#|&)scenario=/`.
  - `apps/web/src/storage/database.ts`: preserved `cause: request.error` on `deleteTraitverseDatabase` failure.
  - `tests/v3/scoring/scoring.test.ts` & `tests/v3/web-stability/checks.spec.mjs`: added regression/invariant tests for the fixes above.
  - `scripts/v3/verify.mjs` & `.github/workflows/ci.yml`: added `tests/v3/web-stability/checks.spec.mjs` to `components` and added `components`, `tooling`, `evidence`, and `rust` to CI `verify` (`contents: read`).
  - Reconciled doc drift in `docs/desktop.md`, `docs/policy-evaluation.md`, `docs/V2_DEVELOPMENT_PLAN.md`, `README.md`, and `CONTRIBUTING.md`.
The history below describes earlier checkouts. Use the current [baseline results](docs/V3_BASELINE.md#integrated-stabilization-checkpoint--2026-12-30) for the release decision.

## V3 baseline · 2026-12-29 · Release on hold

The [V2 baseline](docs/V3_BASELINE.md) separates the current restricted run from an earlier 176 s aggregate pass. The current `baseline` exits 1 because HTTP services cannot bind loopback. Chromium collected 30 cases but could not start a preview. Both production builds, lint, strict TypeScript, 44 integration cases, six desktop configuration checks and seven standalone Rust security tests passed. The full Vitest suite passed 353/353 with three workers. A default-worker run timed out on two cases that passed when targeted. Once the soak finished, the default command passed all 353 tests in 86.53 s.

The [one-hour core measurement](benchmarks/v3/core-hour.json) ran 108,000 authoritative ticks. Second-half retained heap went from 14.769 to 14.588 MiB. The same seed produced identical ordered traces at five speeds despite discarded wall-clock debt. The archived SwiftShader result failed both delivery and rendering targets. Frozen installation, a loopback-enabled verification run, reference GPU measurements, native packaging, license inventory and a longer browser soak remain open.

## V3 Phase A audit & plan · 2026-12-29 · Blocked on host Git & verifier `node_modules`

- Completed V3 checkout audit, full package/algorithm/randomness/learning/policy/persistence/replay/worker/renderer/flow inventory, doc-drift review, and lead-managed integration workflow in [docs/V3_DEVELOPMENT_PLAN.md](docs/V3_DEVELOPMENT_PLAN.md).
- **Checkout & Git state:** `/data/traitverse/.hybriddev/worktrees/t_305b27c6a9` has a linked-worktree `.git` file pointing outside the sandbox (`git status` / `branch` / `remote` / `log` exited `128`: `fatal: gitfile does not point to a valid repository`). Revision, active branch, configured remotes, and history could **not** be verified inside this sandbox; creating a V3 development branch (`dev/v3-integration`) and committing/pushing are handed to the host lead. Prior `36d4573` / `hybrid/t_3f13d6bf45` / `origin/main` citations below remain unverified here.
- **Authoritative docs & drift:** `DEVELOPMENT_PROMPT.md` is absent from this worktree. Logged 5 verified doc-drift items (`docs/desktop.md` lines 66/85/192 vs `tauri.conf.json:51,68`/`security.rs:22`/`verify-config.mjs:31-37,63-64`; `docs/V2_DEVELOPMENT_PLAN.md` initial audit section; `docs/policy-evaluation.md:5`; `README.md:183-184`; `CONTRIBUTING.md:90`) — left unmodified in this pass to respect the write scope.
- **Key new source findings:**
  - `packages/analytics` and `packages/ai-providers` lack standalone `tsconfig.json` files and are omitted from root `tsconfig.json` project references.
  - `apps/web/src/worker/policy.worker.ts` is a 10-line hardcoded stub (`OBSTACLE_COURSE_CONFIGURATION`, seeds `[41, 42]`, `maxEpisodes: 2`, ignores input, no progress/cancel/error handling).
  - `apps/web/src/storage/database.ts` lacks an `onversionchange` handler; legacy `apps/web/src/preferences.ts` still opens unversioned `idb-keyval` alongside v2 `TraitverseStorage`; `apps/web/src/App.tsx` still mounts legacy `Profile explorer`.
  - `packages/renderer/src/scene.ts:636` `redrawTrails` cache key omits `scale` (unlike `redrawFov:595`).
  - `apps/web/src/app/AppShell.tsx:142` `ArenaWorkspace` `key` lacks a monotonic `launchId` for edited same-scenario/seed/label relaunches.
  - `capabilitiesByCharacterId` **is** already wired end-to-end (`setupModel.ts:394` → `packages/core/src/simulation/model.ts:101`).
  - `wrangler.jsonc` is present at repo root (external deployment remains unauthorized). Zero `Math.random` / `Date.now` / `performance.now` hits in `packages/core/src` and `packages/content/src/generation`.
- **Verified locally (Linux x64, Node `v26.14.0`, pnpm `10.28.0`, `rustc`/`cargo` `1.97.1`, no `node_modules`):** **59/59** dependency-free tests passed (`primitives.spec.mjs`, `native.mjs`, `story.spec.mjs`, `allocation.spec.mjs`, `conceptBuilder.spec.mjs`, `adaptation.spec.mjs`, `knowledge.spec.mjs` → **38/38**; `apps/desktop/scripts/verify-config.mjs` → **6/6**; `services/ai-proxy/test/handler.test.mjs` → **5/5**; `services/ai-proxy/test/server.test.mjs` → **6/6**; `services/gallery/test/gallery-service.test.mjs` → **4/4** — loopback listen succeeded here, superseding V2 `EPERM` note). `node --check apps/web/public/sw.js` + VM check (root, `/traitverse/`, ~4,000-char reload, oversized/asset/cross-scope rejections) passed. Canonical hashes unchanged (observation `38e37fb9…`, social `d5854411…`). `packages/core/src/personality/personality.spec.mjs` imports `vitest` and awaits `node_modules`.
- **Blocked / pending:** Host Git branch/commit/push, `pnpm install --frozen-lockfile`, `pnpm lint`/`typecheck`/`build` (root + `/traitverse/`)/`test`/`test:e2e`, Quick Start parity, `ten-agent` capacity & hardware-GPU benchmark, exported video decode, native Tauri 2 builds (`webkit2gtk-4.1`/`cargo-tauri`/Windows/macOS absent), and license export. No unrelated files, credentials, artifacts, or deployments modified.

## V2 continuation pass · 2026-12-27 · Verification pending (no local `node_modules`)

- Completed targeted V2 fixes and feature additions recorded in [the V2 plan](docs/V2_DEVELOPMENT_PLAN.md):
  - **Offline long share-URL reload & subpath safety** in `apps/web/public/sw.js` (strict `2,048`-char cap preserved on asset URLs, cache writes, and navigation pathnames; navigation requests with `#scenario=v1.` fragments accepted up to `64 KiB + 2 KiB` and stripped prior to cache lookup; scope-prefix check and subpath `mapDeps` regex aligned with `discovery.ts`). Expanded `apps/web/src/offline/offline.test.ts` and removed the resolved `test.fail` annotation in `tests/smoke/player.spec.ts`.
  - **Character Workshop hardening & offline concept generator**: guarded `CharacterCard.tsx` against missing trait definitions; added pure deterministic `apps/web/src/setup/conceptBuilder.ts` (+ `conceptBuilder.spec.mjs`) wired into `RosterEditor.tsx` and `QuickStartCard.tsx` (`Describe a character (local, offline)`), honoring Balanced and Sandbox budgets with zero external API calls.
  - **Arena presentation**: added trail redraw caching in `packages/renderer/src/scene.ts` (skips clearing/restroking unchanged frames) and added an opt-in `Vision` sensor range ring matching `defaultSensorConfig(radius).range * (0.5 + perceptionRange)` (`packages/renderer/src/{types,renderer,scene}.ts`, `apps/web/src/app/courseCatalog.ts`, `CameraToolbar.tsx`, `ArenaCanvas.tsx`, `ArenaWorkspace.tsx`; strictly suppressed in knowledge mode without selection). Updated `ArenaStrip.tsx` to display up to two recent highlights with `role="status"`.
  - **Results storytelling & rematch controls**: added `traitTimeline`, `dimensionDeltas`, and `resourceSummary` in `apps/web/src/results/story.ts` (+ `story.spec.mjs`), rendered them in `RunStory.tsx` (using `computeEffectiveDimensionsFromTraits` from core), and wired `Rematch (new seed)` through `ResultsPanel.tsx`, `ArenaWorkspace.tsx`, and `AppShell.tsx` (keyed remount preserves config/builds/policy while incrementing seed).
  - **Docs cleanup**: fixed stale `apps/desktop/package.json` sentence in `docs/desktop.md` and updated `README.md` status/views/controls.
- **Verified locally (Linux x64, Node `v26.14.0`, no `node_modules`)**: dependency-free suites passed **38/38** (`primitives.spec.mjs`, `native.mjs`, `story.spec.mjs`, `allocation.spec.mjs`, `conceptBuilder.spec.mjs`, `adaptation.spec.mjs`, `knowledge.spec.mjs`; observation hash `38e37fb9…`, social hash `d5854411…` unchanged); `apps/desktop/scripts/verify-config.mjs` passed **6/6**; standalone `sw.js` VM check passed root, `/traitverse/` subpath, 3,200/4,000-char offline reloads, oversized rejection, and cross-scope leak rejection.
- **Pending verifier runner**: `pnpm lint`, `pnpm typecheck`, `pnpm build` (root + `/traitverse/`), `pnpm test`, `pnpm test:e2e`, exported-video decode, hardware-GPU benchmark, and native Tauri builds require verifier-installed dependencies and platform runners. Git metadata is read-only inside this linked worktree; no commit, push, or publication performed.

## V2 · 2026-12-27 · Verification pending

- Phase A audit at `36d4573` on `hybrid/t_3f13d6bf45` is recorded in [the V2 plan](docs/V2_DEVELOPMENT_PLAN.md). The original prompt is absent. See the plan for source findings, ownership and dependency order.
- Node 26 native core/acceptance checks passed 20/20. Service/desktop tests passed 11, failed 4 and cancelled 6 under localhost listen restrictions. Workspace commands require verifier-provided dependencies. No installs or escalation in the headless worktree.
- Git cannot stage the audit because the linked worktree index is read-only. Only origin/main is tracked remotely. Preserve this working tree for the HybridDev verifier and commit integration there. No push, publication or native signing performed.

## Full-product acceptance & final handoff · 2026-12-26

**Hold Phases 0–7 (awaiting verifier frozen install, full workspace lint/typecheck/build/test/E2E, exported-video check, and native desktop CI runners; external deployment/signing NOT authorized).**

- Removed stray `tests/local-toolchain.config.ts` (referenced a sibling worktree path).
- Updated `tests/smoke/player.spec.ts` keyboard radio navigation for the 10-scenario `ScenarioBrowser` order, and removed the 4 stale `test.fail(true, ...)` annotations in `tests/smoke/migration.spec.ts` and `tests/smoke/player.spec.ts` (Quick Start, tie, unreachable Save Replay) following `AppShell.tsx:26`'s queued v2 IndexedDB open. Retained `test.fail(true, ...)` on `tests/smoke/player.spec.ts:235` because `apps/web/public/sw.js:31` still rejects raw URLs `> 2,048` characters.
- Added [tests/acceptance/full-product.test.ts](tests/acceptance/full-product.test.ts) covering MVP digest regression, all 7 modes + curated pairs, procedural/editor/AI creation roundtrips, AI consent/secret blocking/fallback/`configFingerprint` verification, configurable long runs + checkpoint/event/byte bounds, `ui-settings` & `buildReplayRecord` migrations/limits, embedded Q-policy replay parity, desktop capability/capture fallbacks, and gallery authorization/auto-quarantine/moderation/offline fallback.
- Added [tests/smoke/full-product.spec.ts](tests/smoke/full-product.spec.ts) covering all 10 scenarios + `ModeStandings`, procedural + local AI + gallery draft clear + editor Test Play, AI consent secret block, gallery multi-trait import accumulation + report + moderation, `PolicyPanel` worker training/reset, real `Cinematic 16:9` (`1280×720`) video capture/decode/magic-bytes/download/attachment, `__TRAITVERSE_DESKTOP__` offline launch + missing `MediaRecorder` fallback, and `ui-settings` reload persistence.
- Hardened `.github/workflows/ci.yml` (desktop config tests, `services/*` tests, dependency-free Node suites, `checkBundle` on root and `/traitverse/` subpath builds, Playwright artifact upload) and `.github/workflows/desktop.yml` (`shell: bash` artifact size & `SHA256SUMS.txt` verification across all 4 matrix runners).
- Authored [docs/acceptance/full-product.md](docs/acceptance/full-product.md), [docs/benchmarks/long-runs-and-storage.md](docs/benchmarks/long-runs-and-storage.md), and [docs/releases/full-product-rc-notes.md](docs/releases/full-product-rc-notes.md); updated [docs/acceptance/mvp.md](docs/acceptance/mvp.md), [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md), [README.md](README.md), and [HANDOFF.md](HANDOFF.md).

Verified locally on Linux x64 (Node `v26.14.0`, `rustc` `1.97.1`, no `node_modules`, no `webkit2gtk-4.1`, no `cargo-tauri`): `verify-config.mjs` (6/6), `services/ai-proxy` + `services/gallery` tests (15/15), `primitives.spec.mjs` + `native.mjs` (20/20, observation hash `38e37fb9…`, social hash `d5854411…`), `security.rs` via `rustc --test` (7/7), `collect-artifacts.mjs` checksum smoke test, syntax checks on `services/**/*.mjs` + `apps/desktop/scripts/*.mjs`, and Node 26 TS-strip/syntax checks on all 4 modified/added test files. `pnpm lint`/`typecheck`/`build`/`test`/`test:e2e`, real browser video export, and native desktop bundles await the verifier / CI runners. Note potential pre-existing `oxlint` errors in `apps/web/src/capture/useCanvasCapture.ts:196` and `apps/web/src/arena/ArenaWorkspace.tsx:220,224` (outside write scope).

## Phase 5–7 app-shell integration · 2026-12-26

**Hold phases 5–7 (awaiting verifier install, full workspace build/test/E2E, and native desktop checks; external publication not authorized).** Integrated expanded seven modes, four creation methods (curated, procedural, drag-and-drop editor, optional AI assistant), generated-content SVG previews, local-first gallery, session tabular Q-policy selection (`policy.worker.ts`), live/replay capture settings, desktop capability bridging (`__TRAITVERSE_DESKTOP__`, `__TRAITVERSE_DESKTOP_AI__`), versioned `Configuration.runtime` options (`RunOptionsSchema`), replay metadata/compatibility checks, and IndexedDB v2 open-ordering (`AppShell.tsx` queues `getStorage().open()` before legacy `loadPreference()`). Reconciled all 9 workspace manifests against `pnpm-lock.yaml` (0 mismatches, including `@traitverse/ai-providers`, `@traitverse/analytics`, `@traitverse/desktop`, and `react-is@19.3.0`).

Hardened integration in this pass:
- Accumulated multiple imported gallery traits (`importedTraits`) in `apps/web/src/app/launch.ts`, `AppShell.tsx`, and `QuickStartCard.tsx`, fixed nested `<main>` landmarks, distinguished info (`role="status"`) vs. error (`role="alert"`) dismissible notices, and added a clearable draft banner above `GalleryView`.
- Dispatched `stop-test-play` in `apps/web/src/app/EditorView.tsx` if `withRules`/provenance validation fails on `Test Play`, and matched object-kind colors in `apps/web/src/app/CreateView.tsx` previews to `ReplayView.tsx`.
- Skipped redundant write-back during `ui-settings` hydration in `apps/web/src/settings/persistence.ts` and added unit coverage in `apps/web/src/settings/settings.test.ts`.
- Deduplicated `runtime.emergence` traits and override rules by ID in `packages/core/src/simulation/model.ts`, and reused `canonicalJson`/`fnv1a32` in `packages/core/src/simulation/replay.ts`.
- Recorded [ADR 0003](docs/adr/0003-phases-5-7-integration.md) and updated [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [HANDOFF.md](HANDOFF.md).

Executed locally without `node_modules`: `apps/desktop/scripts/verify-config.mjs` (6/6), `tests/core/primitives.spec.mjs` + `tests/acceptance/native.mjs` (20/20), `services/ai-proxy/test/*.test.mjs` + `services/gallery/test/*.test.mjs` (15/15), `node --check` on `apps/desktop/scripts/*.mjs`, and manifest/lockfile reconciliation (9/9 OK). Because package install is reserved for the verifier, `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm test`, `pnpm test:e2e`, subpath builds, and Cargo/Tauri native builds were not executed here.

Known out-of-scope follow-ups observed on disk: `apps/web/public/sw.js` still enforces a 2,048-character raw-URL limit; `tests/smoke/migration.spec.ts` and `tests/smoke/player.spec.ts` still carry `test.fail(true, ...)` annotations for the v1→v2 IndexedDB upgrade blocker (expected to need removal once verified passing with `AppShell`'s queued v2 open); `docs/desktop.md` line 9 still says `apps/desktop/` has no `package.json` despite the active workspace manifest and `verify-config.mjs`; `docs/policy-evaluation.md` cites earlier lint/test findings in `useCanvasCapture.ts`/`ArenaWorkspace.tsx`/`actionSummary.test.ts` (note `actionSummary.test.ts:96` already expects `00:02.0`, awaiting verifier rerun).

## Static hosting, docs, licensing & release notes · 2026-12-26

**Hold phases 2–4 (awaiting verifier build/test of base-path changes; external publication not authorized).** Configured build-time hosting base paths (`VITE_BASE_PATH`) via `apps/web/src/offline/basePath.ts` and `apps/web/vite.config.ts` (explicit `worker.format: 'es'`), updated `apps/web/src/offline/discovery.ts` and `apps/web/src/offline/register.ts` for scope-aware asset discovery and subpath service-worker registration (`<base>sw.js` at scope `<base>`, with same-origin `./sw.js` fallback for split-origin CDNs), and added unit coverage in `apps/web/src/offline/offline.test.ts`. Authored MIT `LICENSE`, `THIRD_PARTY_LICENSES.md`, `CONTRIBUTING.md`, `docs/deployment/static-hosting.md`, and `docs/releases/mvp-notes.md`, and updated `README.md`, `docs/ARCHITECTURE.md`, and `HANDOFF.md`.

Because this fresh worktree has no `node_modules` and package installation is reserved for the verifier, `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm test`, `pnpm test:e2e`, subpath build verification, and `pnpm licenses list` were not executed here. The 2026-12-26 MVP acceptance baseline immediately below remains the latest full verified runtime run. Note that `apps/web/public/sw.js` was outside this task's write scope, so its 2,048-character raw-URL limit and static `mapDeps` regex remain documented limitations.

## MVP acceptance · 2026-12-26

**Hold phases 2–4.** The checkout now has installed dependencies and production output on Linux x64 with Node v26.14.0, pnpm 10.28.0 and Chromium 141.0.7390.37. `pnpm lint`, `pnpm typecheck` and `pnpm build` passed; the build produced six assets and the production bundle scan checked all six. `pnpm test` passed 40 files / 269 tests. All 20 dependency-free Node cases and source syntax checks passed. The native harness measured 3,960.16 and 4,343.16 iterations/s with both observation hashes matching.

The Quick Start comparison passed all three Chromium cases (1× stride 1, 10× stride 1 and 10× stride 4): tick 390, 279 events and digest `d61b1815b472aef60f8d1eade079b44106400e699ceee7f023a90e2c71e92e2b` matched the fresh core. The 19-case smoke suite exits 0 with 14 passes and 5 expected failures annotated with `test.fail(true, ...)`; every assertion still runs, and the annotations document unmet application defects rather than skipping checks. Four expected failures are migration and Save Replay blocked by the open v1 preferences connection (`Local storage upgrade is waiting for another Traitverse tab to close.`); the fifth is the offline reload of a 2,795-character share URL rejected by the service worker's 2,048-character raw-URL limit.

Ten-agent core capacity passed with a 321.90 ticks/s slowest isolated sample (340.44 in the full suite). The browser benchmark delivered 30.01 ticks/s and 16.17 FPS on SwiftShader software WebGL; the 60 FPS target failed and the tick target has no margin. End-to-end elimination and team scoring remain implementation gaps because the objective adapter sets `eliminationWhen: null`, `teams: []` and `teamRule: null`. `.github/workflows/ci.yml` runs `pnpm build` before `pnpm test` so offline unit tests see built assets. See the [phase matrix](docs/acceptance/mvp.md), [ten-agent measurements](docs/benchmarks/ten-agents.md) and [resume commands](HANDOFF.md#resume-the-mvp-gates).

## First-course verification · 2026-12-21

**Hold further integration.** The production core completed the six-agent Quick Start configuration on Node 26.14.0. For seed `20261220`, the last of six finish crossings ended the race at tick 390 of 1800. The full 279-event history matched on repeat and reset. JSON restore, worker scheduling and renderer interpolation cadence also preserved the histories of their respective command sequences.

Six native tests, eleven targeted unit cases and seven course integration cases passed. The production web bundle built. Browser setup, rendering and displayed results remain unverified because the sandbox blocked localhost preview and Chromium startup. The workspace suite also reproduced the Phaser import failure during renderer test collection. Commands, exact digests, finish ticks and the two outstanding gate conditions are in the [handoff](HANDOFF.md#first-course-gate--2026-12-21).

## Historical Phase 0 inspection and design

Inspected on 2026-12-20 on `hybrid/t_38ce9dfd6e` at `1f6a3b997dc45bc8b6f3be1f16dc03b7ae16e39b`. This retry inherited unstaged edits to DEVELOPMENT_STATE.md, HANDOFF.md and docs/ARCHITECTURE.md. The index was clean and the task checkout had no untracked files.

**First incomplete slice.** Browser Quick Start should launch six named agents on one seeded obstacle course and show rankings from their recorded goal crossings. Today the two setup controls live in separate worktrees. The integration owner’s first step is to bring those controls into one verifiable web workspace.

| What was inspected | Finding |
| --- | --- |
| Tracked files | Five files in HEAD. README.md contains only the project title. DEVELOPMENT_STATE.md, HANDOFF.md, docs/ARCHITECTURE.md and docs/adr/0001-authoritative-core.md are tracked documents. |
| Working code and package boundaries | This worktree has no application code, manifests, lockfile, tests or CI. Two sibling worktrees contain uncommitted workspace implementations, described below. |
| Reusable decisions | The [architecture](docs/ARCHITECTURE.md) and [accepted ADR](docs/adr/0001-authoritative-core.md) specify the core API, seed and tick rules, worker protocol and ownership. The sibling scaffolds reserve those package names. Gameplay contracts and behavior remain open. |
| Requirements source | DEVELOPMENT_PROMPT.md is absent from this worktree. The complete 18-section original is in the main checkout at `/data/traitverse/DEVELOPMENT_PROMPT.md`, ignored by its untracked .gitignore. Verified SHA-256 `154401544591cca4c850c522876687eef4d3a3e28999c8be61aee7563fb4f7e1`. The release summary below travels with the repository. |

## Implementation found outside this branch

| Linked worktree | Source inspected | Verification evidence |
| --- | --- | --- |
| `t_a9d30152ac` at `31eb40f` | Untracked pnpm workspace, lockfile, CI, four shared package manifests, Vite/React web app and smoke tests. The app charts Balanced and Focused trait weights and saves the selected profile to IndexedDB. Phaser is a renderer dependency. | A direct Node import of `apps/web/src/profiles.ts` returned six weights totaling 12 per profile, with Discipline weights of 2 and 4 respectively. The sibling state records a frozen lockfile-only check, clean lint, core typecheck and three passing unit cases. Its full install lacked Phaser, idb-keyval, Zustand and Zod after registry DNS failed. Full web typecheck, production build, browser persistence smoke and hosted CI still need a passing run. |
| `t_096a6e941b` at `7e2b46f` | Untracked pnpm workspace with a different lockfile and Vite version. The setup component defaults to six numbered circles and lets the player select 2–10. The four shared-package entry files export empty modules. | Its handoff records lint, shared-package typecheck and TSX transpilation. Frozen install, full web typecheck and browser execution are unverified. Preserve the lineup behavior when integrating setup. |

Neither scaffold contains a seeded course, simulation step, worker, arena or finish events. The profile and lineup controls are reusable setup work. The accepted fixed-tick ADR still governs the first playable slice.

**Checks reproduced on this retry.** In `t_a9d30152ac`, the direct Node profile check, Oxlint and the core TypeScript check all exited 0. The core check covers the compiler guard against host globals. The three Vitest results above come from the sibling’s verification record. Its full typecheck stopped in the web project and Vite could not load the build config after the incomplete install. See the [handoff](HANDOFF.md#checks-reproduced-on-this-retry) for commands.

## Product contract and release gates

- **Play.** Build a free, open-source, offline-first 2D sandbox for 2–10 autonomous named circles. Players choose a map, rules, traits and intensities. Ego, Discipline, Talent, Hard Work, Obsession and Motivation are fictional behavioral biases. Support custom traits, equal starting capabilities by default, budgeted or unrestricted traits and randomized starts. Seed all randomness.
- **Agents.** Perception has range and occlusion. Decisions use observations, memory and trait-weighted utility. Bounded planning, learning, trait emergence and social messages must yield inspectable reasons drawn from actual events. Capabilities can improve within bounds. Reset starts from immutable templates and clears experience. Challenges and elimination are fictional and non-graphic.
- **World and controls.** Support obstacle courses and team challenges first, then mazes/puzzles, resource survival, resource competition, long-term progression and custom sandboxes. Include curated and procedural maps, a drag-and-drop editor and optional natural-language creation. Support pause, step, resume, speed and validated live edits. Short, long and unlimited runs use scenario-defined completion, survival, score, team or custom objectives with explicit ties and incomplete results.
- **MVP target (2–4 weeks).** Phase 0 establishes the workspace and CI. Phase 1 verifies deterministic headless agents. Phase 2 takes a player from setup through a visible arena to rankings and inspection, with three curated maps including a team challenge. Phase 3 adds bounded multi-step plans, learning, alliances, procedural maps and editing. Phase 4 adds replay, validated JSON, share URLs, cancellable batches of at least 100 seeded runs, accessibility and a production web build. Verify offline play, reproducibility across speeds, bounded memory and measured performance with ten agents at 30 ticks/s and a 60 FPS rendering target.
- **Full release.** Phases 5–7 extend modes, long-run stability and configurable objectives, evaluate optional AI/learning, and add desktop packaging, video export and an opt-in moderated gallery. Configurations and replays are saved independently. Local play requires no account, service or paid API. Imported or generated content is validated declarative data. Optional services require consent before sending user content. Document attribution, license (MIT proposed) and deployment prerequisites.
- **Delivery stack.** Use strict TypeScript with pnpm workspaces, Vite, React, Zustand, Tailwind, Phaser 3, Zod, IndexedDB and Recharts. Use Vitest, Playwright and GitHub Actions for verification. Tauri 2 wraps the web build at the desktop milestone. Preserve each working slice and record deferred gates.

## Installed tools

| Area | Observed on Linux x86_64 | Consequence for bootstrap |
| --- | --- | --- |
| JavaScript | Node 26.14.0, npm 12.2.3, pnpm 10.28.0. Corepack, tsc, Vite and Playwright CLI absent from PATH. | Both sibling manifests pin this pnpm version. Install build and test tools as workspace dependencies. |
| Browsers | Firefox 161.0.1 and Brave 139.1.81.135 on PATH. Playwright cache contains Chromium and headless shell revision 1259. Shell reports Chrome for Testing 160.0.8195.19. | Use an installed browser for the first visual check. The newer scaffold pins Playwright 1.56.1, which requests shell revision 1194. Provision its matching shell for E2E. Only version probes ran here. |
| Native build | Rust/Cargo 1.97.1, installed Rust target x86_64-unknown-linux-gnu, GCC 16.2.1, Clang 23.1.5, CMake 4.5.1, Ninja 1.13.2, Make 4.4.1, Python 3.14.10. | Web and worker can be built independently of desktop packaging. |
| Linux desktop | GTK 3.24.52 and libsoup 3.8.1 visible to pkg-config. No webkit2gtk-4.1 or javascriptcoregtk-4.1 metadata, no cargo-tauri on PATH. | Recheck Linux Tauri 2 prerequisites at the desktop milestone. |

**Runtime for the first verification.** Both worktrees select Node 26.14.0 and pnpm 10.28.0. The profile workspace also admits Node `^22.12.0 || ^24.0.0 || ^26.0.0` in its manifest. The verification target is Linux x86_64 with the installed Node version for headless execution and Playwright 1.56.1’s Chromium 141.0.7390.37 headless shell for the browser worker. Determinism on that pair is pending the same-engine, same-config, same-seed and same-command comparison.

## Shortest path to the visible run

| Order | Work and observable exit condition |
| --- | --- |
| 1 · Workspace and contracts | Integrate the existing workspace, verify its full pipeline, then define versioned config, commands, snapshots and events. Validate one reachable obstacle course with a fork, six preset characters, equal starting capabilities and an explicit seed. Gate on frozen install and green CI, including schema tests. |
| 2 · Headless obstacle run | Advance fixed ticks using limited observations, trait-weighted action choices, navigation and collision-safe movement. On the reference seed, all six reach the goal within the scenario tick limit. Run twice and compare ordered event digests and finish ticks. Exercise timeout separately and show unfinished participants as DNF. |
| 3 · Visible obstacle run | Quick Start loads that same config in a worker. Draw six named agents and obstacles in Phaser. Observe continuous movement, pause, single-step and resume to a results view derived from finish events. Verify the browser and headless runs agree on finish ticks, ties and DNF for identical inputs, also at a second speed. Capture the command, seed, result and browser evidence in the handoff. |

Phase 0 inspection is complete. Workspace integration, frozen install and CI are the first open gates. The six-agent run and all later gameplay gates are pending. The [handoff](HANDOFF.md) gives the exact resume commands.
