# V3 verification and performance baseline · 2026-12-29

**Release remains on hold.** `node scripts/v3/verify.mjs baseline` now exits `0` in **176 s (`2m56s`)** on this host (124 s under the 300 s verifier cap) with all 353 Vitest tests, 30 Chromium tests, 15 service tests, 20 native tests, 18 component tests, 10 personality tests, 10 tooling tests, 6 desktop config tests, 1 IndexedDB reopen test, both scanned builds, and both Node benchmark profiles passing. Earlier failures (300 s serial timeout, the contended `quick-start` `10×` pause race recorded in `benchmarks/v3/browser-results/report.json`, and a 5,192 ms `batch-worker.test.ts` contention timeout) are documented below. Remaining open gates are SwiftShader missing both 30 ticks/s and 60 FPS thresholds, hardware-GPU qualification, native Tauri desktop packaging (`webkit2gtk-4.1`, `javascriptcoregtk-4.1`, `cargo-tauri`, `patchelf`), `pnpm licenses list` store metadata, and a multi-hour browser memory/quota soak.

## Reproduce

Run from the repository root. CI pins Node `22.15.0`, pnpm `10.28.0`, and the Playwright `1.56.1` Noble image for Chromium. `install-locked.mjs` is executed by the verifier (this headless continuation did not run package installation).

```sh
node scripts/v3/install-locked.mjs
node scripts/v3/verify.mjs baseline
node scripts/v3/verify.mjs licenses
node scripts/v3/verify.mjs capacity
node scripts/v3/verify.mjs render
node scripts/v3/verify.mjs rust
node scripts/v3/verify.mjs cargo
```

The [installer](../scripts/v3/install-locked.mjs) checks for root [pnpm-lock.yaml](../pnpm-lock.yaml) and runs only `pnpm install --frozen-lockfile` from the workspace root, rejecting extra arguments. Lockfile SHA-256: `26a6b86cf8bea5672a7f6177657710f68e5fed822ab069ebca9e15d6dec04837`. Read-only importer reconciliation confirmed all 9 workspace manifests (`.`, `apps/desktop`, `apps/web`, `packages/{ai-providers,analytics,content,core,renderer,schema}`) match `pnpm-lock.yaml` with `0` mismatches. `scripts/v3/install.mjs` delegates to `install-locked.mjs` for compatibility with earlier handoffs. The tooling test intercepts process spawning to verify exact arguments, working directory, rejection of extra flags, and exit-code propagation (`37`). The earlier run recorded these installer results on `2026-12-29`. This headless rerun verified the lockfile digest, reconciled the 32 declared dependency specifiers and exercised the intercepted CLI only.
- `node scripts/v3/install-locked.mjs` → **exit `0`** (`Scope: all 9 workspace projects`, `Already up to date`, `Done in 499ms using pnpm v10.28.0`).
- Disposable manifest-drift check (`devDependencies.vitest` changed `3.2.6` → `3.2.5` in a temporary copy) → **exit `1`** (`ERR_PNPM_OUTDATED_LOCKFILE`: `vitest (lockfile: 3.2.6, manifest: 3.2.5)`), `pnpm-lock.yaml` SHA-256 unchanged (`26a6b86cf8bea5672a7f6177657710f68e5fed822ab069ebca9e15d6dec04837`), temporary copy removed.

Reproduction commands:

```sh
# 1. Verify frozen installation against the repository lockfile (expect exit 0)
node scripts/v3/install-locked.mjs; echo "install-locked exit=$?"

# 2. Disposable manifest-drift check (expect nonzero exit and unchanged lockfile SHA-256)
tmp="$(mktemp -d benchmarks/v3/drift-XXXXXX)"
cp package.json pnpm-workspace.yaml pnpm-lock.yaml "$tmp/"
mkdir -p "$tmp/scripts/v3"
cp scripts/v3/install-locked.mjs scripts/v3/run.mjs "$tmp/scripts/v3/"
for manifest in apps/*/package.json packages/*/package.json; do
  mkdir -p "$tmp/$(dirname "$manifest")"
  cp "$manifest" "$tmp/$manifest"
done
node -e "const fs=require('node:fs'),p='$tmp/package.json',m=JSON.parse(fs.readFileSync(p,'utf8'));m.devDependencies.vitest='3.2.5';fs.writeFileSync(p,JSON.stringify(m,null,2)+'\n');"
before="$(sha256sum "$tmp/pnpm-lock.yaml" | awk '{print $1}')"
(cd "$tmp" && node scripts/v3/install-locked.mjs); echo "drift-check exit=$?"
after="$(sha256sum "$tmp/pnpm-lock.yaml" | awk '{print $1}')"
test "$before" = "$after" && echo "lockfile unchanged: $after"
rm -rf "$tmp"
```

[verify.mjs](../scripts/v3/verify.mjs) takes one profile and rejects missing, blank, inherited, unknown or surplus arguments with exit 2. Serial stages stop on failure. Concurrent stages wait for every started command and return a failing status. A missing executable or signal fails verification. No verification profile installs dependencies.

