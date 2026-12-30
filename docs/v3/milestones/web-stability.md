# Web stability, accessibility & procedural creation milestone

Date: 2026-12-30

This milestone hardens the browser workshop, editor, and arena without changing authoritative simulation behavior. The acceptance focus is lower per-frame React/renderer work, deterministic and honest procedural course creation, keyboard/touch/reduced-motion access, and bounded resources across repeated runs.

## What changed

### Rendering and view-model cost

- `deriveViewModel.ts` now builds one cached event index per immutable `events` array (WeakMap): last `ended` event, first `goalCrossed` per agent, earliest crossing per agent/objective, and decision indexes. `deriveRunSummary`, `deriveSelectedAgent`, and `deriveEventFeed` use that index instead of rescanning all events separately. Config indexes, objective descriptions, and per-character trait/dimension/capability views are cached per `Configuration`.
- `deriveEventFeedFromLists`, `computePlaybackAvailability`, `deriveRunSummaryFromParts`, and `deriveSelectedAgentFromParts` keep the previous derived output contract while allowing the workspace to pass only the state slices that affect each value.
- `ArenaWorkspace` avoids deriving the selected-agent inspector view unless the Inspector tab is active (and only when `runId`, `tick`, `snapshot`, `events`, `config`, or `selectedAgentId` changes, not on unrelated client updates), skips action-overlay derivation in the standard layout, derives the event feed only while the Events tab is open, keeps a stable disabled capture source while capture is closed, reuses `getNull` for `useSyncExternalStore`, deduplicates placement previews/dialogue bubbles, and guards async replay/import/share/save/action continuations with mounted/request-id checks.
- `ArenaCanvas` is memoized. Renderer creation and destruction stay in one lifecycle effect; redundant mount-forwarded setters are skipped via an `initialOptions`/`lastAppliedRef` snapshot that never reads refs during render; placement previews and dialogue bubbles use value equality; computed camera bounds/focus targets are reused; and the `16:9`/`9:16` auto-framing loop pauses after manual pan/zoom, wakes on new snapshots/layout/explicit actions, and stops scheduling when settled. Reduced-motion mode applies camera changes without interpolation.
- `RankingPanel`, `ArenaStrip`, `CameraToolbar`, `SocialFeedPanel` (memoized reversed dialogue log), editor validation/drag previews (`clampObjectPosition`/`clampStartPosition` without cloning drafts on pointermove), setup preview calculations, and character trait dimensions avoid repeated work; editor validation is cached until the draft (not grid display settings) changes.
- `ArenaCanvas`, `ConfirmRestartDialog`, replay player, capture subscription, editor listeners, `EditorView` share-link async continuations, and auto-framing animation frames have explicit teardown/mount guards. Capture is detached while its panel is closed, and pending replay loads cannot publish after unmount or after a newer selection.

### Procedural generation and preview

- `CreateView` exposes template, seed, participant count, width, and height controls backed by `@traitverse/content/generation`.
- Whole-number validation reports inline field errors, focuses the first invalid control, and shows one `role="alert"` container. Seeds are bounded to `0..4294967295`; participants to `2..10`; dimensions to `1..LIMITS.worldExtent`. `Next seed` advances with unsigned 32-bit wrap.
- Same template/seed/count/size reproduce the same fingerprint. Successful previews show configuration, attempts, fingerprint, and any validated fallback plus its reason. Preview is `MapPreview`-rendered and can be played immediately, opened in the editor, prepared for the gallery, or discarded with focus restored to the seed field.
- Generator previews use `runtime.procedural` provenance (`template`, `fingerprint`, `usedFallback`) and pass through `parseConfiguration`. The existing AI-assisted creation path remains available and clears stale procedural preview state.

### Keyboard, focus, mobile, and reduced motion

- Setup scenario choices use a single-tab-stop radio group with Arrow keys plus Home/End. The editor canvas is tabbable; objects and starts are focusable buttons that select on focus or Enter/Space, with Delete/arrow keys scoped to canvas-focused selections so header, aside, rules, validation, and button keys are not hijacked. Validation failures move focus to the validation panel.
- Arena dock tabs support Arrow/Home/End and tab panels are labelled/focusable; the restart confirmation traps focus, captures Escape before the live-tools pick-mode cancel handler, and restores focus when closed.
- Fixed/min-width guards on palette, inspector, scenario rules, custom trait controls, and long arena labels prevent `390×844` horizontal overflow; `16:9` and `9:16` stages are constrained to the viewport.
- Reduced-motion styling covers the app preference (`data-motion="reduced"`) and OS media query for `.game-shell`, `.game-arena`, `.tv-orb`, pseudo-elements, hover transforms, and transitions. `AppShell` sets the shell attribute, `ArenaWorkspace` sets the arena attribute, and `RosterEditor` keeps the workshop attribute.

