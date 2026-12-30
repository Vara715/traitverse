# Worker scheduling and snapshot delivery

## What the baseline shows

The ten-agent Chromium runs advanced **180 simulation ticks** from tick 30 to 210. The arena drew only 97 and 165 times in those intervals. Both used SwiftShader at 1×. The [browser probe](../../../tests/e2e/benchmark/ten-agents.spec.ts) checks contiguous worker ticks through 210 before writing the report and counts actual arena drawing calls separately.

| Archived run | Elapsed | Ticks/s | Arena draws/s | p95 draw gap | Lag messages |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Dec 26](../../../benchmarks/v3/chromium-2026-12-26.json) | 5.9973 s | 30.014 | 16.174 | 81.8 ms | 8 |
| [Dec 29](../../../benchmarks/v3/chromium-2026-12-29.json) | 6.0044 s | 29.978 | 27.480 | 50.0 ms | 1 |

These measurements isolate missed presentation opportunities. They cannot attribute the entire draw gap to one rendering operation or establish an FPS gain from the worker changes.

The [core](../../../benchmarks/v3/core.json) and [native component](../../../benchmarks/v3/native.json) traces injected a one-second delay at flush 31. With a ten-tick catch-up limit, the worker advanced from 30 to 40 at every speed.

| Speed | Due intervals | Executed | Discarded wall intervals |
| ---: | ---: | ---: | ---: |
| 0.5× | 15 | 10 | 5 |
| 1× | 30 | 10 | 20 |
| 2× | 60 | 10 | 50 |
| 5× | 150 | 10 | 140 |
| 10× | 300 | 10 | 290 |

The [trace harness](../../../benchmarks/v3/profile.mjs) checks each tick and hashes each snapshot and ordered event batch. At tick 240 all five speeds matched their respective direct runs, with 396 core events and 781 native events. The legacy field `droppedTicks` counts discarded wall-clock intervals. The simulation advances only by calling `Run.step()` once per fixed 1/30-second transition.

## Measured changes

The [traffic test](../../../tests/v3/scheduler/traffic.test.ts) uses the ten-agent obstacle course, seed 20261220, 10×, the same stall, and a pause at tick 240. It compares full and sampled delivery in the same worker runtime. Both include the initial frame.

| Metric | Full delivery | Sampled delivery |
| --- | ---: | ---: |
| Authoritative ticks | 240 | 240 |
| Frame messages | 241 | 81 |
| Frame payload in UTF-8 JSON bytes | 15,285,598 | 6,453,045 |
| Ordered events | 396 | 396 |
| Discarded wall intervals | 290 | 290 |

Sampling avoided 160 snapshot constructions, reduced frame messages by **66.4%** and reduced encoded bytes by **57.8%**. The test compares the digest of every sampled snapshot against full delivery at that tick. It also checks full event equality, delivery at every event tick and equality of the final snapshot. JSON size is a reproducible proxy for payload volume. Browser structured-clone size and rendering time were not measured. The archived core trials spent about 0.49 ms per tick constructing snapshots.

The [regression suite](../../../tests/v3/scheduler/scheduler.test.ts) covers the original failures and additional probes of synchronous listeners, interrupted turns and slow consumers.

| Probe | Before | Corrected |
| --- | --- | --- |
| 300 identical add requests before one tick | Applied event missing, 255 errors | One applied event and 299 correlated errors |
| Three concurrent single steps | Returned ticks 3, 3, 3 | Returned ticks 1, 2, 3 |
| Two close stalls, cap 2, then one second on cadence | Client counted 28 of 32 discarded intervals and remained 4 ticks behind | Client counted 32 and recovered to zero backlog |
| Synchronous pause and resume on the first catch-up frame | Old turn reached tick 10 | Old turn stopped at tick 1 |
| Reset before a start continuation | Earlier start could resume the replacement | Superseded start rejects and replacement stays paused |
| Frame subscriber dispatches two edits and steps again | Command results arrived in sequence order 3, 4, 1, 2 | Results arrived in order 1, 2, 3, 4 |
| Subscriber pauses and requests 12 steps during catch-up with a cap of 2 | First turn reached tick 13 | First turn stopped at tick 1. Teardown cancelled all 12 pending steps |
| 150 ms at 1× before switching to 2× | Client showed zero backlog while the scheduler owed 4.5 ticks | Client showed four whole ticks due, then caught up to tick 5 after 10 ms |
| Pause and resume on the first frame after a one-second stall | Scheduler counted 20 discarded intervals, client counted zero | Both counted 20 and the resumed clock predicted tick 2 after 34 ms |
| End on tick 5 with a lag report pending | Client showed six ticks of backlog and 133 ms behind after termination | Client kept the cumulative count of 32 with zero current backlog |
| Hold the initial telemetry acknowledgement through tick 60 | Nine calls to `Run.telemetry()` for one message | One call before acknowledgement and one for the latest state at tick 60 |
| Worker failure followed by a late frame | Client moved from error to paused and the telemetry port stayed open | Client stayed in error, released the port and rejected further requests |