The previous serial profile ran five Vite builds, and the first concurrent revision waited for `subpath` before starting the 184 s `tests/acceptance/runs.test.ts` and ran all 19 `player.spec.ts` cases on one Playwright worker (`fullyParallel: false`, 247.7 s total), triggering a 300 s timeout and starving `quick-start` `10×` under contention. The revised `baseline` fails fast on `lint`, `tooling`, `desktop`, and `services` (2.3 s), then overlaps three balanced branches:
1. `tests/acceptance/runs.test.ts` (`--maxWorkers=1 --minWorkers=1`, does not read `apps/web/dist`) — 173.0 s.
2. `subpath` (`/traitverse/` build + scan, restored `/` build + scan; 16.4 s), then the remaining 51 Vitest files (`--exclude tests/acceptance/runs.test.ts --maxWorkers=2 --minWorkers=1`, 56.7 s) alongside `--project=quick-start --workers=1`, followed by `--project=smoke --workers=5` with `fullyParallel: true` so 5 s Vitest deadlines never compete with multi-worker Chromium/video capture.
3. `persistence` (3.8 s), `typecheck` (9.2 s), `personality` (1.1 s), `native` (1.6 s), `components` (0.1 s), `bench-core` (35.1 s), and `bench-native` (6.1 s).

The [combined Playwright configuration](../scripts/v3/browser.config.ts) sets `fullyParallel: true`, keeps the smoke and Quick Start tests, browser and deadlines, defaults live output to `test-results/v3-browser` (`report.json`), and honors `V3_BROWSER_OUTPUT`/`V3_BROWSER_REPORT` so `quick-start` and `smoke` write live reports to the ignored `test-results/v3-browser/{quick-start,smoke}/report.json` without touching the preserved historical evidence under `benchmarks/v3/browser-results/`. Its [global setup](../scripts/v3/preview.mjs) runs the installed Vite preview API on an OS-assigned loopback port, checks the served HTML against the scanned root build, then passes that origin to both projects through Playwright’s baseURL fixture. Teardown closes the listener. This avoids competing with a prior preview on port 4173. Quick Start no longer creates or deletes `tests/e2e/quick-start/build`, which previously polluted lint discovery. Persistence uses port 4174 and writes live output to `test-results/v3-persistence`, and `render` writes live output to `test-results/v3-render`. Standalone `e2e` and `ci` retain the original CI commands. Run the benchmark profiles individually to collect timings without competing test processes.

| Profile | Scope |
| --- | --- |
| `baseline` | Fail-fast `lint`, `tooling`, `desktop`, `services`, then three concurrent branches: `runs.test.ts`; `subpath` + scanned root → (`vitest --exclude runs.test.ts --maxWorkers=2` ‖ `quick-start --workers=1`) → `smoke --workers=5`; and `persistence`, `typecheck`, `personality`, `native`, `components`, `bench-core`, `bench-native`. |
| `static` | `lint`, then `typecheck`. |
| `unit` | Current root `build` + bundle scan, then `pnpm test` (ensuring `apps/web/src/offline/offline.test.ts` never reads missing or stale `apps/web/dist` assets). |
| `ci` | `static`, scanned root `build`, `pnpm test` (reusing that build), `desktop`, `services`, `native`, `subpath` (scanned `/traitverse/` build + root restore). |
| `browser` | Build and scan once, then run smoke and Quick Start together under `test-results/v3-browser`. `quick-start` alone builds once and selects only the course project under `test-results/v3-browser/quick-start`. |
| `benchmark` | `capacity`, `bench-core`, `bench-native`, `persistence`, `render`. |
| `full` | `baseline`, `licenses`, `capacity`, `render`. Run `rust` and `cargo` separately on capable hosts. |
| `targeted` | One or more existing root-relative Vitest `*.test.ts` paths under `tests/` or `apps|packages/*/src/`, or `scripts/v3/*.test.mjs` via Node. Automatically runs a scanned root `build` first when `apps/web/src/offline/offline.test.ts` is included. Rejects CLI flags and missing paths. |

```sh
node scripts/v3/verify.mjs targeted scripts/v3/verify.test.mjs
node scripts/v3/verify.mjs targeted tests/integration/first-course/course.test.ts apps/web/src/storage/storage.test.ts apps/web/src/worker/worker.test.ts
node scripts/v3/verify.mjs bench-core
node scripts/v3/verify.mjs bench-native
node scripts/v3/verify.mjs persistence
node scripts/v3/verify.mjs render
```

## Earlier concurrent baseline (`176 s`, predates path-guard and capacity-selection fixes) · 2026-12-29

Same Linux x64 i7-13620H host (16 logical CPUs, 15.31 GiB RAM, Node `v26.14.0`, pnpm `10.28.0`, Chromium `141.0.7390.37`). **Note:** the `176 s` ledger below predates the `scripts/v3/browser.config.ts` `test-results/` path restriction and `scripts/v3/verify.mjs` `capacity` non-empty Vitest JSON check (`scripts/v3/verify.test.mjs` now contains **13** tests, not 10; live browser output now writes under `test-results/v3-browser/{quick-start,smoke}/`). Final post-fix verification runs via HybridDev `node scripts/v3/verify.mjs baseline` (pending verifier pass below). `pnpm-lock.yaml` SHA-256 remained `26a6b86cf8bea5672a7f6177657710f68e5fed822ab069ebca9e15d6dec04837`, and `tests/e2e/quick-start/build` was absent after completion.

