# Ten-agent benchmark · 2026-12-26

**Hold.** The production targets are 30 delivered simulation ticks/s and 60 rendered frames/s. The isolated core and the worker-to-browser tick target passed, but arena drawing reached only 16.17 FPS under SwiftShader software WebGL. The [handoff](../../HANDOFF.md#resume-the-mvp-gates) gives the separate reproduction commands.

| Measurement | Threshold | Observed |
| --- | ---: | --- |
| Full core in Vitest, slowest of three samples | ≥30 ticks/s | 321.90 ticks/s isolated (pass); 340.44 in the full suite |
| Production worker to browser | ≥30 ticks/s | 30.01 ticks/s (pass, no margin) |
| Production arena draws | ≥60 FPS | 16.17 FPS (fail) |
| Native movement, perception and interpolation | Diagnostic only | 3,960.16 and 4,343.16 iterations/s |

Observed on Linux x64, Node v26.14.0, pnpm 10.28.0, 13th Gen Intel(R) Core(TM) i7-13620H, 16 available logical CPUs and 15.31 GiB reported RAM. Chromium was 141.0.7390.37 at 1440 × 900 with device scale factor 1. The browser exposed `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)` and renderer backend `Interpolated (read-only) · WEBGL`. System load and CPU frequency were uncontrolled.

## Native component timing

Reproduce from the root with

```sh
node --test --test-isolation=none --test-reporter=spec tests/core/primitives.spec.mjs tests/acceptance/native.mjs
```

The [harness](../../tests/acceptance/native.mjs) uses the 120 × 72 obstacle course with ten radius-1.8 bodies at x = 10 and y = 7 + 6i. Seed 20261220 drives per-agent random targets refreshed every 60 iterations. Perception, belief updates and hashing run every sixth iteration starting at 1. Each iteration moves all ten, checks wall, boundary and pair separation, pushes a snapshot and samples interpolation twice at synthetic times. It checks grid, object, hypothesis, change and trail bounds. After 120 warm-up iterations, two fresh trials produced the following observations.

| Trial | Iterations | Wall time (ms) | Iterations/s |
| --- | ---: | ---: | ---: |
| 1 | 1,800 | 454.528 | 3,960.16 |
| 2 | 1,800 | 414.445 | 4,343.16 |

Both SHA-256 observation digests were `38e37fb9e2cff5bbea08ce8105dc72742fae6e0317c55ce7ac0e9e6faf1c840e`. Node resolves extensionless source imports through a local hook and supplies only the numeric tick constant from the schema. This omits schema validation, autonomous decision making, the full simulation, worker transport, React and Phaser. Synthetic timestamps cannot measure FPS. These rates do not count toward either production threshold.

## Core capacity

The isolated command is

```sh
pnpm exec vitest run tests/acceptance/runs.test.ts -t 'ten-agent core capacity' --maxWorkers=1 --minWorkers=1
```

The case reuses the six course profiles with unique IDs for ten templates on the obstacle course starts. It steps `Run` for 60 warm-up ticks, then times three fresh 240-tick runs. Each tick includes event draining and snapshot copying.

| Run | Sample 1 | Sample 2 | Sample 3 | Slowest |
| --- | ---: | ---: | ---: | ---: |
| Isolated one-worker process | 321.90 | 329.76 | 353.76 | 321.90 ticks/s |
| Full `pnpm test` process | 350.00 | 350.53 | 340.44 | 340.44 ticks/s |

All samples passed the ≥30 ticks/s threshold. This measurement excludes worker scheduling, React and rendering.

## Production browser benchmark

The separate Playwright project rebuilds and measures the ten-agent obstacle course at seed 20261220 and 1× speed:

```sh
pnpm exec playwright test --config tests/e2e/benchmark/playwright.config.ts --workers=1
```

The latest report is preserved at `tests/e2e/benchmark/artifacts/ten-agents-ten-agents-sust-00fc8--and-60-arena-draws-s-at-1×/ten-agents.json` with the Playwright JSON attachment beside it.

| Field | Observed |
| --- | --- |
| Agents, scenario, seed, speed | 10, `obstacle-course`, 20261220, 1× |
| Viewport, device scale factor | 1440 × 900, 1 |
| GPU, renderer backend | SwiftShader, `Interpolated (read-only) · WEBGL` |
| Start, end | tick 30 at 2,212.2 ms; tick 210 at 8,209.5 ms |
| Elapsed window | 5.997 s for 180 ticks |
| Delivered frames | 97 |
| Delivered ticks/s (≥30) | 30.0135 (pass) |
| Arena draws/s (≥60 FPS) | 16.1739 (fail) |
| p95 draw gap | 81.8 ms |
| Lag reports | 8 |

The test failed the 60 FPS assertion. The ticks rate passed by only 0.0135 ticks/s; an earlier run in the same software-rendered environment measured 29.96 ticks/s and 16.81 FPS, so there is no practical margin on that threshold. The low frame rate is consistent with SwiftShader software rasterization rather than a hardware GPU, but it does not meet the production target here.

## Protocol and limits

The browser benchmark uses a fresh production build, launches Quick Start with ten agents, waits paused, then resumes at 1×. The probe requires successive worker ticks 0–210. It discards startup through tick 30 and uses the half-open interval from receipt of tick 30 to receipt of tick 210. It divides 180 ticks and the number of distinct arena draw frames by that same elapsed time. A missing tick or early end invalidates the measurement.

The draw probe counts at most one arena Canvas2D drawImage or WebGL drawArrays/drawElements per animation timestamp. It excludes blank callbacks and unrelated canvases. This measures submitted draws. Display presentation, input latency and sustained performance over long runs remain unmeasured. The sampling window is about six seconds at target speed, so scheduling jitter and software rendering can affect the result.
