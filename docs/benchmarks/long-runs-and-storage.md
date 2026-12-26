# Long runs, bounded storage & native timings · 2026-12-26

This record complements [ten-agents.md](ten-agents.md) with the dependency-free timings reproduced in the Phases 5–7 acceptance worktree and the bounded-storage verification protocol for configurable long runs.

## Native & service suite timings observed locally (2026-12-26)

Hardware/runtime: Linux `x64`, 13th Gen Intel Core i7-13620H, 16 logical CPUs, 15.31 GiB RAM, Node `v26.14.0`, `rustc` `1.97.1`, `node_modules` absent.

| Check | Result | Measured timing / digest |
| --- | --- | --- |
| `node --test apps/desktop/scripts/verify-config.mjs` | 6/6 pass | `55.53 ms` |
| `node --test services/ai-proxy/test/*.test.mjs services/gallery/test/*.test.mjs` | 15/15 pass | `238.29 ms` |
| `rustc --edition 2021 -D warnings --test apps/desktop/src-tauri/src/security.rs` | 7/7 pass | `0.00 s` |
| `node --test --test-isolation=none --test-reporter=spec tests/core/primitives.spec.mjs tests/acceptance/native.mjs` | 20/20 pass | `1,499.73 ms` |
| Native 10-body movement/perception/interpolation (trial 1, 1,800 ticks) | Diagnostic only | `430.76 ms` (`4,178.64` iterations/s), SHA-256 `38e37fb9e2cff5bbea08ce8105dc72742fae6e0317c55ce7ac0e9e6faf1c840e` |
| Native 10-body movement/perception/interpolation (trial 2, 1,800 ticks) | Diagnostic only | `399.15 ms` (`4,509.57` iterations/s), SHA-256 `38e37fb9e2cff5bbea08ce8105dc72742fae6e0317c55ce7ac0e9e6faf1c840e` |
| Social lifecycle bounded replay (2,048 ticks, seed `20261220`) | Pass | `1,287` delivered, `759` rejected, SHA-256 `d5854411a6cfb8fcd6eafe723421a1b7afeed1c25660f55fc838c257c15ee422` |
| Physics-only 10-body contention (100 rotated pairs) | Pass | `995` changed, max delta `9.887` |

## Configurable long-run & bounded-storage contracts

| Bound | Limit / behavior | Verified by |
| --- | --- | --- |
| Live simulation outbox (`EVENT_CAPACITY`) | Evicts older inspection samples first while preserving `goalCrossed` and `ended` | `tests/acceptance/runs.test.ts` (3,600-tick sealed wall), `tests/acceptance/full-product.test.ts` (`long-term-progression`, 960 ticks) |
| Objective event log compaction | `compactObjectiveEventLog` folds repeatable `scoreAwarded` and `objectiveProgress` events into canonical rollups while preserving terminal/elimination/recovery epochs and totals | `tests/acceptance/full-product.test.ts` (400 score events → `<= 256`, total `800` preserved), `packages/core/src/objectives/objectives.test.ts` |
| Periodic replay checkpoints | `Run.checkpoint()` retains `< min(maxCheckpoints, LIMITS.checkpoints)` periodic snapshots plus terminal snapshot and drops oldest snapshots if serialized bytes exceed `LIMITS.replayBytes / 2` | `tests/acceptance/full-product.test.ts` (`checkpointIntervalTicks: 120`, `maxCheckpoints: 4`) |
| Replay byte limit | `LIMITS.replayBytes` (4 MiB) enforced in `committedReplay` and `save()`; `buildReplayRecord` adds 16 KiB envelope headroom (`MAX_REPLAY_RECORD_BYTES`) and returns `too-large` above cap | `tests/acceptance/runs.test.ts` (`29,881` bytes peak on sealed 3,600-tick baseline), `tests/acceptance/full-product.test.ts` |
| Agent perception & belief memory | Grid `<= 1024`, object/agent/hypothesis/change caps enforced | `tests/acceptance/native.mjs`, `tests/acceptance/runs.test.ts` |
| Episodic learning & social buffers | Episodes `<= capacity` (default 64, max 112), action contexts capped, inbox `<= 8`, histories `<= 48`, pending `<= 16`, dialogue outbox `<= 16` / history `<= 32` | `tests/acceptance/native.mjs`, `tests/acceptance/runs.test.ts` |
| Local gallery store (`gallery.local.v1`) | `MAX_LOCAL_ITEMS = 60`, `MAX_LOCAL_STORE_BYTES = 4 MiB`, audit log capped at 500 entries | `apps/web/src/gallery/localAdapter.ts`, `apps/web/src/gallery/localStore.ts` |
| AI settings & payloads | `8 KiB` sanitized settings limit, secret rejection, no secrets/prompts persisted | `apps/web/src/ai/settings.ts`, `tests/acceptance/full-product.test.ts` |

## Pending measurements (require installed dependencies / hardware)

- Full Vitest execution of `tests/acceptance/full-product.test.ts` and `tests/acceptance/runs.test.ts` (including `ten-agent core capacity`).
- Multi-hour / indefinite browser heap-growth soak and IndexedDB quota-eviction stress test on real browser profiles.
- Hardware-GPU ten-agent browser benchmark (baseline SwiftShader run remains `30.0135` ticks/s, `16.1739` FPS; see [ten-agents.md](ten-agents.md)).
- Representative Chromium exported-video capture metadata (`representative-export-report.json` attachment from `tests/smoke/full-product.spec.ts`), plus cross-browser checks on Firefox/Safari.