`node scripts/v3/verify.mjs baseline` → **Exit `0` in `176 s` (`2m56s`)** (run with loopback enabled, no package install performed):

| Step | Duration | Outcome |
| --- | ---: | --- |
| `lint` | `0.4 s` | **Exit 0** · 0 warnings, 0 errors (404 files). |
| `tooling` (`scripts/v3/verify.test.mjs`) | `1.5 s` | **Exit 0** · 10/10 passed (incl. branch isolation, `runs.test.ts` build overlap, remaining Vitest before `smoke`, bad-scan root restore). |
| `desktop` (`apps/desktop/scripts/verify-config.mjs`) | `0.1 s` | **Exit 0** · 6/6 passed. |
| `services` (`ai-proxy` + `gallery`) | `0.3 s` | **Exit 0** · 15/15 passed (loopback `127.0.0.1` succeeded). |
| `runs.test.ts` (`--maxWorkers=1 --minWorkers=1`) | `173.0 s` | **Exit 0** · 13/13 passed (100-job test `152.155 s`; core capacity `309.88`, `348.85`, `356.71` ticks/s). |
| `subpath` (`/traitverse/` + `/` builds + scans) | `16.4 s` | **Exit 0** · `8.1 s` + `0.1 s` subpath, `8.1 s` + `0.1 s` root; 7 assets verified each. |
| `vitest --exclude runs.test.ts --maxWorkers=2 --minWorkers=1` | `56.7 s` | **Exit 0** · 51/51 files, 340/340 tests passed (combined with `runs.test.ts`: **52/52 files, 353/353 tests**). |
| `quick-start` (`--project=quick-start --workers=1`) | `41.2 s` | **Exit 0** · 3/3 passed (`20.3`, `12.3`, `7.5 s`), 0 skipped/flaky; all three matched tick `390`, `279` events, SHA-256 `d61b1815b472aef60f8d1eade079b44106400e699ceee7f023a90e2c71e92e2b`. Preserved report (`2026-12-29T14:38:08Z`): `benchmarks/v3/browser-results/quick-start/report.json`. |
| `smoke` (`--project=smoke --workers=5`, `fullyParallel: true`) | `98.3 s` | **Exit 0** · 27/27 passed, 0 skipped/flaky; 100-seed batch `97.3 s`; `representative-export-video` `13.5 s` (`159,031 B`, `video/webm`, magic `1a45dfa3`, `1280×720`, `readyState: 4`, `1.914 s`, `traitverse-tri-lane-obstacle-course-live-16x9-2026-12-29T14-39-17.webm`). Preserved report (`2026-12-29T14:39:00Z`): `benchmarks/v3/browser-results/smoke/report.json`. |
| `persistence` (`benchmarks/v3/playwright.config.mjs`) | `3.8 s` | **Exit 0** · 1/1 passed (DB v2, reopen verified). |
| `typecheck` (`tsc -b`) | `9.2 s` | **Exit 0** · clean (`scripts/v3/browser.config.ts` also passed strict `tsc --noEmit`). |
| `personality`, `native`, `components` | `1.1 / 1.6 / 0.1 s` | **Exit 0** · 10/10, 20/20, 18/18 passed. |
| `bench-core` / `bench-native` | `35.1 / 6.1 s` | **Exit 0** · `278.80–331.01` ticks/s (core) and `2,871.58–3,447.71` iter/s (native) under concurrent load; all 12 trace digests matched (`c935f66a…` / `aafff708…`). |

**Report reconciliation note:** An earlier draft of the `176 s` summary cited `45.2 s` (`22.3 / 12.7 / 7.6 s`) for `quick-start` and `98.0 s` (`95.8 s` batch, `12.8 s` video, `163,164 B`, `1.893 s`) for `smoke` from a prior run whose JSON reports were overwritten before preservation. The table above matches the preserved `2026-12-29T14:38:08Z` / `14:39:00Z` reports in `benchmarks/v3/browser-results/{quick-start,smoke}/report.json`. Live Playwright runs now write to `test-results/v3-browser/` so preserved reports are no longer overwritten.

**Prior failure diagnoses (retained for traceability):**
- **`benchmarks/v3/browser-results/report.json` (earlier 4-worker combined run, `247.7 s`, 29/30 passed):** `Quick Start matches headless results at 10×, drawing every 1 display frames` failed at `tests/e2e/quick-start/course.spec.ts:81` (`Step +1` disabled, `Run has ended`, tick `390 / 1800`, `Speed 1×` pressed, `Lag · 0ms behind · 22 dropped`) because concurrent Vitest, `experiments.spec.ts`, `full-product` video capture, `player.spec.ts`, and `persistence` starved the main thread past the 13 s run length before `Pause` stopped tick 390. Running `quick-start` sequentially before `smoke` resolved the race without modifying tests or deadlines.
- **Intermediate concurrent trial (`261 s`, exit `1`):** Starting `smoke --workers=5` while the 51-file Vitest run was still active caused `apps/web/src/batch-worker/batch-worker.test.ts:77` to hit `5,192 ms` vs its `5,000 ms` deadline (while all 27 smoke, 3 Quick Start, and 13 `runs.test.ts` cases passed). Waiting for the 51-file Vitest branch to finish before launching `smoke` fixed this and cut wall time from `261 s` to `176 s`.

