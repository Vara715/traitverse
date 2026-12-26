# Handoff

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
