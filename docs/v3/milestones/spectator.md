# Spectator presentation, Game/Analysis views & optional audio milestone

Date: 2026-12-31

This milestone extends the existing Traitverse arena with switchable **Game** and **Analysis** presentation views, expressive character states and trait evolution animations, distinct world object iconography, meaningful speech bubbles, progress indicators, event notifications, cinematic camera director modes, victory presentation, expanded Analysis inspection (score contribution bars, conflicts, perception, committed paths, planned target vectors, learning overview, and live directional relationships), and optional original sound effects with fully silent default operation and persistent preferences.

All additions are strictly presentation-only: they consume committed snapshots, events, and worker telemetry without mutating authoritative simulation outcomes or advancing/pausing simulation state on their own.

## What changed

### Switchable Game & Analysis views

- `ArenaWorkspace.tsx` adds a segmented **Game / Analysis** switch (`role="group" aria-label="Arena presentation view"`, keyboard shortcut `V`) while keeping the simulation client, `runId`, tick history, selection, replay player, and playback state mounted and unchanged across switches.
- Entering Analysis opens the Analysis tab. Selecting that tab also switches the canvas to Analysis so the overlay controls take effect immediately. The dock order is `Ranking`, `Inspector`, `Analysis`, `Messages`, `Events`, `Results`. Home and End select Ranking and Results.
- Game view (`data-arena-mode="game"`) emphasizes readable characters, expressive orbs, live progress bars, world object state chips, meaningful non-overlapping HTML speech bubbles (capped at 3 simultaneous speakers; Phaser's duplicate canvas bubbles are disabled while Game view renders HTML bubbles), event toast notifications, and victory podium presentation. Capture recordings continue receiving canvas-composited bubbles directly via `useCanvasCapture`.
- Analysis view (`data-arena-mode="analysis"`) keeps every existing technical panel intact (`Ranking`, `Inspector`, `Messages`, `Events`, `Results`, `LiveWorldTools`, `CapturePanel`, `SettingsPanel`) and adds the dedicated **Analysis** panel plus camera-synced SVG overlays for committed movement paths, planned target vectors, conflict markers, and live directional relationship arrows.

### Visual identity, expressive states, world objects & victory

- `apps/web/src/styles/spectator.css` builds on Traitverse's established paper/pine/ink/mint/gold palette (`#f8f6ec`, `#0d4742`, `#133d42`, `#7af6cb`, `#ffc750`), tactile shadows, responsive breakpoints (`390px` mobile stack, wide desktop docks), high-contrast overrides, and reduced-motion rules covering both `@media (prefers-reduced-motion: reduce)` and `[data-motion='reduced']`.
- `CharacterOrb.tsx` renders glossy expressive character orbs reacting to mood (`focused`, `happy`, `tired`, `curious`, `social`, `urgent`, `evolving`, `victory`, `dnf`), low energy, selection, and recent trait evolution.
- `WorldObjectIcon.tsx` provides distinct crisp SVG icons for `wall`, `gate`, `switch`, `resource`, `puzzle`, `rest`, `checkpoint`, and `goal` (reflecting active/open/solved/depleted states), used across both the Game HUD status chips and the arena course legend.
- `GameHud.tsx` displays course completion progress, tick-limit clock progress, objective counts, world object states, and clickable character status cards. The finish bar counts finishers only. Cards expose energy and progress to screen readers. Both progress calculations reuse the run summary's objective index.
- Speech bubbles use the projected speaker position and reserve space for the framed layout. Lower-priority messages that cannot fit remain available in Messages. Names use the bubble's text color, with a separate character color swatch.
- `ArenaOverlayLayer.tsx` projects lightweight camera-synced SVG/HTML overlays inside the same stage wrapper as `ArenaCanvas` across `standard`, `cinematic` (16:9), and `vertical-9-16` (9:16) layouts without forcing full workspace re-renders on drag/pan frames.
- `EventNotifications.tsx` renders a bounded (max 3), deduplicated, dismissible, `aria-live="polite"` toast stack seeded silently on run start so mounting or switching views never replays old notifications.
- `VictoryOverlay.tsx` celebrates completed runs with a 2nd | 1st | 3rd podium, expressive orbs, run highlights, CSS-only confetti (disabled under reduced motion), and quick actions (`Run Again`, `Rematch (new seed)`, `Open Analysis View`, `Save to Library`). Stopped or incomplete runs are honestly presented as incomplete/stopped rather than victories.

### Analysis view depth & privacy

- `analysisModel.ts` derives:
  - **Factor contributions & margin**: signed horizontal contribution bars per utility factor (`progress`, `personality`, `learned`, `social`, `information`, `cost`, `uncertainty`, `repeatedFailure`, `noise`), winner-vs-runner-up utility margin, and close-choice conflict detection (`Δu ≤ 0.15`).
  - **Conflicts & tensions**: close utility margins, sight-vs-report perception discrepancies, contested planned target objects, broken commitments, social friction/rivalry, rejected messages, and recent setbacks.
  - **Directional relationships (A → B)**: live asymmetric trust, familiarity, respect, rivalry, cooperation propensity, interaction counts, and kept/broken commitments (in both `AnalysisPanel` and `AgentInspector`).
  - **Learning overview**: team-wide episodic memory totals, practice gains, and emergence rule progress toward activation thresholds.
  - **Planned target vectors**: resolved target coordinates for each agent's first planned step.
- `pathHistory.ts` maintains a bounded per-agent committed position ring buffer (120 points/agent max, jitter-filtered, reset on `runId` change or replay rewind).
- **Agent knowledge privacy**: in `viewMode === 'knowledge'`, Game HUD cards, world object counts, bubbles, notifications, paths, planned targets, conflict markers, directional relationship arrows, and camera director targets are strictly restricted to the selected agent and their recorded observations.

### Cinematic camera director

- `cameraDirector.ts` adds pure presentation camera modes selectable in `CameraToolbar`: `Free`, `Overview`, `Leader`, `Action`, `Follow`, and `Director` (`broadcast` mode with `BROADCAST_DWELL_MS = 3800` ms hysteresis so cuts stay calm).
- The director takes over layout auto-framing in cinematic and portrait views. Standard Follow uses the renderer’s interpolated agent position. Other tracking shots use `smoothCameraView`, which snaps instantly under reduced motion. Manual pan, wheel zoom, Fit, Zoom, and keyboard camera controls return to Free.

### Optional original sound effects & persistent preferences

- `apps/web/src/audio/` implements a zero-dependency Web Audio synthesizer (`synth.ts`), lazy `AudioEngine` (`engine.ts`), pure cue delta extractor (`cues.ts`), typed preference schema/migration (`types.ts`), and Zustand store with IndexedDB persistence (`audioStore.ts`).
- **Silent by default**: `DEFAULT_AUDIO_PREFERENCES.enabled === false` (and `masterVolume === 0` is also treated as fully silent). While silent, the engine **never creates an `AudioContext`** and **never fetches any audio file**.
- Voice cap (`MAX_CONCURRENT_VOICES = 6`) and per-cue cooldowns (tightened at `speed >= 5`) prevent audio spam at high playback speeds.
- Muting or setting master volume to zero disconnects scheduled audio immediately. The cue cursor seeds silently on re-enable. While a WAV loads, the synth plays once and subsequent cues can use the cached sample.
- `apps/web/public/audio/` stores 9 original mono 16 kHz 16-bit PCM WAV files (`125,684` bytes total) plus `manifest.json`, deterministically generated from `synth.ts` mathematical recipes (`Web Synth` is the default engine; `WAV Assets` plays the local files with immediate synth fallback on first load or decode failure).
- `AudioSettingsSection.tsx` integrates into `SettingsPanel.tsx` (both standalone Settings and compact arena Settings), `AudioQuickControl.tsx` adds a header `Silent`/`Sound` toggle (`M` shortcut) and mixer popover, and `apps/web/src/settings/persistence.ts` hydrates and persists audio preferences under `audio-settings` (version 1) alongside display preferences without modifying `AppShell.tsx`.

## Acceptance criteria coverage

The browser results below are from the initial implementation. See the separate follow-up checks for the current changes.

| Criterion | Status | Implementation |
| --- | --- | --- |
| View switching preserves active simulation, tick history, selection and playback state | Verified (unit, static & browser E2E) | `ArenaWorkspace.tsx` toggles `arenaMode` without remounting `handleSlot`, `ArenaCanvas`, or `replayPlayer` |
| Game view communicates characters, opportunities, interactions, progress and outcomes | Verified (static & browser E2E) | `GameHud.tsx`, `CharacterOrb.tsx`, `WorldObjectIcon.tsx`, `ArenaOverlayLayer.tsx` (bubbles/rings), `EventNotifications.tsx`, `VictoryOverlay.tsx` |
| Analysis view exposes alternatives, score contributions, conflicts, perception, paths, learning and directional relationships | Verified (unit, static & browser E2E) | `AgentInspector.tsx`, `AnalysisPanel.tsx`, `analysisModel.ts`, `pathHistory.ts`, `ArenaOverlayLayer.tsx`, existing `fov`/knowledge modes |
| Sound, camera and animations consume recorded or derived presentation data without changing authoritative outcomes | Verified (unit, static & browser determinism digests) | Pure derivations (`spectatorModel.ts`, `analysisModel.ts`, `cameraDirector.ts`, `cues.ts`), no simulation control calls; all 3 `quick-start` browser runs match digest `d61b1815b472aef60f8d1eade079b44106400e699ceee7f023a90e2c71e92e2b` |
| Silent operation, keyboard access, reduced motion, responsive layouts and persistent audio preferences | Verified (unit, static & browser E2E) | `DEFAULT_AUDIO_PREFERENCES.enabled = false`, lazy `AudioContext`, `V`/`M`/`Home`/`End`/`Escape`, `spectator.css` reduced-motion & `639px` rules, `persistAudioPreferences()` |
| Presentation performance compared against stabilized baseline | Verified on SwiftShader software WebGL | See Performance comparison below (`15.25` FPS vs `15.05` FPS post-stability probe; hardware GPU unverified) |

## Performance comparison against stabilized baseline

Measured on Linux x64 (`Chromium 141.0.7390.37`, Node `v26.14.0`, 10 agents, `1440×900`, DPR 1, 1×, SwiftShader software WebGL) via `node scripts/v3/verify.mjs render`:

| Run | Ticks/s | FPS | Draws / Elapsed | p95 draw gap | Lag reports | Source |
| --- | ---: | ---: | --- | ---: | ---: | --- |
| Stabilized baseline (2026-12-29) | `29.9780` | `27.4798` | `165` in `6.0044` s | `50` ms | `1` | `benchmarks/v3/chromium-2026-12-29.json` |
| Post-stability probe (SwiftShader variance) | `30.0963` | `15.0482` | `90` in `5.9808` s | `79.1` ms | `21` | `docs/v3/milestones/web-stability.md` |
| Spectator Game view (2026-12-31) | `29.8408` | `15.2520` | `92` in `6.0320` s | `79.9` ms | `13` | `node scripts/v3/verify.mjs render` |
| Headless core throughput (10 agents) | `351.58`–`401.05` | — | extended; `244`–`333` under load | — | — | `benchmarks/v3/core-hour.json`, `docs/v3/milestones/web-stability.md` |
| Targets | `≥30` | `≥60` | — | — | — | `docs/v3/milestones/web-stability.md` |

The saved Game view sample in `test-results/v3-render/*/ten-agents.json` recorded 0.20 more FPS and a 0.8 ms longer p95 draw gap than the post-stability SwiftShader probe. Compared with the December 29 archive, it recorded 12.23 fewer FPS and a 29.9 ms longer p95 gap. These single samples cannot establish the cause of the variation. Game view missed both targets by 0.16 ticks/s and 44.75 FPS, so the render check exited 1. Hardware GPU performance remains unverified.

### Architectural cost guardrails added in this milestone

- `ArenaOverlayLayer` skips its `requestAnimationFrame` camera polling loop and empty `<svg>` render when no overlay items are visible, throttles active camera polling to `≥32` ms (sampling immediately on activation), and skips React state updates when camera position/zoom/viewport are unchanged (`sameCameraState`).
- When `arenaMode === 'game'`, `AnalysisPanel` calculations (`deriveConflicts`, `deriveDirectionalRelationships`, `deriveLearningOverview`, `derivePlannedTargetVectors`) are skipped unless the Analysis tab is open; `selectedDirectionalEdges` is computed only when `Inspector` is open with a selected agent.
- `pathHistory` is bounded to `120` committed points per agent (`DEFAULT_MAX_PATH_POINTS`) with a `0.15`-unit movement threshold.
- `EventNotifications` is anchored bottom-left on desktop (bottom full-width inset on mobile) so sticky run-end notices never block header controls, deduplicates via a bounded `400`-entry seen set, and caps visible toasts to `3`; speech bubbles cap to `3`.
- Silent audio allocates zero `AudioContext` instances, zero oscillator/filter nodes, and zero network fetches.

## Verification status

### Follow-up checks

- The learning table prints Active or Inactive beside each top trait score. Relationship rows show a dark arrow and provide the word “to” for screen readers. The compiled stone-700 foreground against solid stone-50 measures 9.85:1 contrast. The actual row blends stone-50 over white.
- Web TypeScript checking with emission and incremental writes disabled, strict checks for the Playwright configurations and spectator spec, repository lint, and an in-memory Vite production build passed.
- All 16 native spectator and web-stability checks and 19 Vitest cases across spectator, web stability, settings and arena view models passed. The new cases cover rendered labels and direction, bubble placement, observed plan targets, finish counts, muting scheduled sound and initial WAV loading.
- The Playwright spec now checks speed, paused state, selection, event history, mixer keyboard focus and persisted volume. Browser and render checks were not rerun during this follow-up because their builds and reports write outside the permitted paths.

### Earlier verification before the follow-up

- `node scripts/v3/verify.mjs static`: **exit 0** (`oxlint` 517 files / 0 warnings / 0 errors, `tsc -b` exit 0, `scripts/v3/browser.config.ts` strict check exit 0).
- `node scripts/v3/verify.mjs build`: **exit 0** (Vite production build + `check-bundle.mjs` checked 17 production assets).
- `node --experimental-strip-types --test tests/v3/spectator/checks.spec.mjs`: **7/7 passed**.
- `node --experimental-strip-types --test tests/v3/web-stability/checks.spec.mjs`: **9/9 passed**.
- `pnpm exec vitest run tests/v3/spectator/spectator.test.ts apps/web/src/settings/settings.test.ts apps/web/src/arena/deriveViewModel.test.ts`: **3 files, 12/12 passed**.
- `pnpm exec playwright test --config tests/v3/spectator/playwright.config.ts --workers=1`: **5/5 passed** (`28.6s`).
- `pnpm exec playwright test --config scripts/v3/browser.config.ts --project=web-stability --workers=1 -g "repeated arena mount"`: **1/1 passed** (`7.3s`).

### Partial / environment-constrained checks

- `node scripts/v3/verify.mjs browser` (8 parallel Chromium workers): **38/39 passed** (`smoke`, `recovery`, and all 3 `quick-start` runs passed with identical digest `d61b1815b472aef60f8d1eade079b44106400e699ceee7f023a90e2c71e92e2b`). The sole failure was `tests/v3/web-stability/web-stability.spec.ts:237` hitting its `30s` timeout during final teardown back to Setup under 8-worker SwiftShader contention; it passes in `7.3s` when run with `--workers=1` (matching `scripts/v3/verify.mjs baseline`).
- `node scripts/v3/verify.mjs render`: captured `29.8408` ticks/s, `15.2520` FPS, `79.9` ms p95 draw gap, `13` lag reports on SwiftShader (exits `1` against the `30` ticks/s and `60` FPS assertions, consistent with the baseline SwiftShader limitation).

### Fixes applied during verification

- Guarded `planning` before reading `steps[0]` and `goalId` in `apps/web/src/arena/analysisModel.ts` (`TS18049`).
- Replaced `role="status"` with `aria-live="polite"` and `data-audio-status` in `apps/web/src/settings/AudioSettingsSection.tsx` so Setup pages retain a unique `status` role for profile persistence (`tests/smoke/entry.spec.ts`, `tests/smoke/full-product.spec.ts`).
- Renamed the `VictoryOverlay.tsx` replay button from `Save Replay` to `Save to Library` to remove the duplicate-button collision with the header `Save Replay` action (`tests/smoke/player.spec.ts`).
- Gated `ArenaOverlayLayer.tsx` camera polling and empty SVG rendering on `hasOverlayContent`.
- Moved `.tv-toast-stack` in `apps/web/src/styles/spectator.css` from top-right to bottom-left on desktop (and bottom full-width inset on mobile) so sticky `Run ended early` toasts no longer intercept clicks on header `Setup` and `Save Replay` buttons.
- Added `tests/v3/spectator/playwright.config.ts` and updated `tests/v3/spectator/spectator.spec.ts` to scope the `Center` assertion to the camera toolbar and match `VictoryOverlay`'s `role="status"`.

## Known limits

- SwiftShader software WebGL misses the `60` FPS hardware target (`15.25` FPS measured; hardware GPU performance remains unverified).
- Real human listening checks for synthesized Web Audio playback and `WAV Assets` offline service-worker caching verification (`apps/web/public/sw.js` was outside this milestone's write scope, so `.wav` is not listed in `ASSET_EXT_PATTERN`; default `Web Synth` works 100% offline) remain unverified.