## Browser failure investigation

The supplied verifier tail showed exit 1 for `pnpm exec playwright test --config scripts/v3/browser.config.ts --workers=4` at 66.1 s, and exit 0 for Vitest at 212.8 s. Synchronous child processes blocked completion callbacks during profiling, so 66.1 s cannot establish a server timeout. No individual browser error survived in the supplied output. A port conflict is possible but unconfirmed. The current sandbox independently denies loopback, even on port zero.

All baseline children now launch asynchronously. Sequential checks still await each exit, and benchmark storage remains available until its owner exits. Live browser runs write `test-results/v3-browser/report.json` (or `test-results/v3-browser/{quick-start,smoke}/report.json` per project) with setup errors, test outcomes and attachments, leaving preserved evidence under `benchmarks/v3/browser-results/` untouched. The aggregate repeats the first available browser error after the other jobs finish. On a loopback-enabled host, run `node scripts/v3/verify.mjs browser` and then `baseline`. Check `errors`, `stats` and individual case results before rerunning, since Playwright replaces its live output directory. Require 27 smoke and three Quick Start passes with no skips or expected failures. A disposable fixture probe verified the setup URL reached both Chromium projects without launching a browser. That probe contributes zero E2E passes.

## Headless rerun · 2026-12-29

Same Linux x64 i7-13620H host model, 16 available CPUs and 15.31 GiB RAM as the earlier ledger below. Node `26.14.0`, pnpm `10.28.0` and Rust `1.97.1`. To contain generated files, the TypeScript, Vite, Vitest and Playwright runs used a disposable copy under `benchmarks/v3` with existing dependencies linked, local workspace links and a private `TMPDIR`. Desktop config ran against the original project. Timings varied considerably under this sandbox. The host load and CPU quota were uncontrolled.

| Command or profile | Observed result |
| --- | --- |
| `node scripts/v3/verify.mjs baseline` | **Exit 1** at services after tooling, lint and desktop passed. The earlier **300 s timeout** was a separate run. Neither establishes a green aggregate. Remaining checks were attempted individually. |
| `tooling`, `lint`, `typecheck` | 10/10 tooling tests, `pnpm lint` and `pnpm typecheck` passed. The tooling tests cover both concurrent consumers, child failures, root restoration, preview cleanup, stale HTML rejection and frozen installer argument handling. |
| `subpath`, then `node --experimental-strip-types scripts/v3/check-bundle.mjs /` | Both builds passed. Vite took 15.33 s for the subpath and 15.02 s for root on the recheck. Seven assets passed each scan, with five prefixed CSS/JS/worker references. Existing chunk-size and mixed-import warnings remain. |
| `pnpm test` | Earlier headless run **exited 1** in 210.28 s. 351/353 passed across 52 files. The deterministic batch runner and decision-kernel crossing tests timed out at 5 s. The seven first-course integration cases and 13 acceptance run cases passed, including 100 seeded jobs. |
| `node scripts/v3/verify.mjs targeted apps/web/src/batch-worker/batch-worker.test.ts packages/core/src/simulation/decision-kernel.test.ts` | 11/11 passed in 6.65 s. The two timed cases took 3.93 and 2.97 s. |
| `pnpm test --maxWorkers=3 --minWorkers=1` | **Exit 0** in 205.50 s (previously 209.04 s). All 353 tests across 52 files passed, including the 44 integration and acceptance tests. The 100-job case took 149.927 s. Core samples inside this suite reached 148.21, 148.99 and 145.28 ticks/s. |
| `targeted scripts/v3/verify.test.mjs apps/web/src/worker/worker.test.ts apps/web/src/storage/storage.test.ts` | 10/10 Node tests and 13/13 Vitest tests passed. |
| `personality`, `native`, `components`, `desktop`, `rust` | 10/10, 20/20, 18/18, 6/6 and 7/7 passed. `pkg-config --modversion webkit2gtk-4.1 javascriptcoregtk-4.1` failed. GTK 3.24.52 is present. No `cargo-tauri` or `patchelf`, so the standalone Rust result covers only the security module. |
| `services` | **Exit 1**. A diagnostic rerun with `node --test --test-isolation=none --test-reporter=spec services/ai-proxy/test/*.test.mjs services/gallery/test/*.test.mjs` reported five handler passes, four failures and six cancellations caused by `listen EPERM 127.0.0.1`. |
| `pnpm exec playwright test --config scripts/v3/browser.config.ts --workers=4 --list` | 30 tests collected across seven files (27 smoke, three Quick Start). Config passed `pnpm exec tsc --noEmit --skipLibCheck --strict --exactOptionalPropertyTypes --target ES2022 --module ESNext --moduleResolution Bundler scripts/v3/browser.config.ts`. |
| `pnpm test:e2e`, combined Playwright command above without `--list`, `persistence`, production renderer against the root build | **Exit 1 before browser tests**. The CI build passed in 14.96 s before preview startup failed. Loopback was denied for the CI preview, the new OS-assigned preview and the dev server (4174). The new JSON report recorded zero tests and a top-level `listen EPERM`. No new browser throughput, FPS, video or IndexedDB claims. |
| `bench-core`, `bench-native` | Both passed. See [core rerun](../benchmarks/v3/core-headless.json) and [component rerun](../benchmarks/v3/native-headless.json). All ten scheduled traces, both direct traces, event counts, configuration hashes and serialized sizes at all 13 soak checkpoints matched their earlier counterparts. |