## Measurements and verification evidence

### Before / after

| Measurement | Before | After | Evidence |
| --- | --- | --- | --- |
| Event scans for summary plus selected-agent derivation | Up to two full scans in `deriveRunSummary` plus repeated scans of `events` in selected-agent decisions/goals/crossings | One indexed scan per new `events` array and O(1)/per-agent lookups; zero event-array scans when events/selection are unchanged | Static code audit of `deriveViewModel.ts`; parity test included in `tests/v3/web-stability/web-stability.test.ts` |
| Config/object lookups during derivation | Repeated linear `.find()` over config objects and rebuilt config indexes | WeakMap-cached maps and per-character static views | Static audit |
| Standard-layout arena per-tick React work | Action overlay and selected-agent view derived without layout/tab gating; capture source always active; `SocialFeedPanel` reversed dialogue history on every render; `replayState` created inline fallback closures | Standard layout returns `null` overlay; selected agent derived only for Inspector from narrow state slices; `SocialFeedPanel` memoized; `getNull` reused; capture disabled while closed | Static audit of `ArenaWorkspace.tsx` and `SocialFeedPanel.tsx` |
| Repeated arena and editor lifecycle | No unmount guard for async replay/import/save/share/action results; dialog listener bubbled; pointermove cloned draft | Mounted/request-id guards including `runAction` and `EditorView` share flow; disposed replay players; single canvas destroy; direct `clampObjectPosition`/`clampStartPosition` drag previews; rAF and event-listener cleanup | Static audit plus cycle test in `web-stability.spec.ts` |
| Procedural controls | No validated seeded generation form in Create | Deterministic controls, validation/focus, fallback explanation, fingerprint preview, editor/gallery/launch handoff | `checks.spec.mjs` 8/8; generator assertions in `web-stability.test.ts`; `web-stability.spec.ts` 6/6 |
| Ten-agent browser vs. headless core (SwiftShader 1440×900, 1×) | 29.9780 ticks/s / 27.4798 FPS, 165 draws / 6.0044 s, p95 50 ms; earlier 16.1739 FPS; headless core 351–401 ticks/s | 30.0963 ticks/s / 15.0482 FPS, 90 draws / 5.9808 s, p95 79.1 ms; headless core 244–333 ticks/s under load | `benchmarks/v3/chromium-2026-12-29.json`, `benchmarks/v3/chromium-2026-12-26.json`, post-change `ten-agents.spec.ts` probe and `runs.test.ts` capacity; software rasterization variance dominates, hardware GPU unverified |

### Archived baseline measurements (unchanged code baseline)

These are the repository's pre-change baseline records; they are not claimed as post-change results.

| Baseline | Result | Source |
| --- | --- | --- |
| Core throughput, ten-agent obstacle course | 351.58 / 387.84 / 401.05 ticks/s in extended trials; earlier isolated ten-agent capacity 321.90 ticks/s; targets ≥30 | `benchmarks/v3/core-hour.json`, `docs/benchmarks/ten-agents.md` |
| Production browser, Chromium 141 SwiftShader, 1440×900, 1× | 29.9780 ticks/s / 27.4798 FPS (165 draws in 6.0044 s, p95 draw gap 50 ms) on 2026-12-29; earlier 30.0135 ticks/s / 16.1739 FPS | `benchmarks/v3/chromium-2026-12-29.json`, `benchmarks/v3/chromium-2026-12-26.json` |
| Browser performance targets | ≥30 ticks/s and ≥60 FPS; software renderer missed at least one target in both samples; hardware GPU unresolved | `docs/V3_BASELINE.md`, `docs/benchmarks/ten-agents.md` |
| Full Vitest baseline | 353/353 passed twice with explicit capped concurrency; an earlier unrestricted run had two timeout failures (351/353) | `docs/V3_BASELINE.md` |
| One simulated core hour | 108,000 ticks; retained heap 14.588 MiB at final checkpoint, replay 46,992 bytes; second-half heap fell 0.181 MiB | `benchmarks/v3/core-hour.json`, `docs/V3_BASELINE.md` |
| IndexedDB replay persistence | 68,947-byte replay through tick 240; Chromium write mean 2.10 ms / read mean 1.51 ms | `benchmarks/v3/indexeddb-2026-12-29.json` |
| Native movement/perception diagnostic | 3,960.16 and 4,343.16 iterations/s (diagnostic only, not FPS) | `docs/benchmarks/ten-agents.md` |

