# Handoff

## V3 integrated stabilization handoff · 2026-12-30

All four V3 stabilization workstreams (`persistence`, `scheduler`, `scoring`, `web-stability`) are integrated with cross-package, memory-bound, runner, CI, and doc-drift fixes recorded in [docs/V3_DEVELOPMENT_PLAN.md](docs/V3_DEVELOPMENT_PLAN.md#7-integrated-stabilization-checkpoint--2026-12-30) and [docs/V3_BASELINE.md](docs/V3_BASELINE.md#integrated-stabilization-checkpoint--2026-12-30). **Release remains on hold** until the verifier runs the installed workspace/browser suites and the Host Integration Lead creates the verified Git checkpoint.

- **Verified locally (no `node_modules`):** **94/94** dependency-free checks passed (`components` 27/27, `native` 20/20, `tooling` 15/15, `evidence` 4/4, `desktop` 6/6, `services` 15/15, `rust` 7/7), `node --check` passed on `sw.js` and modified `.ts` files, and `bench-native` matched digest `aafff708…` across `0.5×`–`10×` with flat 500k-tick soak retention.
- **Unavailable / blocked here:** Git metadata/commits/push (linked `.git` outside sandbox, `exit 128`), `pnpm install --frozen-lockfile`, `bench-core`/`soak-core`, `lint`/`typecheck`/`build`/`test`/browser/`persistence`/`render`/`licenses`, hardware GPU `60` FPS measurement, and native Tauri 2 builds (`webkit2gtk-4.1`/`cargo-tauri`/Windows/macOS absent).

### Host Integration Lead · Atomic conventional commits & development branch checkpoint

Verify status/base commit first, create or switch to your configured development branch (never force-push or commit directly to protected `main`), run the verifier commands below, then commit each increment atomically and push the verified development branch:

```sh
git status --short --branch --untracked-files=all
git rev-parse HEAD && git branch -a && git remote -v
git switch -c dev/v3-stabilization   # or reuse your configured dev branch

# Verifier sequence (provisioned runner with loopback & Playwright Chromium):
node scripts/v3/install-locked.mjs
node scripts/v3/verify.mjs baseline
node scripts/v3/verify.mjs targeted tests/v3/scoring/scoring.test.ts tests/v3/persistence/recovery.test.ts tests/v3/scheduler/scheduler.test.ts tests/v3/scheduler/traffic.test.ts tests/v3/web-stability/web-stability.test.ts
node scripts/v3/verify.mjs capacity
node scripts/v3/verify.mjs bench-core
node scripts/v3/verify.mjs bench-native
node scripts/v3/verify.mjs soak-core
node scripts/v3/verify.mjs persistence
node scripts/v3/verify.mjs render
node scripts/v3/verify.mjs licenses

# Atomic conventional commit protocol (adjust staging for any pre-existing workstream diffs):
git add packages/core/src/simulation/{model,run,subsystems}.ts packages/core/src/objectives/evaluator.ts tests/v3/scoring/scoring.test.ts
git commit -m "fix(core): wire long-duration bounds, cache checkpoint bytes, and pass actorView in lastActive"

git add packages/renderer/src/scene.ts apps/web/src/app/AppShell.tsx apps/web/src/storage/database.ts tests/v3/web-stability/checks.spec.mjs
git commit -m "fix(web): key arena/standings by launchId, align share-hash regex, include scale in renderer keys, and keep delete error cause"

git add scripts/v3/verify.mjs .github/workflows/ci.yml
git commit -m "ci(verify): include web-stability checks, tooling, evidence, and rust security tests"

git add docs/desktop.md docs/policy-evaluation.md docs/V2_DEVELOPMENT_PLAN.md docs/V3_DEVELOPMENT_PLAN.md docs/V3_BASELINE.md README.md CONTRIBUTING.md DEVELOPMENT_STATE.md HANDOFF.md
git commit -m "docs: reconcile doc drift and record integrated V3 stabilization checkpoint"

git push -u origin dev/v3-stabilization   # only after verifier passes; never push protected main or force-push
```

> **Apply this checkpoint protocol at every subsequent integration gate** (Phase B slices: `policy.worker.ts`, `analytics`/`ai-providers` package-export migration + standalone `tsconfig.json`, legacy `idb-keyval`/`Profile explorer` retirement, hardware GPU benchmark, and `.github/workflows/desktop.yml` native matrix).

## V3 verification handoff · 2026-12-29

See the [baseline ledger](docs/V3_BASELINE.md) for exact commands, reproduction conditions and owners. The current restricted run exited 1 at services with loopback denied. The earlier 176 s pass predates the current tooling. Keep both results separate.

- **Verifier** — Run `node scripts/v3/install-locked.mjs` then `node scripts/v3/verify.mjs baseline` on a host with working loopback and Playwright Chromium. Preserve live JSON under `test-results/v3-browser/` before repeating. The restricted run did not install packages.
- **Implementation** — Use `node scripts/v3/verify.mjs targeted <test-files...>` for affected tests. Run `tooling` for dispatch checks and `evidence` to verify the archived traces, browser results and extracted video attachments. All 19 checks passed. The three-worker Vitest run passed all 353 cases. Default concurrency hit two 5 s deadlines under load and passed all 353 cases on a separate rerun after the soak.
- **Performance** — Run `bench-core`, `bench-native`, `soak-core`, `persistence` and `render` separately. [Core soak](benchmarks/v3/core-hour.json) covered 108,000 ticks and 180,001 events. The archived SwiftShader run delivered 29.9780 ticks/s and 27.4798 FPS. Reference GPU, desktop packaging, browser quota and license checks remain open.

## V3 Phase A audit, workflow & blocked work · 2026-12-29

**Gate status: Hold Phases 0–7 & V3 (awaiting host Git branch creation, verifier frozen install + workspace suite, hardware-GPU benchmark, and native desktop runners; external deployment/signing/hosted services NOT authorized).**

- **Plan & full inventory:** [docs/V3_DEVELOPMENT_PLAN.md](docs/V3_DEVELOPMENT_PLAN.md) records the complete checkout audit, package boundaries, simulation algorithms, randomness, learning, policies, persistence, replay, workers, rendering, user flows, doc drift, lead-managed integration workflow, ownership map, and measurable release criteria.
- **Local verification executed (Linux x64, Node `v26.14.0`, pnpm `10.28.0`, `rustc`/`cargo` `1.97.1`, no `node_modules`):**
  - `node --test --test-isolation=none --test-reporter=spec tests/core/primitives.spec.mjs tests/acceptance/native.mjs apps/web/src/results/story.spec.mjs apps/web/src/setup/allocation.spec.mjs apps/web/src/setup/conceptBuilder.spec.mjs packages/core/src/decision/adaptation.spec.mjs packages/renderer/src/capture/knowledge.spec.mjs` → **38/38 pass** (observation hash `38e37fb9e2cff5bbea08ce8105dc72742fae6e0317c55ce7ac0e9e6faf1c840e`, social hash `d5854411a6cfb8fcd6eafe723421a1b7afeed1c25660f55fc838c257c15ee422`).
  - `node --test apps/desktop/scripts/verify-config.mjs` → **6/6 pass**.
  - `node --test services/ai-proxy/test/handler.test.mjs` → **5/5 pass**; `services/ai-proxy/test/server.test.mjs` → **6/6 pass**; `services/gallery/test/gallery-service.test.mjs` → **4/4 pass** (loopback `127.0.0.1` listen worked in this sandbox).
  - `node --check apps/web/public/sw.js` + standalone VM check (root, `/traitverse/`, ~4,000-char `#scenario=v1.` reload, oversized/asset/cross-scope rejections) → **pass**.
  - `packages/core/src/personality/personality.spec.mjs` → **blocked without `node_modules`** (`ERR_MODULE_NOT_FOUND: vitest`).
  - **Total dependency-free pass count:** **59/59** (+ `sw.js` syntax/VM check).

### Provider & environment limitations (preserved blocked work)

| Blocked item | Reason / limitation | Owner / resume path |
| --- | --- | --- |
| Git status, revision, branches, remotes, history, branch creation (`dev/v3-integration`), commit & push | Linked-worktree `.git` points outside this sandbox (`exit 128: fatal: gitfile does not point to a valid repository`). Headless policy forbids sandbox bypass, direct `.git` reads, and leaving the workspace. | **Host Integration Lead:** run `git status`/`rev-parse`/`branch -a`/`remote -v`/`log`, verify base commit (prior record cites `36d4573`, `hybrid/t_3f13d6bf45`, `origin/main`), create `dev/v3-integration`, commit these 3 docs conventionally, push verified dev branch only. |
| `pnpm install --frozen-lockfile`, `oxlint`, `tsc -b`, `vite build`, `vitest`, `playwright` (`pnpm test:e2e`, `quick-start`, `benchmark`, `personality.spec.mjs`, video export) | `node_modules` absent; package install and network are disabled in headless mode. | **Verifier runner:** run the sequence in [Resume full-product acceptance](#resume-full-product-acceptance) (root + `VITE_BASE_PATH=/traitverse/` + `quick-start` + `ten-agent` capacity + `benchmark` + `pnpm licenses list`). |
| `DEVELOPMENT_PROMPT.md` reconciliation | Absent from this worktree (prior 2026-12-20 handoff cites `/data/traitverse/DEVELOPMENT_PROMPT.md`, SHA-256 `15440154…`). | **Host Lead:** confirm hash against main checkout outside sandbox if required. |
| Native desktop installers (Linux `.deb`/`.AppImage`, Windows NSIS `.exe`, macOS ARM64/Intel `.dmg`/`.app`) & WebView runtime checks | `webkit2gtk-4.1`, `javascriptcoregtk-4.1`, `cargo-tauri`, Windows, and macOS hosts are absent locally. | **CI / platform runners:** trigger `.github/workflows/desktop.yml` (`workflow_dispatch`, unsigned `contents: read`). |
| Ten-agent 60 FPS target & tick headroom | Latest recorded benchmark artifact (`tests/e2e/benchmark/artifacts/.../ten-agents.json`) is SwiftShader software WebGL: `16.1739` FPS (fail vs `60`), `30.0135` ticks/s (zero margin), p95 draw gap `81.8 ms`, `8` lag reports. | **Renderer + hardware runner:** profile `scene.ts`, fix `redrawTrails` missing `scale` key, re-benchmark on hardware GPU. |
| Optional AI providers, signing/notarization, external hosting (`wrangler.jsonc`, `services/*`) | No external network, credentials, certificates, or deployment authorization. | **Explicit owner approval required** before any external publish, signing, or hosted service rollout. |

### Open V3 work preserved for next isolated worker slices

1. **Doc drift (Lead):** reconcile `docs/desktop.md` (lines 66 `media-src`, 85 download extensions, 192 `apps/desktop/package.json` check), `docs/V2_DEVELOPMENT_PLAN.md` (stale audit bullets), `docs/policy-evaluation.md:5` (`actionSummary.test.ts:96`), `README.md:183-184` (stale troubleshooting notes), and `CONTRIBUTING.md:90` (`test.fail` count).
2. **TypeScript project references (Lead):** add `tsconfig.json` for `packages/analytics` and `packages/ai-providers` and reference them from root `tsconfig.json`; add `security.rs`, `quick-start` parity, and `ten-agent` capacity steps to `.github/workflows/ci.yml`.
3. **Hardening (isolated worker slices):**
   - `apps/web/src/worker/policy.worker.ts` — replace 10-line hardcoded stub with configurable config/seed/budget protocol, progress, cancel, and error handling.
   - `apps/web/src/storage/database.ts` — attach `onversionchange` handler; plan retirement of unversioned `idb-keyval` in `preferences.ts` and check `App.tsx` legacy `Profile explorer`.
   - `packages/renderer/src/scene.ts:636` — include `scale` in `redrawTrails` cache key.
   - `apps/web/src/app/AppShell.tsx:142` — add monotonic `launchId` to `ArenaWorkspace` React `key`.
4. **Lead-managed serialization:** assign non-overlapping worker worktrees off `dev/v3-integration`; only the Lead edits shared docs (`DEVELOPMENT_STATE.md`, `HANDOFF.md`, `docs/ARCHITECTURE.md`, ADRs), lockfiles, root configs, and CI, runs conventional commits, executes full verifier gates, and pushes the verified development branch (no force pushes, no protected-branch commits).

### Host Lead Git bootstrap commands

```sh
git status --short --branch --untracked-files=all
git rev-parse HEAD
git branch -a
git remote -v
git log -n 10 --oneline --decorate
git switch -c dev/v3-integration
git add docs/V3_DEVELOPMENT_PLAN.md DEVELOPMENT_STATE.md HANDOFF.md
git commit -m "docs: record V3 audit, inventory, and lead-managed workflow"
```

## V2 continuation pass · 2026-12-27 · Verification pending

- **Changes completed** (see [docs/V2_DEVELOPMENT_PLAN.md](docs/V2_DEVELOPMENT_PLAN.md) for full detail):
  - Fixed `apps/web/public/sw.js` offline long share-URL navigation reload (keeping `2,048`-char cap on asset fetches/writes and pathnames while accepting `#scenario=v1.` fragments up to `64 KiB + 2 KiB`), aligned scope-prefix & subpath `mapDeps` checks with `discovery.ts`, expanded `apps/web/src/offline/offline.test.ts`, and removed the resolved `test.fail` annotation from `tests/smoke/player.spec.ts`.
  - Guarded `apps/web/src/setup/CharacterCard.tsx` against missing trait IDs and added offline deterministic keyword-to-trait character builder `apps/web/src/setup/conceptBuilder.ts` (+ `conceptBuilder.spec.mjs`) wired into `RosterEditor.tsx` and `QuickStartCard.tsx`.
  - Added trail redraw caching and opt-in `Vision` sensor range overlay matching core perception range across `packages/renderer/src/{types,renderer,scene}.ts`, `apps/web/src/app/courseCatalog.ts`, `CameraToolbar.tsx`, `ArenaCanvas.tsx`, and `ArenaWorkspace.tsx`; updated `ArenaStrip.tsx` to show up to two recent highlights.
  - Added `traitTimeline`, `dimensionDeltas`, and `resourceSummary` in `apps/web/src/results/story.ts` (+ `story.spec.mjs`), displayed them in `RunStory.tsx`, and wired `Rematch (new seed)` through `ResultsPanel.tsx`, `ArenaWorkspace.tsx`, and `AppShell.tsx`.
  - Fixed stale `docs/desktop.md` `apps/desktop/package.json` note and refreshed `README.md`.
- **Verified locally (Node `v26.14.0`, no `node_modules`)**:
  - `node --test --test-isolation=none --test-reporter=spec tests/core/primitives.spec.mjs tests/acceptance/native.mjs apps/web/src/results/story.spec.mjs apps/web/src/setup/allocation.spec.mjs apps/web/src/setup/conceptBuilder.spec.mjs packages/core/src/decision/adaptation.spec.mjs packages/renderer/src/capture/knowledge.spec.mjs` → **38/38 pass** (canonical hashes unchanged).
  - `node --test apps/desktop/scripts/verify-config.mjs` → **6/6 pass**.
  - Standalone Node `vm` check on `apps/web/public/sw.js` → **pass** (root + `/traitverse/` subpath + long `#scenario=v1.` offline reload + oversized/cross-scope rejections).
- **Pending verifier / external gates**: `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm typecheck`, `pnpm build` (root and `VITE_BASE_PATH=/traitverse/`), `pnpm test` (including updated `offline.test.ts`), `pnpm test:e2e` (confirming long share-URL reload passes without `test.fail`, plus 4 IndexedDB migration cases), exported video decode, GPU benchmark, and native desktop CI builds. Note: `.git` in this linked worktree is read-only inside the sandbox; no commit, push, or publication performed here.

## V2 · 2026-12-27 · Verification pending

- Phase A audit at `36d4573` on `hybrid/t_3f13d6bf45` is recorded in [the V2 plan](docs/V2_DEVELOPMENT_PLAN.md). The original prompt is absent. See the plan for source findings, ownership and dependency order.
- Node 26 native core/acceptance checks passed 20/20. Service/desktop tests passed 11, failed 4 and cancelled 6 under localhost listen restrictions. Workspace commands require verifier-provided dependencies. No installs or escalation in the headless worktree.
- Git cannot stage the audit because the linked worktree index is read-only. Only origin/main is tracked remotely. Preserve this working tree for the HybridDev verifier and commit integration there. No push, publication or native signing performed.

## Full-product acceptance & final handoff · 2026-12-26

**Gate status: Hold Phases 0–7 (local verification candidate only; external deployment, signing, notarization, and hosted service deployment are NOT authorized).**

### Verified platforms, artifacts & unverified runners

| Platform / target | Status | Artifacts / evidence |
| --- | --- | --- |
| **Linux x64 (Node `v26.14.0`, `rustc` `1.97.1`, dependency-free)** | **Verified (local)** | `apps/desktop/scripts/verify-config.mjs` (6/6), `services/ai-proxy` + `services/gallery` tests (15/15), `tests/core/primitives.spec.mjs` + `tests/acceptance/native.mjs` (20/20), `apps/desktop/src-tauri/src/security.rs` (`rustc --edition 2021 -D warnings --test`, 7/7), `collect-artifacts.mjs` synthetic `.deb` checksum test, `node --check` on `services/**/*.mjs` & `apps/desktop/scripts/*.mjs`, Node 26 TS-strip + syntax checks on all 4 touched/added test files. |
| **Web workspace (`pnpm lint`/`typecheck`/`build`/`test`/`test:e2e`)** | **Pending verifier runner** | `node_modules` is absent in this worktree (install reserved for verifier). Root (`/`), subpath (`/traitverse/`), Quick Start parity, and `representative-export-video` (`test-results/` attachment from `tests/smoke/full-product.spec.ts`) await verifier execution. Prior 2026-12-26 MVP baseline passed on Linux x64 / Chromium `141.0.7390.37` (see [docs/acceptance/mvp.md](docs/acceptance/mvp.md)). |
| **Linux x64 desktop (`.deb`, `.AppImage`)** | **Unverified / Unmet** | `webkit2gtk-4.1`, `javascriptcoregtk-4.1`, and `cargo-tauri` are absent locally. Build/verify on `.github/workflows/desktop.yml` (`ubuntu-24.04`). |
| **Windows x64 desktop (NSIS `.exe`)** | **Unverified / Unmet** | No Windows host locally. Build/verify on `.github/workflows/desktop.yml` (`windows-latest`). |
| **macOS ARM64 & Intel x64 desktop (`.dmg`, `.app`)** | **Unverified / Unmet** | No macOS host locally. Build/verify on `.github/workflows/desktop.yml` (`macos-15`, `macos-15-intel`). |
| **Representative exported video (Chromium)** | **Pending verifier runner** | `tests/smoke/full-product.spec.ts` captures `Cinematic 16:9` (`1280×720`) WebM/MP4 offline, decodes `<video>` preview (`readyState >= 2`), validates EBML/`ftyp` magic bytes, downloads, and attaches video + JSON report. Not executed here (no Playwright CLI without `node_modules`). Firefox/Safari capture remains unverified. |

### Key artifacts & documentation

- Acceptance matrices: [docs/acceptance/full-product.md](docs/acceptance/full-product.md) (Phases 0–7), [docs/acceptance/mvp.md](docs/acceptance/mvp.md) (historical MVP baseline)
- Benchmarks & storage bounds: [docs/benchmarks/long-runs-and-storage.md](docs/benchmarks/long-runs-and-storage.md), [docs/benchmarks/ten-agents.md](docs/benchmarks/ten-agents.md)
- Release notes: [docs/releases/full-product-rc-notes.md](docs/releases/full-product-rc-notes.md), [docs/releases/mvp-notes.md](docs/releases/mvp-notes.md)
- Licensing & deployment docs: [LICENSE](LICENSE), [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md), [docs/deployment/static-hosting.md](docs/deployment/static-hosting.md), [docs/desktop.md](docs/desktop.md)
- Acceptance suites: [tests/acceptance/full-product.test.ts](tests/acceptance/full-product.test.ts), [tests/smoke/full-product.spec.ts](tests/smoke/full-product.spec.ts), [tests/smoke/migration.spec.ts](tests/smoke/migration.spec.ts), [tests/smoke/player.spec.ts](tests/smoke/player.spec.ts)
- Workflows: [.github/workflows/ci.yml](.github/workflows/ci.yml), [.github/workflows/desktop.yml](.github/workflows/desktop.yml)

### Remaining defects & limitations

1. **Long share-URL offline reload (`test.fail` retained)**: `apps/web/public/sw.js:31` still rejects raw URLs `> 2,048` characters (`~2,795`-char generated hash → `net::ERR_FAILED`). Use JSON envelopes until fixed in app source.
2. **Ten-agent SwiftShader rendering target**: `16.1739` FPS vs. `60` FPS target and `30.0135` ticks/s (no margin) on software WebGL ([docs/benchmarks/ten-agents.md](docs/benchmarks/ten-agents.md)). Hardware-GPU benchmark required.
3. **Recheck prior `oxlint` errors in verifier**: `docs/policy-evaluation.md` cited `apps/web/src/capture/useCanvasCapture.ts:196` and `apps/web/src/arena/ArenaWorkspace.tsx:220,224` (outside write scope).
4. **IndexedDB `test.fail` annotations removed pending verifier check**: `tests/smoke/migration.spec.ts` and `tests/smoke/player.spec.ts` (3 Save Replay cases) had annotations removed to match `AppShell.tsx:26`'s queued v2 open; confirm all 4 pass in `pnpm test:e2e`.
5. **Stale doc line**: `docs/desktop.md:9` still claims `apps/desktop/` has no `package.json` despite active `apps/desktop/package.json` and `pnpm-lock.yaml` entry (outside write scope).
6. **Subpath `sw.js` regex & manual checks**: static `mapDeps` regex caveat on `/<base>/assets/...`, indefinite heap/quota soak, cross-browser video export, manual screen-reader/zoom/contrast/touch review, and full `pnpm licenses list` + `cargo metadata` license archives remain open.
7. **Fictional mechanics disclaimer**: all traits, dimensions, learning policies, Q-values, rewards, and emergence rules are fictional game mechanics and make no scientific claims.

### Outstanding authorizations (separate from local candidate)

Do **not** deploy externally, push public release tags, upload store packages, configure signing/notarization certificates, or operate hosted `services/ai-proxy` / `services/gallery` until explicit owner approval covers:
1. Target static host, domain, `VITE_BASE_PATH`, and release version/tag.
2. Gate sign-off or waiver for `sw.js` long-URL reload, SwiftShader FPS baseline, any remaining lint items, and unverified native desktop installers.
3. Code-signing / notarization credentials (Windows Authenticode, macOS Developer ID + notarization) kept strictly outside the repo and default CI workflow.
4. Hosting/moderation/privacy/secret-management review for optional `services/ai-proxy` and `services/gallery` deployments.
5. Archived `pnpm licenses list --json` and `cargo metadata` transitive license review.

### Resume full-product acceptance

Run from the repository root on the verifier runner (Linux x64, Node `v26.14.0` or `22.15.0`, pnpm `10.28.0`, Chromium matching `@playwright/test@1.56.1`):

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm build
pnpm test
node --test apps/desktop/scripts/verify-config.mjs
node --test services/ai-proxy/test/*.test.mjs services/gallery/test/*.test.mjs
node --test --test-isolation=none --test-reporter=spec tests/core/primitives.spec.mjs tests/acceptance/native.mjs
node --experimental-strip-types --input-type=module -e "import {checkBundle} from './tests/acceptance/bundle.ts'; console.info('Production assets checked', checkBundle('apps/web/dist'))"
pnpm test:e2e
```

Inspect the Playwright `representative-export-video` and `representative-export-report.json` attachments under `test-results/`, and optionally run `ffprobe` on the exported `.webm`/`.mp4` file. Then run subpath build, serial comparison/capacity/benchmark suites, and license export (delete `tests/e2e/quick-start/build` before rerunning `pnpm lint`):

```sh
VITE_BASE_PATH=/traitverse/ pnpm build
node --experimental-strip-types --input-type=module -e "import {checkBundle} from './tests/acceptance/bundle.ts'; console.info('Subpath assets checked', checkBundle('apps/web/dist'))"
grep -o '/traitverse/assets/[^"'\'']*' apps/web/dist/index.html apps/web/dist/assets/index-*.js | sort -u
pnpm build
pnpm exec playwright test --config tests/e2e/quick-start/playwright.config.ts --workers=1
pnpm exec vitest run tests/acceptance/runs.test.ts -t 'ten-agent core capacity' --maxWorkers=1 --minWorkers=1
pnpm exec playwright test --config tests/e2e/benchmark/playwright.config.ts --workers=1
pnpm licenses list --prod
pnpm licenses list --json
```

For native desktop verification on runners with OS WebView deps (or GitHub Actions `workflow_dispatch` on `.github/workflows/desktop.yml`):

```sh
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib
# Linux x64: cd apps/desktop && APPIMAGE_EXTRACT_AND_RUN=1 pnpm dlx @tauri-apps/cli@2 build --target x86_64-unknown-linux-gnu --bundles deb,appimage --config src-tauri/tauri.ci.conf.json
# Windows x64: cd apps/desktop && pnpm dlx @tauri-apps/cli@2 build --target x86_64-pc-windows-msvc --bundles nsis --config src-tauri/tauri.ci.conf.json
# macOS ARM64/x64: cd apps/desktop && pnpm dlx @tauri-apps/cli@2 build --target aarch64-apple-darwin --bundles dmg,app --config src-tauri/tauri.ci.conf.json
```

## Phases 5–7 integration status · 2026-12-26

**Gate status: Hold phases 5–7 (awaiting verifier frozen install, build/lint/typecheck/test/E2E, and native Tauri builds; external publication/signing NOT authorized).**

| Phase / Area | Observed implementation status | Evidence / remaining verification |
| --- | --- | --- |
| Phase 5 · Seven modes, rules, long runs & creation | **Implemented in source; awaiting verifier build/test/E2E.** All 7 modes (`obstacle-course`, `coop-gate`, `maze-puzzle`, `resource-survival`, `resource-competition`, `long-term-progression`, `custom-sandbox`) and variants are reachable in `Setup & Demo`, `CuratedMapsPanel`, `Editor`, `Sharing`, and `Experiments`. All 4 creation methods (curated, procedural `lanes`/`gauntlet`/`courtyard`, drag-and-drop editor with `EditorRulesPanel`, optional AI assistant) are mounted. `ScenarioObjectives.evaluateRoster` activates teams, `teamRule`, elimination, recovery, and event compaction whenever `Configuration.runtime.ruleset` is present; canonical `obstacle-course` keeps `runtime` omitted. | `node --test tests/core/primitives.spec.mjs tests/acceptance/native.mjs` passed 20/20 here. Full Vitest, `tsc -b`, `oxlint`, `vite build`, and Chromium E2E pending verifier install. |
| Phase 6 · Optional AI providers & Q-policies | **Implemented in source; opt-in disabled by default.** `CreateView` mounts `AiAssistantPanel` (defaults `local-template`, requires explicit consent + secret scan, stores only non-secret settings under `ui`/`ai-provider-settings`). `Settings` mounts `PolicyPanel` (defaults `heuristic-utility@1.0.0`; `policy.worker.ts` trains bounded sample tabular Q-policies off-thread; replays verify embedded checksum/canonical artifact and preserve recorded policy; one-click demo stays heuristic). `packages/analytics/src/policy-evaluation/` ships paired evaluation. | `node --test services/ai-proxy/test/*.test.mjs` passed (all 11 proxy/handler tests). Vitest (`tests/policy/`, `apps/web/src/ai/`) and browser UI flows pending verifier install. |
| Phase 7 · Gallery, capture & desktop shell | **Implemented in source; local-only/unsigned.** `AppShell` mounts `GalleryView` (local fallback in `settings` store under `gallery.local.v1`; `initialServiceUrl={null}` when `window.__TRAITVERSE_DESKTOP__ === true`; opt-in HTTPS/loopback remote adapter for `services/gallery`). Arena mounts `CapturePanel` and `ReplayCaptureControls` (video-only `webm`/`mp4` when browser codecs exist). `apps/desktop` wraps `apps/web/dist/` in Tauri 2 with zero plugins/custom IPC, `media-src: 'blob:'`, and safe `.json`/`.csv`/`.webm`/`.mp4` downloads. | `node --test services/gallery/test/*.test.mjs` passed (4/4). `node --test apps/desktop/scripts/verify-config.mjs` passed (6/6). `node --check apps/desktop/scripts/*.mjs` passed. Cargo/Tauri native builds (Linux `webkit2gtk-4.1`, Windows WebView2, macOS WKWebView) and live capture export tests remain unverified. |
| Migrations, manifests & shell fixes | **Reconciled in source.** `AppShell.tsx` queues `getStorage().open()` (IndexedDB v2) before `main.tsx` invokes `loadPreference()` (v1 `idb-keyval`). All 9 workspace manifests match `pnpm-lock.yaml` with 0 mismatches. Fixed multi-trait gallery import accumulation, nested `<main>` landmarks, dismissible info/error notices, clearable gallery draft bar, editor `Test Play` recovery on ruleset failure, `CreateView` object-kind SVG colors, redundant `ui-settings` hydration write, `model.ts` emergence trait/rule deduplication, and `replay.ts` `canonicalJson`/`fnv1a32` reuse. Added `apps/web/src/settings/settings.test.ts` and [ADR 0003](docs/adr/0003-phases-5-7-integration.md). | Manifest/lockfile check script: 9/9 OK, 0 mismatches. `apps/web/src/settings/settings.test.ts`, `storage.test.ts`, `worker.test.ts`, and `tests/smoke/migration.spec.ts` await verifier run. |

### Out-of-scope follow-ups for verifier / owners

1. **`tests/smoke/migration.spec.ts` & `tests/smoke/player.spec.ts`:** Remove `test.fail(true, ...)` annotations on the 4 IndexedDB upgrade/Save Replay cases if they unexpectedly pass with `AppShell`'s queued v2 open.
2. **`apps/web/public/sw.js`:** Still rejects raw URLs > 2,048 characters (affects offline reload of ~2,795-char share URLs) and uses a static `mapDeps` regex.
3. **`docs/desktop.md` line 9:** Still states "`apps/desktop/` intentionally has no `package.json`" even though `apps/desktop/package.json`, `pnpm-lock.yaml`, and `verify-config.mjs` intentionally include it.
4. **Policy/capture notes from `docs/policy-evaluation.md`:** Confirm `oxlint` and `vitest` across `apps/web/src/capture/useCanvasCapture.ts`, `apps/web/src/arena/ArenaWorkspace.tsx`, and `apps/web/src/capture/actionSummary.test.ts` (line 96 already expects `00:02.0`).
5. **Authorization & native validation:** Signing, notarization, external hosting, and hosted `ai-proxy`/`gallery` deployment remain unauthorized; ten-agent SwiftShader FPS (`16.17` vs `60` FPS baseline) remains open.

### Verifier commands for Phases 5–7 integration

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm build
pnpm test
node --test apps/desktop/scripts/verify-config.mjs
node --test services/ai-proxy/test/*.test.mjs services/gallery/test/*.test.mjs
node --test --test-isolation=none --test-reporter=spec tests/core/primitives.spec.mjs tests/acceptance/native.mjs
node --input-type=module -e "import {checkBundle} from './tests/acceptance/bundle.ts'; console.info('Production assets checked', checkBundle('apps/web/dist'))"
pnpm test:e2e
```

## Static hosting, docs & release-candidate handoff · 2026-12-26

**Gate status: Hold phases 2–4 (local preparation only; external publication NOT authorized).** All MVP acceptance blockers from the 2026-12-26 baseline below remain open (IndexedDB v1→v2 upgrade blocker, 2,795-char share-URL offline reload, 16.17 FPS SwiftShader browser benchmark / zero tick headroom, team scoring adapter `teams: []` / `teamRule: null`, and end-to-end elimination `eliminationWhen: null`). Changes in this pass also await verifier execution of `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm test`, `pnpm test:e2e`, subpath build inspection, and `pnpm licenses list`.

### Changes in this pass

| Path | Purpose |
| --- | --- |
| `apps/web/src/offline/basePath.ts` | Pure ES2022 `normalizeHostingBasePath`, `resolveOfflineAssetUrl`, and `resolveServiceWorkerUrls` helpers (rejects traversal, protocol-relative, query/hash, credentials, backslashes, unsupported schemes). |
| `apps/web/vite.config.ts` | Configures Vite `base` from `VITE_BASE_PATH` (default `'/'`) and `worker: { format: 'es' }`. |
| `apps/web/src/offline/discovery.ts` | Adds scope-pathname prefix enforcement in `normalizeSameOriginUrl` and matches base-prefixed `/<base>/assets/...` literals in `extractBundleAssetUrls`. |
| `apps/web/src/offline/register.ts` | Reads `import.meta.env.BASE_URL` (or optional `options.basePath`) to register `<base>sw.js` with scope `<base>`, falling back to `./sw.js` / `./` on split-origin CDNs. |
| `apps/web/src/offline/index.ts`, `apps/web/src/offline/offline.test.ts` | Exports `basePath` helpers and adds unit tests for base-path normalization, invalid input rejection, subpath HTML/bundle/worker discovery, scope filtering, and registration. |
| `README.md`, `CONTRIBUTING.md`, `docs/ARCHITECTURE.md` | Documents prerequisites, install, dev, build (root and subpath), runnable verification commands, shipped vs. open/later phases, controls/shortcuts, curated scenarios, content authoring, troubleshooting, contributor rules, and full package/offline architecture. |
| `LICENSE`, `THIRD_PARTY_LICENSES.md` | MIT license for project-owned work and direct-dependency attribution matrix from manifests/lockfile (full transitive export pending installed `node_modules`). |
| `docs/deployment/static-hosting.md`, `docs/releases/mvp-notes.md` | Deployment/base-path/header/troubleshooting guide, known `sw.js` limits, and MVP release notes tied to verified 2026-12-26 results. |

### Artifact locations

| Artifact | Location | Status in this worktree |
| --- | --- | --- |
| Default root static bundle (`/`) | `apps/web/dist/` (`index.html`, `sw.js`, `assets/index-*.js`, `assets/index-*.css`, `assets/simulation.worker-*.js`, `assets/experiment.worker-*.js`) | Not yet built here (`node_modules` absent); verifier builds via `pnpm build`. |
| Subpath static bundle (e.g. `/traitverse/`) | `apps/web/dist/` (when built with `VITE_BASE_PATH=/traitverse/ pnpm build`) | Not yet built here; inspect locally, then restore root build before running `pnpm test` / `pnpm test:e2e`. |
| Quick Start parity bundle | `tests/e2e/quick-start/build/` | Generated by Quick Start Playwright project (delete before rerunning `pnpm lint`). |
| Ten-agent benchmark report | `tests/e2e/benchmark/artifacts/ten-agents-ten-agents-sust-00fc8--and-60-arena-draws-s-at-1×/ten-agents.json` | Recorded in [docs/benchmarks/ten-agents.md](docs/benchmarks/ten-agents.md). |
| Acceptance matrix & release notes | [docs/acceptance/mvp.md](docs/acceptance/mvp.md), [docs/releases/mvp-notes.md](docs/releases/mvp-notes.md) | Present on disk. |
| Deployment guide & licensing | [docs/deployment/static-hosting.md](docs/deployment/static-hosting.md), [LICENSE](LICENSE), [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) | Present on disk (`pnpm licenses list --json` export pending install). |

### Verifier commands (including subpath base-path check)

Run from the repository root (default root verification first, then subpath check, then restore root build if keeping local root artifacts):

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm build
pnpm test
node --input-type=module -e "import {checkBundle} from './tests/acceptance/bundle.ts'; console.info('Production assets checked', checkBundle('apps/web/dist'))"
node --test --test-isolation=none --test-reporter=spec tests/core/primitives.spec.mjs tests/acceptance/native.mjs
pnpm test:e2e
VITE_BASE_PATH=/traitverse/ pnpm build
node --input-type=module -e "import {checkBundle} from './tests/acceptance/bundle.ts'; console.info('Subpath assets checked', checkBundle('apps/web/dist'))"
grep -o '/traitverse/assets/[^"'\'']*' apps/web/dist/index.html apps/web/dist/assets/index-*.js | sort -u
pnpm licenses list --prod
pnpm licenses list --json
pnpm build
```

> Confirm the `grep` output lists `/traitverse/assets/index-*.js`, `/traitverse/assets/index-*.css`, `/traitverse/assets/simulation.worker-*.js`, and `/traitverse/assets/experiment.worker-*.js`, and note `apps/web/public/sw.js` was outside write scope (2,048-char raw-URL limit and static `mapDeps` regex caveat documented in [docs/deployment/static-hosting.md](docs/deployment/static-hosting.md)).

### External publication / deployment authorization still needed

External publication is **not authorized**. Before pushing tags, uploading artifacts, or publishing a public URL:

1. **Explicit owner/user authorization** for the target host, public domain, `VITE_BASE_PATH`, and release tag/version.
2. **Gate decision or waiver** for the five open MVP items: IndexedDB v1→v2 upgrade / Save Replay blocker, long share-URL offline reload (`sw.js` 2,048-char cap), ten-agent 60 FPS target (SwiftShader `16.17` FPS; `30.01` ticks/s no margin), team scoring adapter (`teams: []`, `teamRule: null`), and end-to-end elimination (`eliminationWhen: null`).
3. **Subpath & offline verification** on the exact target `VITE_BASE_PATH` build (including HTTPS service-worker scope `/<base>/`, `application/javascript` MIME types, `no-cache` on `sw.js`/`index.html`, and real `404` on missing JS).
4. **License & provenance sign-off**: capture `pnpm licenses list --json` / `--prod`, include Apache-2.0 notices alongside [LICENSE](LICENSE) and [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md), pass `checkBundle('apps/web/dist')`, and record final artifact SHA-256 checksums.

## Resume the MVP gates

**2026-12-26 · Hold.** The [acceptance matrix](docs/acceptance/mvp.md) records observed phase 2–4 results and gaps; the [benchmark](docs/benchmarks/ten-agents.md) records hardware, workload and rates. These results supersede older gate decisions below.

On Linux x64 with Node v26.14.0, pnpm 10.28.0, Chromium 141.0.7390.37 and installed dependencies, `pnpm lint`, `pnpm typecheck` and `pnpm build` passed. The build produced six assets and the bundle scan checked six. `pnpm test` passed 40 files / 269 tests. The 20 dependency-free Node cases and syntax checks also passed. The three Quick Start browser comparisons passed at tick 390, 279 events and digest `d61b1815b472aef60f8d1eade079b44106400e699ceee7f023a90e2c71e92e2b` for 1× stride 1, 10× stride 1 and 10× stride 4. Ten-agent core capacity passed at 321.90 ticks/s slowest isolated. The browser benchmark delivered 30.01 ticks/s (pass) and 16.17 FPS (fail against 60) on SwiftShader.

`pnpm test:e2e` exits 0 with 19 cases: 14 passed and 5 expected failures annotated with `test.fail(true, ...)` in the test source. Every assertion in those five cases still runs; the annotations record explicit unmet application defects and will turn into unexpected-pass failures once the application is fixed. Migration, Quick Start durable replay, and tie/unreachable replay saves hit the IndexedDB upgrade blocker `Local storage upgrade is waiting for another Traitverse tab to close.` caused by the open v1 `idb-keyval` preference connection. The long-share-URL relaunch case fails at `page.reload()` with `net::ERR_FAILED` on a 2,795-character URL, above the service worker's 2,048-character raw-URL limit in `apps/web/public/sw.js`. Both are application-source defects outside this task's write scope. Team scoring and end-to-end elimination also remain gaps (`teams: []`, `teamRule: null`, `eliminationWhen: null`).

The verifier owns the frozen install. Run the following in order from the repository root on the same runtime; build before the full unit suite because `apps/web/src/offline/offline.test.ts` reads the production output.

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm build
pnpm test
node --input-type=module -e "import {checkBundle} from './tests/acceptance/bundle.ts'; console.info('Production assets checked', checkBundle('apps/web/dist'))"
pnpm test:e2e
```

Run the separate comparison, capacity and performance projects serially on an idle host. The quick-start project writes its generated bundle under `tests/e2e/quick-start/build`, which root lint also scans; run lint first or remove that directory before rerunning lint. Preserve the raw benchmark attachment before rerunning.

```sh
pnpm exec playwright test --config tests/e2e/quick-start/playwright.config.ts --workers=1
pnpm exec vitest run tests/acceptance/runs.test.ts -t 'ten-agent core capacity' --maxWorkers=1 --minWorkers=1
pnpm exec playwright test --config tests/e2e/benchmark/playwright.config.ts --workers=1
```

For focused retries after building, use

```sh
pnpm exec vitest run tests/acceptance tests/integration/first-course --maxWorkers=1 --minWorkers=1
pnpm exec playwright test tests/smoke/player.spec.ts tests/smoke/migration.spec.ts tests/smoke/experiments.spec.ts tests/smoke/production.spec.ts --workers=1
```

The observed counts, digests, sealed-course storage peaks, 100-job run/cancellation results, capacity samples and browser report are recorded in the linked documents. Keep the gate open until the storage migration, long share-URL offline reload, ten-agent FPS target, team scoring and end-to-end elimination are resolved and revalidated.

## First-course gate · 2026-12-21

**Hold further integration.** The six-agent Tri-Lane Obstacle Course completed on Linux with Node 26.14.0, pnpm 10.28.0 and the installed workspace dependencies. The Quick Start catalog configuration matched the independently parsed scenario JSON. The core emitted one `completed` event at tick 390 and 279 events in total for seed `20261220`. Each finish tick below matched the corresponding agent’s terminal snapshot.

| Place | Agent | First finish tick |
| ---: | --- | ---: |
| 1 | Vex | 190 |
| 2 | Ada | 235 |
| 3 | Mira | 244 |
| 4 | Sol | 250 |
| 5 | Koda | 309 |
| 6 | Lin | 390 |

### Complete event histories on Node

| Commands and comparison | Terminal tick | SHA-256 |
| --- | ---: | --- |
| Default course, repeat and fresh run after reset | 390 | `d61b1815b472aef60f8d1eade079b44106400e699ceee7f023a90e2c71e92e2b` |
| Add marker at tick 1, remove it at tick 101. Direct continuation matched JSON restore at tick 100 with removal pending | 400 | `36f674f4a66f03f65c0fa7f46b439bff4b0cd82b7407fe31d181a0fc07bdb941` |
| Add and remove marker at tick 1. Direct core matched worker scheduling at 0.5× and 10×, including sparse renderer sampling at 10× | 390 | `b69852fafb57f30aec66ffdf1e955483b9d3635bab9b70ac5ff1837366573c90` |

The timing test drives the production worker runtime with an explicit clock and passes its snapshots to the production interpolator. At 10×, sampling every frame produced 99 interpolated frames. Sampling every fourth frame produced 25. Both yielded the exact terminal positions. A separate test saved immediately after the first finish and compared the completed history with a reset started while a stop command was pending. The one-tick objective fixture recorded Ada and Sol tied for first and the other four as DNF.

### Commands and observed results

Run from the workspace root unless indicated.

| Command | Result |
| --- | --- |
| `node --test --test-isolation=none --test-reporter=spec tests/core/primitives.spec.mjs` | 6 passed. Covers puzzle feasibility, PRNG state and independent named streams, navigation ordering and collision contact. |
| `pnpm test --no-cache --configLoader runner tests/core/course-rules.test.ts tests/integration/first-course/course.test.ts` | Exit 0. All 18 targeted Vitest cases passed. |
| `pnpm test --no-cache --configLoader runner --maxWorkers 2` | Exit 1. Baseline had 113 passing tests and one suite failed to collect. After the changes, 116 tests in 18 files passed, including all 11 targeted unit and 7 course integration cases. The same renderer suite failed to collect. |
| `node node_modules/typescript/bin/tsc -p tsconfig.tools.json --noEmit --incremental false` | Passed the tools project type check. |
| `node_modules/.bin/oxlint --react-plugin -D correctness -D typescript/no-explicit-any --deny-warnings tests/core tests/integration/first-course tests/e2e/quick-start/course.spec.ts tests/e2e/quick-start/playwright.config.ts` | Passed. |
| `node node_modules/vite/bin/vite.js build --configLoader runner --outDir ../../tests/e2e/quick-start/build` from `apps/web` | Vite 7.3.8 built the production app and worker. Vite reported a large main chunk. |
| Playwright command below, with `--list` | Playwright 1.56.1 collected three Chromium cases. |
| Playwright command below | Exit 1 before page navigation. Vite preview received `listen EPERM` and Playwright received `connect EPERM` on 127.0.0.1:4173. A direct launch of the installed Chromium shell also aborted with `Operation not permitted` during sandbox-host initialization. The approval request to run preview and Chromium outside the sandbox returned `approval request failed`. |

### Changed files in this verification pass

| Path | Change |
| --- | --- |
| `tests/core/primitives.spec.mjs` | Verified independent named PRNG streams after JSON restore and reversed draw order. |
| `tests/core/course-rules.test.ts` | Added bidirectional swept collisions against a stationary agent of a different radius, including repeated movement at contact. Existing cases cover individual trait budgets, evidence-dependent feasibility, occlusion and route clearance. |
| `tests/integration/first-course/course.test.ts` | Added restore after the first finisher and reset with a queued stop, reconciled edited-run finishes, and exercised different interpolation cadences alongside worker speed changes. |
| `tests/e2e/quick-start/course.spec.ts` | Requires an initialized renderer backend and compares the complete initial worker snapshot with the fresh core. Terminal polling uses a timer independent of display cadence. |
| `tests/e2e/quick-start/playwright.config.ts` | Uses the web workspace’s Vite executable and runner config loader for build and preview. Build output stays under the Quick Start tests. |
| `DEVELOPMENT_STATE.md`, `HANDOFF.md`, `docs/ARCHITECTURE.md` | Updated gate status, results, reproduction steps and timing comparison boundary. |

### Outstanding gate conditions

1. The renderer owner needs to extract `hexColorToNumber` into a Phaser-independent module and import it directly in `packages/renderer/src/interpolation.test.ts`, preserving the public export. The test currently imports `scene.ts`, which eagerly loads Phaser and reads `window` during Node collection. Renderer files are outside this task’s write scope. Rerun the complete Vitest suite after the owner fix.
2. Run the three browser cases on a host that permits Chromium and loopback sockets. The cases exercise Quick Start at 1× and 10× with normal drawing, then 10× with one animation callback per four display frames. Record the browser version, event count, digest and six displayed standings for each run. Node 26.14.0 is the only runtime with measured event parity in this pass.

```sh
mkdir -p tests/e2e/quick-start/scratch
TMPDIR="$PWD/tests/e2e/quick-start/scratch" node node_modules/@playwright/test/cli.js test --config tests/e2e/quick-start/playwright.config.ts --workers 1 --max-failures 1
```

## Historical handoff

## Checkout on 2026-12-20

Resume in `/data/traitverse/.hybriddev/worktrees/t_38ce9dfd6e` on `hybrid/t_38ce9dfd6e` at `1f6a3b997dc45bc8b6f3be1f16dc03b7ae16e39b`. At retry entry and handoff, `git status` lists three unstaged paths: DEVELOPMENT_STATE.md, HANDOFF.md and docs/ARCHITECTURE.md. The index is clean and the untracked-file list is empty. HEAD tracks those documents, the accepted ADR and the title-only README.

Two sibling worktrees hold implementation files outside their commits. Checking out either branch by name alone will omit those files.

| Worktree under `/data/traitverse/.hybriddev/worktrees/` | Local changes to preserve |
| --- | --- |
| `t_a9d30152ac` · `hybrid/t_a9d30152ac` · `31eb40f` | Modified state and handoff. Untracked workspace manifests, lockfile, tool configs, CI, web profile selector, IndexedDB adapter and smoke tests. Its ignored bootstrap directory contains local dependencies and build tooling. |
| `t_096a6e941b` · `hybrid/t_096a6e941b` · `7e2b46f` | Modified README, state and handoff. Untracked lineup selector, package stubs, alternative workspace manifests, lockfile, configs and CI. |
| Main checkout at `/data/traitverse` · `main` | Untracked .gitignore and the ignored original DEVELOPMENT_PROMPT.md. The verified prompt digest is in [development state](DEVELOPMENT_STATE.md). |

## Resume at workspace integration

Run these read-only commands from the task checkout. The two status listings include the untracked files that a branch diff misses.

```sh
cd /data/traitverse/.hybriddev/worktrees/t_38ce9dfd6e
git status --short --branch --untracked-files=all
git rev-parse HEAD
git diff
git diff --cached
git worktree list
cat DEVELOPMENT_STATE.md HANDOFF.md docs/ARCHITECTURE.md docs/adr/0001-authoritative-core.md
sha256sum /data/traitverse/DEVELOPMENT_PROMPT.md
cat /data/traitverse/DEVELOPMENT_PROMPT.md
git -C ../t_a9d30152ac status --short --branch --untracked-files=all
git -C ../t_096a6e941b status --short --branch --untracked-files=all
cat ../t_a9d30152ac/{package.json,pnpm-workspace.yaml,HANDOFF.md}
cat ../t_096a6e941b/{package.json,apps/web/src/App.tsx}
git diff --no-index ../t_a9d30152ac/apps/web/src/App.tsx ../t_096a6e941b/apps/web/src/App.tsx
node --version
pnpm --version
```

For the next implementation task, use the `t_a9d30152ac` workspace as the integration base because its lockfile, smoke tests and CI cover the profile-to-storage path. Bring its reviewed source, manifests, lockfile and workflow together into the integration checkout. Review the older lineup component alongside it and retain the 2–10 selector with its six-agent default. The two scaffolds use different Vite major versions (7 and 8). Keep the newer worktree’s Vite 7 dependency set together when incorporating the lineup behavior. Leave sibling worktrees and their local notes in place. The integration owner maintains the shared state documents and assigns separate worktrees for concurrent package tasks. [Package ownership](docs/ARCHITECTURE.md)

Once the workspace files are integrated, run the following **from the integrated workspace root** with Linux x86_64, Node 26.14.0 and pnpm 10.28.0. The full frozen install is the first unverified command. Its last attempt in the sibling worktree needed registry access for four uncached dependencies. The local Chromium shell is revision 1259. The pinned Playwright runner requests 1194. The smoke test starts a production preview on port 4173.

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm exec playwright install --with-deps --only-shell chromium
pnpm test:e2e
```

The existing browser smoke in `tests/smoke/entry.spec.ts` selects Focused and checks persistence after reload. Keep that check when adding the obstacle run. Hosted CI needs the workspace files and workflow in the tested revision. Record clean-install, CI and browser results before marking workspace verification complete. The [tool inventory](DEVELOPMENT_STATE.md#installed-tools) records the missing Linux desktop prerequisites for the later Tauri milestone.

## Checks reproduced on this retry

From the task checkout, these read-only checks use the sibling’s source and cached tools. All exited 0. The Node output was `Balanced 6 12 2` and `Focused 6 12 4` (profile, distinct traits, total points, Discipline weight).

```sh
cd ../t_a9d30152ac
node --input-type=module -e "import {profileNames,traitMix} from './apps/web/src/profiles.ts'; for (const p of profileNames) { const rows=traitMix(p); console.log(p, new Set(rows.map(r=>r.trait)).size, rows.reduce((n,r)=>n+r.weight,0), rows.find(r=>r.trait==='Discipline').weight) }"
apps/web/.bootstrap/verify/node_modules/.bin/oxlint --deny-warnings apps/web/src apps/web/vite.config.ts packages tests *.config.ts
apps/web/.bootstrap/verify/node_modules/.bin/tsc -p packages/core --noEmit --incremental false
```

## First playable milestone

1. **Fixture.** Define the validated forked obstacle course, fixed seed, tick limit and six named templates with equal starting capabilities. Make this fixture selectable through browser Quick Start and load the same config in a headless test.
2. **Headless finish.** Run two fresh simulations to completion. Require six goal crossings on the reference seed, identical ordered event digests and matching finish ticks. Cover same-tick ties and timeout/DNF with separate fixtures.
3. **Browser finish.** Start with `pnpm dev`, choose Quick Start, watch six named agents navigate the obstacles, pause, step once, resume and inspect the final rankings. Extend `pnpm test:e2e` to repeat this at two speeds. Compare worker finish events, ticks and rankings with the headless run. Record the scenario, seed, tick limit, commands, results and browser trace in the next handoff.

Workspace installation, the full application test suite, browser gameplay and desktop packaging remain unverified on this branch. All three playable gates are open. Read the on-disk sibling handoffs for bootstrap results. Their committed handoffs at `31eb40f` and `7e2b46f` describe earlier inspections.