The latest [ten-character core recheck](../benchmarks/v3/core-recheck.json) measured **140.82, 157.25, 165.62 ticks/s** after 60 warm-up ticks (three 240-tick trials), averaging 8.557 ms of process CPU per tick. Across 240 batches, cloning and counting 396 events averaged 0.219 ms per batch. Replay serialization averaged 11.984 ms (p95 14.046 ms, 24 samples, mean 67,399 bytes). Local file-backed storage writes and reads averaged 1.016 and 0.094 ms. The one-second stall dropped 5–290 ticks of wall-clock debt across the five speeds with **zero authoritative ticks lost**. See the scheduler table for the exact backlog and recovery.

The 3,600-tick core soak took 14.59 s. Retained heap went from 18.510 to 18.467 MiB over its second half, RSS from 226.895 to 227.285 MiB. The [108,000-tick component recheck](../benchmarks/v3/native-recheck.json) took 4.79 s for the soak. Its second-half heap went from 10.105 to 10.114 MiB while RSS rose from 133.898 to 167.273 MiB. Both rechecks matched the previous headless and loopback-enabled traces, event counts and all 13 serialized sizes per workload. This is one simulated hour of component activity. Long-duration browser memory and quota behavior remain unmeasured.

## Earlier loopback-enabled execution ledger · 2026-12-29

The following individual results predate the verifier timeout and the shared preview. Browser, IndexedDB and Node timing tables below refer to these saved runs. Do not combine their timings with the headless rerun.

Host environment: Linux `x64`, 13th Gen Intel Core i7-13620H, 16 available logical CPUs, 15.31 GiB RAM, Node `v26.14.0` (matches `engines`), pnpm `10.28.0` (matches `packageManager`), `rustc`/`cargo` `1.97.1`, GTK `3.24.52`, Chromium `141.0.7390.37` (Playwright `1.56.1`). System load, CPU boost clock, and memory pressure were uncontrolled. Git revision metadata was inaccessible inside the sandbox (`fatal: gitfile does not point to a valid repository`). Note: Node `v26.14.0` emits `DEP0205` (`module.register()` deprecation) during Vite/Playwright runs without failing them.

