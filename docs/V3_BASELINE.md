# V3 verification and performance baseline · 2026-12-29

**Release remains on hold.** With verifier-installed workspace dependencies present on Linux x64, every available static, unit, integration, build, service, desktop-config, standalone Rust, Quick Start parity, browser E2E, Chromium IndexedDB persistence, core capacity, and Node profiling suite passed. Two production targets and three environment-gated checks remain open: the ten-character SwiftShader software WebGL benchmark failed both 30 delivered ticks/s (`29.9780`) and 60 submitted FPS (`27.4798`), `licenses` could not read a host pnpm store index file inside the sandbox, and native `cargo`/Tauri packaging lacked `webkit2gtk-4.1`, `javascriptcoregtk-4.1`, `cargo-tauri`, and `patchelf`. No hardware-GPU run, live manifest-drift test, or multi-hour browser memory/quota soak has completed.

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

The [installer](../scripts/v3/install-locked.mjs) checks for root [pnpm-lock.yaml](../pnpm-lock.yaml) and runs only `pnpm install --frozen-lockfile` from the workspace root, rejecting extra arguments. Lockfile SHA-256: `26a6b86cf8bea5672a7f6177657710f68e5fed822ab069ebca9e15d6dec04837`. Read-only importer reconciliation confirmed all 9 workspace manifests (`.`, `apps/desktop`, `apps/web`, `packages/{ai-providers,analytics,content,core,renderer,schema}`) match `pnpm-lock.yaml` with `0` mismatches. `scripts/v3/install.mjs` delegates to `install-locked.mjs` for compatibility with earlier handoffs. The tooling test intercepts process spawning to verify exact arguments, working directory, rejection of extra flags, and exit-code propagation (`37`). Because headless session safety forbids invoking `pnpm install` (even `--frozen-lockfile` or inside a disposable copy), neither the live frozen install nor the disposable manifest-drift check was executed or assigned an exit status here; run both on the verifier/host runner and record their exit statuses:

```sh
# 1. Verify frozen installation against the repository lockfile (expect exit 0)
node scripts/v3/install-locked.mjs; echo "install-locked exit=$?"

# 2. Disposable manifest-drift check (expect nonzero exit and unchanged lockfile SHA-256)
tmp="$(mktemp -d)"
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

[verify.mjs](../scripts/v3/verify.mjs) executes one named profile per invocation, rejects missing/blank/inherited/unknown/surplus arguments with exit `2`, stops series at the first failure while propagating the child exit code (plus spawn errors and signals), and never installs packages. `quick-start` now removes its generated `tests/e2e/quick-start/build` directory in a `finally` block on both success and failure so subsequent `oxlint` runs and workspace-scope checks do not see unignored bundled build output. Prior verification had failed workspace checking solely on those generated files under `tests/e2e/quick-start/build/` (whose main bundle matched `apps/web/dist/assets/index-9DPMGpCG.js` byte for byte and passed `tests/acceptance/bundle.ts` with zero detections; a bundled authorization-header text pattern tripped the external workspace scanner). `subpath` always attempts to restore the root `/` build after scanning `/traitverse/`.

| Profile | Scope |
| --- | --- |
| `baseline` | `tooling`, `ci`, `components`, `personality`, `bench-core`, `bench-native`, `browser`, `persistence`. |
| `static` | `lint`, then `typecheck`. |
| `ci` | `static`, scanned root `build`, `unit`, `desktop`, `services`, `native`, `subpath` (scanned `/traitverse/` build + root restore). |
| `browser` | `e2e`, then `quick-start` (cleans `tests/e2e/quick-start/build` on exit). |
| `benchmark` | `capacity`, `bench-core`, `bench-native`, `persistence`, `render`. |
| `full` | `baseline`, `licenses`, `capacity`, `render`. Run `rust` and `cargo` separately on capable hosts. |
| `targeted` | One or more existing root-relative Vitest `*.test.ts` paths under `tests/` or `apps|packages/*/src/`, or `scripts/v3/*.test.mjs` via Node. Rejects CLI flags and missing paths. |

```sh
node scripts/v3/verify.mjs targeted scripts/v3/verify.test.mjs
node scripts/v3/verify.mjs targeted tests/integration/first-course/course.test.ts apps/web/src/storage/storage.test.ts apps/web/src/worker/worker.test.ts
node scripts/v3/verify.mjs bench-core
node scripts/v3/verify.mjs bench-native
node scripts/v3/verify.mjs persistence
node scripts/v3/verify.mjs render
```

## Current execution ledger · 2026-12-29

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
| `render` | `playwright test --config tests/e2e/benchmark/playwright.config.ts --workers=1 --output benchmarks/v3/render-results` | **Exit 1 (SwiftShader software rendering).** Zero worker/page errors, contiguous ticks `0–210`, `29.9780` ticks/s (<30 by `0.0220`), `27.4798` FPS (<60), `50.0 ms` p95 draw gap, `1` lag report. Output directed to `benchmarks/v3/` to leave tracked `tests/e2e/benchmark/artifacts/` untouched. [Raw results](../benchmarks/v3/chromium-2026-12-29.json). |
| `licenses` | `pnpm licenses list` | **Exit 1 (sandbox store gap).** `ERR_PNPM_MISSING_PACKAGE_INDEX_FILE` for `oxlint@1.85.0` in `/home/varad/.local/share/pnpm/store/v10/index/...` (rerun on verifier host with full store access). |

Note on `services` and `native`: earlier worktree attempts saw `listen EPERM 127.0.0.1` and skipped the filesystem scanner fixture; in this sandbox both passed unmodified. Note on `baseline`: the verifier runs `node scripts/v3/verify.mjs baseline` end to end after `install-locked.mjs`; here each constituent profile was run individually so `render` could use `--output benchmarks/v3/render-results` without overwriting `tests/e2e/benchmark/artifacts/`.

## Ten-character results

All ten-character tests use seed **20261220** on the 120 × 72 `obstacle-course` (config SHA-256 `ef8fa9f645b2c4cfac4fa711382e9e1075299db0c1218f693b19b266edb65b99`). The [Node scenario](../benchmarks/v3/scenario.mjs) cycles six course templates into ten distinct IDs starting at `x = 10`, `y = 7 + 6i`. The browser `render` benchmark uses the UI's ten-character Quick Start roster. Keep both workloads separate.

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
| Chromium IndexedDB replay read + reopen | `persistence` | 24 (1 warm-up) | 1.5083 | 2.1000 | Readback equality + reopen passed. |
| Component diagnostic (`bench-native`) | `native` | 3 × 240 | — | — | `11,603–13,285` iter/s, mean CPU `0.1181 ms/tick`, serialize `0.5880 ms` (p95 `0.6893 ms`, `136,933 B`), clone `0.0153 ms`, interp `0.0138 ms`, write `1.0476 ms` (p95 `6.6251 ms`), read `0.0994 ms`, collection `0.1190 ms`. Excludes decisions/Zod/worker/React/Phaser. |

Percentiles use nearest rank (`ceil(0.95 * n) - 1`). Full raw distributions are preserved in [core.json](../benchmarks/v3/core.json), [native.json](../benchmarks/v3/native.json), and [indexeddb-2026-12-29.json](../benchmarks/v3/indexeddb-2026-12-29.json).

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
| P0 · Integration lead and verifier | `node scripts/v3/install-locked.mjs`, `node scripts/v3/verify.mjs baseline`, `node scripts/v3/verify.mjs licenses`, plus disposable manifest-drift check | Verifier `baseline` passes cleanly with zero out-of-scope files (`tests/e2e/quick-start/build` absent after run), disposable manifest mismatch exits nonzero with unchanged lockfile hash, and `licenses` exports cleanly without store-index errors. |
| P1 · Renderer and performance QA | `node scripts/v3/verify.mjs render` on both software and hardware WebGL (recording unmasked GPU string) | Software WebGL gap stays documented separately; hardware reference GPU sustains ≥`30` delivered ticks/s with headroom and ≥`60` submitted FPS with contiguous ticks and zero errors. |
| P1 · Desktop maintainers | `node scripts/v3/verify.mjs desktop`, `rust`, `cargo`, and `.github/workflows/desktop.yml` across Linux x64, Windows x64, macOS ARM64/Intel | Missing local `webkit2gtk-4.1`/`javascriptcoregtk-4.1`/`cargo-tauri`/`patchelf` resolved on CI/native runners; Cargo Rust unit tests pass and unsigned installers + `SHA256SUMS.txt` build and launch offline. |
| P2 · Runtime and storage QA | Repeat `bench-core`/`bench-native` and run a multi-hour browser heap + IndexedDB quota-eviction soak | Post-warm-up heap, RSS, event retention, replay sizes, and quota-recovery paths stay bounded across multi-hour runs. |
| P2 · Tooling lead | Add standalone `tsconfig.json` for `packages/analytics` and `packages/ai-providers` (see [V3 plan](V3_DEVELOPMENT_PLAN.md)) and review Vite chunk-size / `ArenaWorkspace.tsx` import warnings | `tsc -b` checks every library package explicitly; chunk-splitting/dynamic-import warnings reviewed. |
