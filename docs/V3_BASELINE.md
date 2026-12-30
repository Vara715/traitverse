# V2.1 correctness and performance baseline for V3 · 2026-12-30

**Release and Phase B remain on hold.** See the [current integration results](#integrated-stabilization-checkpoint--2026-12-30). The earlier 353-test runs and Chromium captures below predate integration. They cannot certify this candidate.

## Reproducing the checks

Use the repository root, Node 22.15.0 and pnpm 10.28.0 as in CI. Browser CI uses the Playwright 1.56.1 Noble image with shared IPC. The [installer](../scripts/v3/install-locked.mjs) checks for the root [pnpm lockfile](../pnpm-lock.yaml) and delegates to `pnpm install --frozen-lockfile` from the workspace root. It rejects extra flags. The [profile runner](../scripts/v3/verify.mjs) never installs dependencies.

```sh
node scripts/v3/install-locked.mjs
node scripts/v3/verify.mjs baseline
pnpm test
node scripts/v3/verify.mjs targeted tests/v3/persistence/recovery.test.ts tests/v3/scheduler/scheduler.test.ts tests/v3/scheduler/traffic.test.ts tests/v3/scoring/scoring.test.ts tests/v3/web-stability/web-stability.test.ts
node scripts/v3/verify.mjs targeted scripts/v3/verify.test.mjs scripts/v3/evidence.test.mjs
node scripts/v3/verify.mjs targeted apps/web/src/worker/worker.test.ts apps/web/src/storage/storage.test.ts
node scripts/v3/verify.mjs targeted apps/web/src/batch-worker/batch-worker.test.ts packages/core/src/simulation/decision-kernel.test.ts
node scripts/v3/verify.mjs capacity
node scripts/v3/verify.mjs bench-core
node scripts/v3/verify.mjs bench-native
node scripts/v3/verify.mjs soak-core
node scripts/v3/verify.mjs soak-native
node scripts/v3/verify.mjs persistence
node scripts/v3/verify.mjs render
node scripts/v3/verify.mjs licenses
node scripts/v3/verify.mjs rust
# On a desktop runner with native prerequisites
node scripts/v3/verify.mjs cargo
```

**Installation evidence.** The verifier owns installation. No installation ran during the restricted check. The lockfile SHA-256 was `26a6b86cf8bea5672a7f6177657710f68e5fed822ab069ebca9e15d6dec04837`. An earlier host recorded a clean frozen install across nine projects, then `ERR_PNPM_OUTDATED_LOCKFILE` with an unchanged lockfile in a disposable copy. To repeat on a provisioned runner, copy the root manifest, lockfile, workspace YAML, eight workspace manifests and installer with `run.mjs` into a disposable tree at the same relative paths. Change only root `devDependencies.vitest` from 3.2.6 to 3.2.5 in that copy. Run the installer there and require nonzero exit and identical lockfile hashes before and after. The current tooling test intercepts spawning to verify arguments, cwd and propagation of status 37.

### Named profiles

Invoke `node scripts/v3/verify.mjs PROFILE`. Missing, blank, inherited, unknown or surplus arguments exit 2. Serial stages stop on failure. Concurrent stages wait for all started commands and propagate failure. Missing executables and signals also fail.

| Profile | What runs |
| --- | --- |
| `static`, `lint`, `typecheck` | Static runs both root scripts. Typecheck also checks the [Playwright config](../scripts/v3/browser.config.ts) with strict no-emit TypeScript. |
| `build`, `subpath` | Production Vite build and CI asset scanner. Subpath checks `/traitverse/` references and restores the root build even on scan failure. |
| `unit`, `integration`, `personality` | Scanned root build then `pnpm test` for unit, single-worker Vitest for acceptance and integration, separate Vitest config for the personality MJS suite. |
| `native`, `components`, `services`, `desktop` | Node tests for core primitives and acceptance, component specs, both services, or Tauri configuration. |
| `ci`, `e2e` | CI runs static, root build and scan, full Vitest, desktop, services, native, subpath and restore. E2E runs `pnpm test:e2e` including its own build. |
| `browser`, `quick-start` | Shared production preview with smoke, course, recovery and web-stability projects, or just the course. The preview checks served HTML on an OS-assigned loopback port. |
| `tooling`, `evidence` | [Runner tests](../scripts/v3/verify.test.mjs) and [offline checks of archived results](../scripts/v3/evidence.test.mjs). Evidence checks arithmetic, trace parity, counts and video integrity. They do not rerun Chromium or qualify performance. |
| `targeted` | One or more existing root-relative `*.test.ts` files in `tests/` or `apps|packages/*/src/`, and/or `scripts/v3/*.test.mjs`. Node runs the tooling files first. The offline test triggers a fresh scanned root build. |
| `benchmark` | In order, `capacity`, `bench-core`, `bench-native`, `persistence`, `render`. Run each separately to collect uncontended samples. `soak-core` extends the validated run to one simulated hour and is opt-in. `soak-native` runs 500,000 component ticks with GC and retention samples every 50,000 ticks. |
| `baseline`, `full` | Baseline runs the checks detailed below. Full adds `licenses`, `capacity` and `render`. Use `rust` and `cargo` separately on desktop hosts. |

Baseline runs lint, tooling, desktop config and services first. After they pass, three branches overlap.

1. Single-worker Vitest runs `tests/acceptance/runs.test.ts`, including 100 seeded jobs.
2. Build and scan the subpath, restore and scan root, then run the rest of Vitest with at most two workers alongside Quick Start with one. Once both finish, run smoke with five workers, then recovery and web stability with one worker each. This keeps the offline test on current assets and limits competition with video capture.
3. Run persistence, typecheck, personality, native, components and both short Node profiles in order.

Live Playwright output goes to `test-results/v3-browser/{quick-start,smoke,recovery,web-stability}/report.json` for split runs and `test-results/v3-browser/report.json` for combined runs. Output and report overrides must stay below `test-results/`. Preserve the report before repeating the same profile. Persistence and rendering use separate output directories. The [preview](../scripts/v3/preview.mjs) avoids generating a second build under the linted tests directory.

## Historical restricted run · 2026-12-29

Linux x64, Intel Core i7-13620H, 16 available logical CPUs, 15.31 GiB RAM, Node 26.14.0 (supported by the root engines), pnpm 10.28.0, Playwright 1.56.1 and Rust 1.97.1. CPU frequency, load and quota were uncontrolled. Builds, TypeScript, Vitest and Playwright used a disposable source copy under `benchmarks/v3` with the installed external dependencies linked, local workspace links and a private temporary directory. The long soak overlapped other work. Performance samples are observations under that load.

| Command or profile | Outcome |
| --- | --- |
| `baseline` | Exit 1 at services. Remaining checks were run separately. |
| `pnpm lint`, `typecheck` | Both passed. The separate strict config check initially found TS7016 for `paths.mjs`. Added its declaration and included this check in the profile. |
| `subpath`, then `node --experimental-strip-types scripts/v3/check-bundle.mjs /` | Both passed. Vite took 6.72 s and 6.88 s respectively. Seven assets passed each scan. Five subpath URLs covered CSS, JS and three workers. Mixed static/dynamic import and large chunk warnings remain. |
| `pnpm test` | **Exit 1**, 351/353 in 115.50 s. The batch worker at line 77 and decision kernel at line 21 timed out at 5 s. The two-file targeted command above passed 11/11 in 4.84 s. A second unmodified `pnpm test` after the soak exited **0**, 353/353 in 86.53 s. The 100-job case took 59.338 s. |
| `pnpm test --maxWorkers=3 --minWorkers=1` | **Exit 0**, 353/353 across 52 files in 93.95 s. The 100-job test took 68.805 s. No test deadlines changed. |
| `integration` | 44/44 across five files passed in 120.10 s. |
| `personality`, `native`, `components`, targeted worker and storage | 10/10, 20/20, 18/18 and 13/13 passed. |
| `tooling`, `evidence` | 15/15 runner checks and 4/4 archive checks passed via the targeted command above. |
| `services` | Exit 1. Diagnostic `node --test --test-isolation=none --test-reporter=spec services/ai-proxy/test/*.test.mjs services/gallery/test/*.test.mjs` showed five passes, four failures and six cancellations. The host denied loopback. |
| `pnpm test:e2e`, `pnpm exec playwright test --config scripts/v3/browser.config.ts --workers=1`, `persistence`, renderer against restored root | Exit 1 before any browser test. The E2E build passed in 8.72 s. Direct preview and dev server commands reproduced `listen EPERM` on 127.0.0.1 ports 4173, 4174 and an OS-assigned port. The combined command with `--list` collected 30 tests in seven files. |
| `desktop`, `rust` | All six config and seven standalone security tests passed. GTK 3.24.52 present. `pkg-config --modversion webkit2gtk-4.1 javascriptcoregtk-4.1` failed. No cargo-tauri or patchelf. Cargo/Tauri packaging unavailable. |
| `licenses` | Exit 1. `pnpm licenses list` reported a missing store index for @playwright/test 1.56.1. An earlier run lacked the oxlint index. |
| `capacity`, `bench-core`, `bench-native` | All passed. Isolated Vitest filter executed one case, excluded 12 and measured 247.82, 269.86, 275.11 ticks/s. Both short profiles reproduced their archived direct and five scheduled traces, event totals and all 13 serialized sizes. |

## Loopback-enabled evidence from earlier runs

The earlier runner reported 176 s for the aggregate before the latest tooling changes. Other individual runs recorded 353/353 Vitest, 44/44 integration, 15/15 services and 27/27 CI smoke passes. The archived Playwright JSON establishes the following separate runs on Chromium 141.0.7390.37 with the same CPU model, memory, Node and pnpm versions.

| Report | Recorded outcome |
| --- | --- |
| [Combined, four workers](../benchmarks/v3/browser-results/report.json) | 29/30 passed in 247.7 s. In the 10× stride-one course test, Step +1 was disabled at line 81. The run had ended at tick 390 before the speed change. Contention is a plausible cause. |
| [Quick Start, one worker](../benchmarks/v3/browser-results/quick-start/report.json) | 3/3 in 41.2 s. The six-character course finished at tick 390 with 279 events and digest `d61b1815b472aef60f8d1eade079b44106400e699ceee7f023a90e2c71e92e2b` at 1× stride 1 and 10× strides 1 and 4. |
| [Smoke, five workers](../benchmarks/v3/browser-results/smoke/report.json) | 27/27 in 98.3 s, including the 100-seed batch and offline 1280×720 WebM export (159,031 bytes, 1.914 s, readyState 4). The two archived reports containing video now reference byte-identical sibling WebMs by path and SHA-256. |
| [IndexedDB](../benchmarks/v3/indexeddb-2026-12-29.json) | 1/1 in 3.3 s. The application adapter stored a 68,947-byte replay through tick 240 in DB v2. Each read matched, including a separate reopen. |

The original serial aggregate exceeded 300 s. In another concurrent trial, the batch-worker test took 5,192 ms against its 5,000 ms deadline. Splitting projects and scheduling smoke after the short Vitest files allowed a subsequent pass. These runs leave load sensitivity open.

## Historical ten-character measurements · 2026-12-29

The [scenario](../benchmarks/v3/scenario.mjs) is the 120 × 72 obstacle course, seed **20261220**, at 30 Hz. As in the capacity test, six templates cycle into ten unique runners at x = 10, y = 7 + 6i. The [profiler](../benchmarks/v3/profile.mjs) uses the [validated Run](../benchmarks/v3/core.mjs) with autonomous decisions, event drain and snapshots. The [component diagnostic](../benchmarks/v3/native.mjs) exercises physics and social traffic independently. The browser renderer uses the UI's ten-character roster. These workloads have different costs.

### Throughput and scheduling

In the [extended run](../benchmarks/v3/core-hour.json), 60 warm-up ticks preceded three fresh 240-tick trials. Wall throughput was **351.58, 387.84 and 401.05 authoritative ticks/s**. Process user plus system CPU was **4.083, 3.442 and 3.214 ms/tick**, including runtime work on other threads. Mean wall costs per tick were 2.061 ms stepping, 0.063 ms draining and 0.513 ms copying snapshots. Under concurrent load the separate short run measured 226.42–247.19 ticks/s. Compare like workloads on an idle machine before attributing timing changes to code.

For each speed the real [scheduler](../apps/web/src/worker/scheduler.ts) received 231 virtual clock flushes, normally one interval each. Flush 31 substituted a one-second stall. All five trials advanced from tick 30 to 40 at that flush, hit the ten-tick catch-up cap and left zero queued ticks.

| Speed | Peak due | Discarded wall-clock intervals | Reported delay, ms | Virtual ms to tick 240 |
| ---: | ---: | ---: | ---: | ---: |
| 0.5× | 15 | 5 | 333.3 | 16,333 |
| 1× | 30 | 20 | 666.7 | 8,667 |
| 2× | 60 | 50 | 833.3 | 4,833 |
| 5× | 150 | 140 | 933.3 | 2,533 |
| 10× | 300 | 290 | 966.7 | 1,767 |

**Zero authoritative ticks were lost in these trials.** The scheduler discarded excess time debt. Every trace asserted contiguous tick numbers 1–240. SHA-256 over every ordered snapshot and event batch matched direct stepping at the same tick. The core emitted 396 events (393 decisions and three goal crossings), digest `c935f66ae3ca1eb81df490dbbacc846d2a7c567759b6772e2e0cb9085855e0ca`. The component workload emitted 781 events, digest `aafff7089445561a298395675015d4e351aeeb90e3fa46f2dceb7702cb2619ae`. These digests apply to the 240-tick comparisons only.

### Rendering, events, serialization and persistence

The [production browser probe](../tests/e2e/benchmark/ten-agents.spec.ts) observed contiguous worker ticks 0–210, one lag report and zero worker/page errors. [Archived Chromium results](../benchmarks/v3/chromium-2026-12-29.json) used interpolated WebGL on ANGLE Vulkan SwiftShader, 1440 × 900, DPR 1, 1× speed. From ticks 30 to 210, 180 intervals and 165 submitted arena draws in 6.0044 s gave **29.9780 ticks/s and 27.4798 FPS** with a 50 ms p95 draw gap. Both failed the original ≥30 and ≥60 gates. The [earlier sample](../benchmarks/v3/chromium-2026-12-26.json) measured 30.0135 ticks/s and 16.1739 FPS. Software rendering leaves hardware GPU performance unresolved.

| Operation | Samples | Mean ms | p95 ms |
| --- | ---: | ---: | ---: |
| Structured clone and count one event batch | 240 | 0.128 | 0.705 |
| Interpolator push and two samples | 240 | 0.035 | 0.055 |
| Committed replay and JSON encoding | 24 | 7.455 | 10.095 |
| File-backed Node localStorage write | 24 | 0.823 | 0.519 |
| File-backed Node localStorage read | 24 | 0.060 | 0.069 |
| Application collection save and reload | 24 | 0.094 | 0.173 |
| Chromium IndexedDB replay write | 24 | 2.100 | 2.800 |
| Chromium IndexedDB replay read | 24 | 1.508 | 2.100 |

Node samples come from the extended run. Cloning excludes worker IPC. Interpolation uses synthetic timestamps and excludes GPU drawing. Every tenth tick produced a replay averaging 67,399 bytes. Reads were checked for equality outside the timers. The [browser persistence test](../benchmarks/v3/persistence.spec.mjs) measured a separate 68,947-byte replay after one warm-up pair. Percentiles use nearest rank, so a single outlier can raise the mean above p95.

### One simulated hour of memory use

`node scripts/v3/verify.mjs soak-core` completed in 230.0 s. The sealed-wall portion took 221.48 s for 108,000 authoritative ticks and 180,001 drained events. Each of 13 checkpoints serialized the replay, forced GC and sampled process memory. The full [measurement file](../benchmarks/v3/core-hour.json) includes machine details and every checkpoint.

| Tick | Heap used, MiB | RSS, MiB | Replay bytes |
| ---: | ---: | ---: | ---: |
| 0 | 16.965 | 273.746 | 16,007 |
| 9,000 | 14.691 | 236.402 | 47,373 |
| 54,000 | 14.769 | 279.105 | 47,518 |
| 90,000 | 14.868 | 283.074 | 47,510 |
| 108,000 | 14.588 | 281.102 | 46,992 |

Second-half retained heap fell 0.181 MiB while RSS rose 1.997 MiB. After the first checkpoint, replay sizes stayed between 46,877 and 47,518 bytes. A separate [component soak](../benchmarks/v3/native-recheck.json) showed second-half heap of 10.105 → 10.114 MiB and RSS of 133.898 → 167.273 MiB. These accelerated Node runs do not establish multi-hour browser memory or quota behavior. The [short core](../benchmarks/v3/core.json) and [component](../benchmarks/v3/native.json) measurements are retained for repeatability.

## Integrated stabilization checkpoint · 2026-12-30

Linux x64, Node 26.14.0, pnpm 10.28.0, preinstalled dependencies. The application source stayed at `64b042a556e951f19950a959ef4f9a6270ce9d58` throughout the verification changes. Git identified the four workstream commits as `f93dfa8` (persistence), `e94c67f` (scoring), `0cc1264` (web) and `244acd1` (scheduler). The [issue ledger](V3_DEVELOPMENT_PLAN.md#7-integrated-stabilization-checkpoint--2026-12-30) tracks follow-up work.

| Revision | Checks and observations |
| --- | --- |
| `64b042a` | `pnpm exec vitest run --maxWorkers=3` passed 449/449 in 58 files (131.52 s), including the 100-job batch and sealed course. The first course retained its tick-390 digest `d61b1815…`. At 10×, sampling delivered 81 vs 241 frames and 6,453,045 vs 15,285,598 bytes, preserving all 396 events and the final snapshot. |
| `cb2fc07c55fbfd740f8e4ccc77c822cde4c17a05` | Tooling 16/16, bench-native and [first extended native profile](../benchmarks/v3/v21/native-500k-first.json) passed. |
| `ad0473c13a81649a71441cc8e9bdbcc1f0495d73` | Lint, project and browser TypeScript, subpath build, root restore, root build and both seven-asset scans passed. Vite still warns about large chunks and mixed imports. Passed personality 10, native 20, components 27, desktop config 6, Rust 7, tooling 16 and historical evidence 4. Unrestricted `pnpm test` passed 447/449 and hit the 5 s limit in decision-kernel (6,877 ms) and batch-worker (5,283 ms). Their targeted run passed 11/11. |
| `538dec731cbecb1727c1277fb26a2f490d1a46b2` | With three workers and unchanged deadlines, `pnpm test` passed 449/449 twice (107.45 s and 99.74 s). The targeted pair passed 11/11. Static checks and both production builds and scans passed. `baseline` still exited 1 at services. |

**Determinism and capacity at `ad0473c`.** At 0.5×, 1×, 2×, 5× and 10× the 1 s stall discarded 5, 20, 50, 140 and 290 wall-clock intervals respectively. Each scheduled trace matched 240 consecutive direct steps. The [core](../benchmarks/v3/v21/core.json) matched the historical 396 events and SHA-256 `c935f66ae3ca1eb81df490dbbacc846d2a7c567759b6772e2e0cb9085855e0ca`. The [native diagnostic](../benchmarks/v3/v21/native.json) matched 781 events and `aafff7089445561a298395675015d4e351aeeb90e3fa46f2dceb7702cb2619ae`. The capacity filter passed one matching case (304.60, 284.46 and 260.99 ticks/s). Short core trials ran at 255.94, 281.49 and 276.89 ticks/s. Builds overlapped these samples. They do not establish sustained 300 ticks/s or hardware display performance.

**Memory at `ad0473c`.** Each profile used the same seed, ten agents and forced GC. Samples below span the second half. A changing process RSS alone cannot identify a retained object leak.

| Profile | Drained events | Heap MiB | RSS MiB | Serialized bytes after tick zero |
| --- | ---: | ---: | ---: | ---: |
| [Sealed core, 108,000 ticks](../benchmarks/v3/v21/core-hour.json) | 180,001 | 14.838 → 14.637 | 274.359 → 275.074 | 46,877–47,518 |
| [Native, 500,000 ticks](../benchmarks/v3/v21/native-500k.json) | 1,199,985 | 10.037 → 10.091 | 174.441 → 174.691 | 215,102–220,787 |

The two 500,000-tick runs drained 1,199,985 events each and agreed on all serialized sizes and retained counts. At all ten nonzero samples there were 48 messages, 48 indexed entries, 48 rejections, 32 dialogue records and ten relationship edges. The largest observed counts were nine pending trackers, one message in transit and two messages in a single inbox. This supports bounded retention for this workload. Run `node scripts/v3/verify.mjs evidence` for offline comparisons. The earlier unarchived native probe is excluded.

Reproduce with `node scripts/v3/verify.mjs soak-native > test-results/native-500k.json` after creating the output directory. The [native workload](../benchmarks/v3/native.mjs) moves ten agents using seed 20261220, sends one request per tick around a ring and drains events every tick. Each sample includes serialized state size, queue and history counts, then heap and RSS after forced GC. This workload excludes autonomous decisions, browser rendering and IndexedDB.

**Unavailable or failed checks.** The aggregate exited 1 in services. The isolated service diagnostic found five handler passes, four gallery failures and six proxy cancellations from `listen EPERM` on 127.0.0.1. Playwright listed 39 cases in nine files (27 smoke, three Quick Start, three recovery, six web stability). The production preview failed to bind in both the combined run and all four individual project runs. The separate IndexedDB and render servers exited before testing. No new browser, GPU or video success is claimed. `licenses` failed on the missing pnpm store index for @playwright/test 1.56.1. Frozen installation belongs to the external verifier. WebKitGTK 4.1, JavaScriptCoreGTK 4.1 and cargo-tauri are missing, so Cargo, installers and live WebViews remain unverified.

## Open failures and acceptance criteria

| Priority and owner | Reproduce | Close when |
| --- | --- | --- |
| P0 · Integration and CI | Frozen install, disposable drift check, `baseline`, `licenses` | Clean install passes, drift fails without lockfile mutation, complete store inventory succeeds and the aggregate completes within the 300 s verifier window. |
| P0 · Test and simulation maintainers | `pnpm test`, targeted batch-worker and decision-kernel files, then `baseline` | Repeated full runs pass all 449 cases at original deadlines. Investigate resource contention and the Quick Start pause timing if they recur. |
| P0 · Browser and service CI | `services`, `browser`, `persistence` with loopback enabled | All 15 service, 39 Chromium and one IndexedDB cases pass without skips or expected failures. Retain parity and offline video evidence. |
| P1 · Renderer QA | `render` on software and hardware WebGL | Record unmasked renderer, contiguous ticks and zero errors. Require ≥30 delivered ticks/s and ≥60 submitted FPS on reference hardware. Keep software results separate. |
| P1 · Desktop maintainers | `desktop`, `rust`, `cargo` and the desktop CI matrix | Provision native prerequisites. Pass Cargo library tests and build, checksum and launch unsigned Linux x64, Windows x64 and macOS ARM64/Intel packages offline. |
| P2 · Runtime and storage QA | `soak-core`, `soak-native` and a multi-hour browser run | Check retained heap, RSS, replay and event bounds over repeated runs, including quota exhaustion and recovery. |
| P2 · Tooling | `typecheck`, `build` | Review bundle size and mixed ArenaWorkspace imports. Track standalone analytics and AI-provider TypeScript coverage in the [development plan](V3_DEVELOPMENT_PLAN.md). |