| Profile | Underlying command | Outcome |
| --- | --- | --- |
| `tooling` | `node --experimental-strip-types --test --test-isolation=none --test-reporter=spec scripts/v3/verify.test.mjs` | **Exit 0 · 8/8 passed** (969 ms). Covers invalid profiles, `targeted` guards and mixed routing, exit-code propagation, `components` dispatch, mocked `install-locked.mjs`, `baseline` plan/fail-fast, and `quick-start` cleanup on exit `0` and `37`. |
| `lint` | `pnpm lint` (`oxlint`) | **Exit 0 · 0 warnings, 0 errors** on 404 files (115–125 ms) after removing `tests/e2e/quick-start/build` (confirmed to remain clean right after `quick-start`). Before cleanup, those unignored build files produced 8,844 errors on 409 files. |
| `typecheck` | `pnpm typecheck` (`tsc -b`) | **Exit 0 · clean.** (`packages/analytics` and `packages/ai-providers` still lack standalone `tsconfig.json` references; tracked in [V3 plan](V3_DEVELOPMENT_PLAN.md).) |
| `build` | `VITE_BASE_PATH=/ pnpm build` + `check-bundle.mjs /` | **Exit 0 · 7 production assets checked** in 6.73 s (`index.html`, `sw.js`, `index-*.css`, `index-*.js`, `simulation.worker-*.js`, `experiment.worker-*.js`, `policy.worker-*.js`). Vite emitted chunk-size (>500 kB) and static+dynamic `ArenaWorkspace.tsx` warnings. |
| `subpath` | `VITE_BASE_PATH=/traitverse/ pnpm build` + `check-bundle.mjs /traitverse/` + root restore | **Exit 0 · 7 production assets checked** in 6.90 s, `/traitverse/assets/*` verified for CSS, main JS, and all three workers; root `/` build restored cleanly in 6.90 s. |
| `unit` | `pnpm test` (`vitest run`) | **Exit 0 · 52/52 files, 353/353 tests passed** in 81.64 s (`core` capacity inside full suite: `352.99`, `354.79`, `355.02` ticks/s; sealed 3,600-tick wall peak replay `29,881` B, `3,601` published / `256` retained). |
| `integration` | `pnpm exec vitest run tests/acceptance tests/integration --maxWorkers=1 --minWorkers=1` | **Exit 0 · 5/5 files, 44/44 tests passed** in 96.77 s (`core` capacity: `344.44`, `344.95`, `339.99` ticks/s). |
| `personality` | `pnpm exec vitest run --config scripts/v3/personality.config.mjs` | **Exit 0 · 1/1 file, 10/10 tests passed** in 554 ms. |
| `native` | `node --experimental-strip-types --test --test-isolation=none --test-reporter=spec tests/core/primitives.spec.mjs tests/acceptance/native.mjs` | **Exit 0 · 20/20 passed** in 1.50 s, including the production directory scanner test. Native observation SHA-256 `38e37fb9e2cff5bbea08ce8105dc72742fae6e0317c55ce7ac0e9e6faf1c840e` (`4,176.37` and `4,544.15` iter/s); social lifecycle SHA-256 `d5854411a6cfb8fcd6eafe723421a1b7afeed1c25660f55fc838c257c15ee422` (`1,287` delivered, `759` rejected). |
| `components` | Node story, allocation, concept builder, adaptation and capture knowledge specs | **Exit 0 · 18/18 passed** in 67.9 ms. |
| `services` | `node --test services/ai-proxy/test/handler.test.mjs services/ai-proxy/test/server.test.mjs services/gallery/test/gallery-service.test.mjs` | **Exit 0 · 15/15 passed** in 244 ms (loopback `127.0.0.1` listen succeeded here). |
| `desktop` | `node --test apps/desktop/scripts/verify-config.mjs` | **Exit 0 · 6/6 passed** in 58.4 ms. |
| `rust` | `rustc --edition 2021 -D warnings --test apps/desktop/src-tauri/src/security.rs` | **Exit 0 · 7/7 passed** in 0.00 s (temporary binary under `benchmarks/v3/` cleaned up). |
| `cargo` | `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib` | **Not run (runner prerequisite gap).** `pkg-config` lacks `webkit2gtk-4.1` and `javascriptcoregtk-4.1`; `cargo-tauri` and `patchelf` are absent from `PATH`. |
| `e2e` | `pnpm test:e2e` | **Exit 0 · 27/27 passed** in 1.8 m (zero `test.fail` annotations). All five previously failing cases passed: v1→v2 IndexedDB migration, Quick Start Save Replay, tie Save Replay, unreachable Save Replay, and offline reload of a generated long share URL. The offline `Cinematic 16:9` exported-video capture test passed (8.5 s) and the 100-seed batch experiment test passed (1.3 m). |
| `quick-start` | `playwright test --config tests/e2e/quick-start/playwright.config.ts --workers=1` (via `verify.mjs`) | **Exit 0 · 3/3 passed** in 38.0 s. Tick `390`, `279` events, SHA-256 `d61b1815b472aef60f8d1eade079b44106400e699ceee7f023a90e2c71e92e2b` matched at `1×` stride `1`, `10×` stride `1`, and `10×` stride `4`. `tests/e2e/quick-start/build` was verified removed afterward. |
| `persistence` | `playwright test --config benchmarks/v3/playwright.config.mjs` | **Exit 0 · 1/1 passed** in 3.3 s (DB v2, 68,947 B replay, 1 warm-up + 24 read/write pairs + reopen). [Raw results](../benchmarks/v3/indexeddb-2026-12-29.json). |
| `capacity` | `pnpm exec vitest run tests/acceptance/runs.test.ts -t 'ten-agent core capacity' --maxWorkers=1 --minWorkers=1` | **Exit 0 · 1 passed, 12 skipped** in 4.36 s: `333.27`, `351.17`, `360.81` ticks/s (all ≥30 ticks/s). |
| `bench-core` | `node scripts/v3/verify.mjs bench-core` | **Exit 0.** Validated `Run` + Zod + `TickScheduler` + `committedReplay` + 3,600-tick soak. [Raw results](../benchmarks/v3/core.json). |
| `bench-native` | `node scripts/v3/verify.mjs bench-native` | **Exit 0.** Dependency-free component diagnostic + 108,000-tick soak. [Raw results](../benchmarks/v3/native.json). |
| `render` | `playwright test --config tests/e2e/benchmark/playwright.config.ts --workers=1 --output benchmarks/v3/render-results` (live `verify.mjs render` now uses `--output test-results/v3-render`) | **Exit 1 (SwiftShader software rendering).** Zero worker/page errors, contiguous ticks `0–210`, `29.9780` ticks/s (<30 by `0.0220`), `27.4798` FPS (<60), `50.0 ms` p95 draw gap, `1` lag report. Output directed away from tracked `tests/e2e/benchmark/artifacts/`. [Raw results](../benchmarks/v3/chromium-2026-12-29.json). |
| `licenses` | `pnpm licenses list` | **Exit 1 (sandbox store gap).** `ERR_PNPM_MISSING_PACKAGE_INDEX_FILE` for `oxlint@1.85.0` in `/home/varad/.local/share/pnpm/store/v10/index/...` (rerun on verifier host with full store access). |

## Ten-character results

The ten-character performance probes use seed **20261220** on the 120 × 72 `obstacle-course` (Node configuration SHA-256 `ef8fa9f645b2c4cfac4fa711382e9e1075299db0c1218f693b19b266edb65b99`). The [Node scenario](../benchmarks/v3/scenario.mjs) cycles six course templates into ten distinct IDs starting at `x = 10`, `y = 7 + 6i`. The browser `render` benchmark uses the UI's ten-character Quick Start roster. Keep both workloads separate.

### Production core capacity & Chromium software WebGL