## Scheduling and ordering

- Speed changes how quickly fixed ticks become due. The scheduler accounts for elapsed work when setting the next timer and preserves fractional progress across speed changes. A turn admits at most ten ticks by default. It yields between ticks after 32 ms of work, so a single slow tick can exceed this budget. Deferred ticks remain due. Pausing clears pacing debt and resuming starts a fresh clock.
- `getMetrics().scheduler` exposes current debt, whole backlog, peak demand, executed ticks, discarded intervals, yield counts and work duration. Deferred counts include repeated deferrals. `getLastLagReport()` describes one turn. Notifications coalesce discarded intervals across the 250 ms cooldown and reconcile on recovery or a control boundary. This keeps the client's wall-clock estimate aligned.
- Commands target the next tick in increasing sequence order. The core outbox can hold 256 events, fewer than the replay journal's 8,192 commands. Admission reserves space for decisions, possible simultaneous crossings and termination before accepting commands. In the two-agent burst, 251 commands fit and 49 were rejected immediately. The remaining 250 errors were duplicate-object rejections. The active command map is detached before callbacks can enqueue work for the next tick.
- Each explicit step carries its request ID through its frame and error paths. Reset and restore install a fresh run object, invalidate old scheduling work and clear pending commands. V1 serialization records committed commands. A restore continues from that replay's command sequence.
- Direct listeners can submit requests while a tick is being delivered. The runtime finishes the current frame, rejections and acknowledgement first. It admits up to 256 nested requests, processes them in order and gives each queued single step a separate turn. At most one timer serves this queue. Disposal cancels that timer and releases the queued requests.

## Delivery and retention limits

- The browser samples quiet running ticks every `ceil(30 × speed / 60)` ticks at most. At 0.5×, 1× and 2× it sends every tick. At 5× and 10× the maximum gaps are three and five ticks. Events, command rejections, terminal ticks and explicit steps always cause delivery. Pause and speed changes publish any outstanding state before acknowledgement. Only the last delivered tick number is needed to produce a fresh snapshot. Direct clients default to full delivery and can enable `thinFrames`.
- The browser transport acknowledges every four scheduled frames. With eight outstanding, the scheduler stops arming timers until an acknowledgement arrives. Controls remain available. The count spans run changes because the transport is FIFO. A simulated slow consumer filled the window seven times, with zero active timers at each limit and contiguous delivery from tick 0 to 60. Request-correlated frames use the separate 256-request bound.
- Running telemetry is coalesced at turn end with a 120 ms interval. A missing consumer skips serialization. The browser port permits one outstanding telemetry message and remembers a refresh flag. On acknowledgement it can rebuild current telemetry. The client keeps at most one early update while run and telemetry messages cross on separate ports. Disposal removes listeners, closes the port and terminates the worker once.
- A 2,000-tick sealed course with 200 rejected commands drained command maps on every turn. The test limited the feed to eight events, four rejections and three errors. A separate results index retains at most one course's agent/objective capacity, so a one-event feed still exposes first crossings and termination. Both run-ID histories are bounded at 1,024. Disposal releases snapshots, histories and pending requests.

## Verification

The repository verifier supports `targeted` for test files. It has no `scheduler` subcommand. The cache-free local run used the installed dependencies and passed 66 tests across five files on Node v26.14.0 (including regression coverage for reentrant `setSpeed` overflow callbacks, client lag cooldown expiry on clock rollback, monotonic `transitionRequestId` ordering for buffered early telemetry, deferring `flushScheduler()` while a nested step timer is pending, early telemetry-port attachment and synchronous frame/telemetry acknowledgements in `simulation.worker.ts`, port closure when `TELEMETRY_CONSUMED` posting throws in `telemetry.ts`, ignoring mismatched `targetRunId` errors on surviving `speed` requests during reset, and aborting transition-frame event delivery on synchronous disposal). `simulation.worker.ts` also binds telemetry acknowledgement handlers whenever `ENABLE_FRAME_WINDOW` arrives after port attachment, accounts for in-flight telemetry and frame-window credits before posting so synchronous acks cannot stall delivery, and resets in-flight and refresh telemetry flags if posting to a closed telemetry port throws.

```sh
node node_modules/vitest/vitest.mjs run --no-cache --configLoader native --maxWorkers=1 --minWorkers=1 apps/web/src/worker/worker.test.ts apps/web/src/simulation-client/client.test.ts tests/v3/scheduler tests/integration/first-course/course.test.ts
node scripts/v3/verify.mjs ci
node scripts/v3/verify.mjs bench-core
```

`bench-core` exited 0 and matched the direct-step SHA-256 digest (`c935f66ae3ca1eb81df490dbbacc846d2a7c567759b6772e2e0cb9085855e0ca`) across all five speeds (`0.5×`–`10×`). The course integration tests produced the same event digest at 0.5× and 10× with display sampling every first or fourth frame. Browser transport tests use a simulated worker scope and clock. The Chromium results above are archived baselines.