### Executed in the provisioned workspace

- `node scripts/v3/verify.mjs static`: **passed** (oxlint 11 `react(refs)` errors in `ArenaCanvas` and 9 TypeScript module-resolution errors in `tests/v3/web-stability/web-stability.test.ts` repaired; `tsc -b` and `browser.config.ts` typecheck clean).
- `node scripts/v3/verify.mjs browser`: **passed** (production build, bundle credential scan, 30/30 Playwright smoke and Quick Start tests).
- `node --experimental-strip-types --test tests/v3/web-stability/checks.spec.mjs`: **8/8 passed** (reduced-motion selectors, canvas dedup/auto-frame, workspace lifecycle/keyboard, arena child stability invariants, WeakMap indexes, generator controls, editor/setup keyboard invariants, deterministic RNG).
- `pnpm exec vitest run tests/v3/web-stability/web-stability.test.ts`: **4/4 passed**; full `pnpm test` **357/357 passed** with capped concurrency (`--exclude tests/acceptance/runs.test.ts --maxWorkers=2 --minWorkers=1` gives 344 plus 13 in `runs.test.ts`). An unrestricted parallel run hit one pre-existing 5 s `batch-worker.test.ts` timeout under load.
- `web-stability.spec.ts` on the production preview: **6/6 passed** (procedural validation/fingerprint/fallback/editor handoff/launch, keyboard Home/End and Escape capture, reduced-motion attributes, overflow at 390/1280/1440, and five repeated mount/step/teardown cycles with ≤40 DOM node growth and zero page errors). Fixed an ambiguous `Setup` locator in the cycle test (`exact: true`) during this audit.
- Post-change production browser benchmark (`tests/e2e/benchmark/ten-agents.spec.ts`, 10 agents, 1440×900, DPR 1, 1×, Chromium 141 ANGLE/Vulkan SwiftShader) measured **30.0963 ticks/s, 15.0482 FPS**, 90 arena draws in 5.9808 s, p95 draw gap 79.1 ms, 21 lag reports, zero worker/page errors. The archived pre-change baseline recorded 29.9780 ticks/s, 27.4798 FPS, 165 draws in 6.0044 s, p95 50 ms, 1 lag report; an earlier pre-change sample recorded 16.1739 FPS. Software WebGL variance therefore dominates the difference, while headless core throughput (244–333 ticks/s in `runs.test.ts`; 351–401 ticks/s in the extended archive) shows the remaining browser limit is display/rasterization rather than simulation or UI derivation.

## Reproduction

On a provisioned runner:

```sh
node scripts/v3/install-locked.mjs
node scripts/v3/verify.mjs static
node scripts/v3/verify.mjs browser
```

Useful focused checks:

```sh
node --experimental-strip-types --test tests/v3/web-stability/checks.spec.mjs
pnpm exec vitest run tests/v3/web-stability/web-stability.test.ts
pnpm exec playwright test --config scripts/v3/browser.config.ts --workers=1
pnpm exec playwright test --config tests/e2e/benchmark/playwright.config.ts --workers=1
```

`web-stability.spec.ts` covers procedural validation/fingerprint/fallback/editor handoff/launch, keyboard Home/End, Escape capture, reduced-motion attributes, overflow at 390/1280/1440 widths, and five repeated mount/step/teardown cycles with bounded DOM/canvas counts and zero page errors. When port 4173 is already occupied by another preview, run the browser specs with a dynamic-port preview global setup (as in `scripts/v3/preview.mjs`) instead of the fixed-port config.

## Known limits

- Software WebGL (SwiftShader) browser draws remain below the ≥60 FPS target in both archived and post-change samples; hardware GPU performance is unverified here.
- The six-second browser benchmark is an uncontrolled-load sample; it does not establish long-duration browser heap/quota behavior or hardware FPS.
- Multi-hour browser memory and IndexedDB quota-eviction stress, real screen-reader/zoom/touch review, and cross-browser `MediaRecorder` verification remain pending manual/host work.