| Workload | Samples | Observed |
| --- | --- | --- |
| Authoritative `Run` (`capacity`, isolated Vitest) | 60 warm-up ticks, 3 × 240 ticks | `333.27`, `351.17`, `360.81` ticks/s (prior 2026-12-26: `321.90`, `329.76`, `353.76`). |
| Validated `Run` (`bench-core`, Node directly) | 60 warm-up ticks, 3 × 240 ticks | `378.56`, `397.62`, `413.14` ticks/s; mean CPU `3.4272 ms/tick` (`3.895`, `3.330`, `3.056`); mean step `1.9700 ms` (p95 `8.19–8.81 ms`), drain `0.0616 ms` (p95 `0.368–0.375 ms`), snapshot `0.4928 ms` (p95 `0.538–0.544 ms`). |
| Worker → Chromium `141.0.7390.37` at `1×` (2026-12-29) | Contiguous ticks `0–210`, timed `30–210` over `6.0044 s` | **29.9780 ticks/s** (**fail** vs ≥30 by `0.0220`), `1` lag report (prior [2026-12-26](../benchmarks/v3/chromium-2026-12-26.json): `30.0135` ticks/s, `8` lag reports). |
| Interpolated WebGL via ANGLE Vulkan SwiftShader, `1440 × 900`, DPR `1` (2026-12-29) | `165` arena draws in the same `6.0044 s` | **27.4798 FPS**, p95 draw gap `50.0 ms` (**fail** vs ≥60; improved from prior `16.1739` FPS / `81.8 ms` p95). |

Software rasterization (SwiftShader) constrains frame pacing and leaves no tick-rate margin. These measurements do **not** isolate an application GPU defect or satisfy the hardware-GPU release gate; repeat `render` on reference hardware with unmasked WebGL renderer strings recorded.

### Identical-seed scheduler lag across speeds (`bench-core` and `bench-native`)

The actual [TickScheduler](../apps/web/src/worker/scheduler.ts) received one nominal interval per flush except for a synthetic `1,000 ms` gap at flush `31` (`231` flushes per speed, default `10`-tick catch-up cap). Every trace verified contiguous tick numbers `1–240` and hashed every ordered `[frame, eventBatch]` pair against direct stepping.

| Speed | Peak backlog, ticks | Discarded wall-clock ticks | Virtual time to tick 240 | Recovery `before → after` (`behindMs`, queued) |
| ---: | ---: | ---: | ---: | --- |
| `0.5×` | 15 | 5 | 16,333 ms | `30 → 40` (`333.3 ms`, `0`) |
| `1×` | 30 | 20 | 8,667 ms | `30 → 40` (`666.7 ms`, `0`) |
| `2×` | 60 | 50 | 4,833 ms | `30 → 40` (`833.3 ms`, `0`) |
| `5×` | 150 | 140 | 2,533 ms | `30 → 40` (`933.3 ms`, `0`) |
| `10×` | 300 | 290 | 1,767 ms | `30 → 40` (`966.7 ms`, `0`) |

**Lag discarded wall-clock catch-up debt, not authoritative simulation ticks.**
- **`bench-core` (validated `Run`, Zod, autonomous decisions, replay):** all 5 speeds and direct stepping produced ticks `1–240`, `396` events (`393` `decision`, `3` `goalCrossed`), and SHA-256 `c935f66ae3ca1eb81df490dbbacc846d2a7c567759b6772e2e0cb9085855e0ca`.
- **`bench-native` (dependency-free physics/social diagnostic):** all 5 speeds and direct stepping produced ticks `1–240`, `781` events, and SHA-256 `aafff7089445561a298395675015d4e351aeeb90e3fa46f2dceb7702cb2619ae`.

### Event, interpolation, serialization & persistence probes

| Probe | Mode | Samples | Mean ms | p95 ms | Notes |
| --- | --- | ---: | ---: | ---: | --- |
| Structured clone + count event batches | `core` | 240 (`396` events) | 0.0927 | 0.4915 | Excludes worker `postMessage` IPC. |
| `SnapshotInterpolator` push + 2 samples | `core` | 240 | 0.0264 | 0.0301 | Synthetic render timestamps. |
| `committedReplay` JSON encode | `core` | 24 (every 10th tick) | 5.0672 | 6.5045 | Mean `67,399 B`. |
| Node file-backed `localStorage` write | `core` | 24 | 0.8289 | 0.3755 | First-write outlier skewed mean > p95. |
| Node file-backed `localStorage` read | `core` | 24 | 0.0423 | 0.0524 | Equality verified outside timer. |
| App `collection` save + load | `core` | 24 | 0.0640 | 0.0807 | Full `localStorage` roundtrip. |
| Chromium IndexedDB replay write | `persistence` | 24 (1 warm-up) | 2.1000 | 2.8000 | `68,947 B`, DB v2, isolated origin. |
| Chromium IndexedDB replay read | `persistence` | 24 (1 warm-up) | 1.5083 | 2.1000 | Readback equality and a separate untimed reopen passed. |
| Component diagnostic (`bench-native`) | `native` | 3 × 240 | — | — | `11,603–13,285` iter/s, mean CPU `0.1181 ms/tick`, serialize `0.5880 ms` (p95 `0.6893 ms`, `136,933 B`), clone `0.0153 ms`, interp `0.0138 ms`, write `1.0476 ms` (p95 `6.6251 ms`), read `0.0994 ms`, collection `0.1190 ms`. Excludes decisions/Zod/worker/React/Phaser. |

Percentiles use nearest rank (`ceil(0.95 * n) - 1`). Per-probe summaries and soak samples are preserved in [core.json](../benchmarks/v3/core.json), [native.json](../benchmarks/v3/native.json), and [indexeddb-2026-12-29.json](../benchmarks/v3/indexeddb-2026-12-29.json).

### Memory trends (forced GC after serialization)

**Validated `Run`, 3,600 sealed-wall ticks (`bench-core`, `6,001` events, `5.827 s` wall, 13 samples every `300` ticks):**

| Tick | Heap used, MiB | RSS, MiB | Serialized replay bytes |
| ---: | ---: | ---: | ---: |
| 0 | 17.093 | 274.840 | 16,005 |
| 300 | 17.833 | 276.590 | 47,224 |
| 600 | 18.353 | 276.590 | 47,647 |
| 1,800 | 18.532 | 277.988 | 47,147 |
| 3,000 | 18.634 | 277.887 | 47,160 |
| 3,600 | 18.436 | 223.980 | 47,139 |

Heap plateaued around `18.4–18.6 MiB` after tick `600`; RSS dropped ~`54 MiB` by tick `3,600` as V8/allocator pages were released; serialized replay bytes plateaued near `47 KiB` (far below the `4 MiB` cap).

**Component diagnostic, 108,000 ticks / 1 simulated hour at 30 Hz (`bench-native`, `262,086` events, `1.742 s` wall, 13 samples every `9,000` ticks):**

| Tick | Heap used, MiB | RSS, MiB | Serialized bytes |
| ---: | ---: | ---: | ---: |
| 0 | 9.976 | 113.992 | 6,880 |
| 9,000 | 10.295 | 119.117 | 218,981 |
| 54,000 | 10.129 | 135.988 | 214,059 |
| 108,000 | 10.137 | 168.738 | 218,717 |

Retained heap grew only `9,272 B` across the second half while RSS rose `32.750 MiB` (allocator/runtime pages). No soak digest is computed or recorded for the 108,000-tick run in `benchmarks/v3/native.json` (`aafff708…` applies solely to the 240-tick `reference` and `scheduled` runs above). Neither short Node soak replaces a multi-hour browser heap and IndexedDB quota-eviction soak.

## Prioritized open gates and owners

| Priority and owner | Reproduce | Close when |
| --- | --- | --- |
| P0 · Integration lead and verifier | `node scripts/v3/install-locked.mjs`, `node scripts/v3/verify.mjs baseline`, `node scripts/v3/verify.mjs licenses`, plus disposable manifest-drift check | Verifier confirms `install-locked.mjs` exit `0`, disposable manifest mismatch exits nonzero with unchanged lockfile hash, `baseline` completes cleanly within 300 s (local: exit `0` in `176 s`, 353 Vitest, 30 Chromium, 15 services, 1 persistence, `quick-start/build` absent), and `licenses` exports cleanly without store-index errors. |
| P0 · Test infrastructure and simulation maintainers | `pnpm test`, the two-file targeted command above, then `node scripts/v3/verify.mjs baseline` | Keep all 353 tests passing repeatedly under the original five-second deadlines (watch `batch-worker.test.ts:77` and `decision-kernel.test.ts` under host load spikes, and `quick-start` `10×` immediate pause under CPU contention). |
| P0 · CI runner maintainers | Run `services`, `browser` and `persistence` with loopback and Playwright Chromium available. Archive the browser JSON before the next run | All 15 services, 30 browser and one persistence cases pass without skips. Preserve offline video and parity checks. |
| P1 · Renderer and performance QA | `node scripts/v3/verify.mjs render` on both software and hardware WebGL (recording unmasked GPU string) | Software WebGL gap stays documented separately; hardware reference GPU sustains ≥`30` delivered ticks/s with headroom and ≥`60` submitted FPS with contiguous ticks and zero errors. |
| P1 · Desktop maintainers | `node scripts/v3/verify.mjs desktop`, `rust`, `cargo`, and `.github/workflows/desktop.yml` across Linux x64, Windows x64, macOS ARM64/Intel | Missing local `webkit2gtk-4.1`/`javascriptcoregtk-4.1`/`cargo-tauri`/`patchelf` resolved on CI/native runners; Cargo Rust unit tests pass and unsigned installers + `SHA256SUMS.txt` build and launch offline. |
| P2 · Runtime and storage QA | Repeat `bench-core`/`bench-native` and run a multi-hour browser heap + IndexedDB quota-eviction soak | Post-warm-up heap, RSS, event retention, replay sizes, and quota-recovery paths stay bounded across multi-hour runs. |
| P2 · Tooling lead | Add standalone `tsconfig.json` for `packages/analytics` and `packages/ai-providers` (see [V3 plan](V3_DEVELOPMENT_PLAN.md)) and review Vite chunk-size / `ArenaWorkspace.tsx` import warnings | `tsc -b` checks every library package explicitly; chunk-splitting/dynamic-import warnings reviewed. |
