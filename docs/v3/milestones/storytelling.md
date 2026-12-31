# Evidence-backed run storytelling milestone

Date: 2026-12-31

This milestone extends results and replay views with chronological, evidence-traceable narratives without changing authoritative simulation behavior. Every generated factual claim cites a recorded event or recorded state; observed facts and temporal associations are labeled separately, and incomplete or legacy recordings never receive invented outcomes, traits, strategies or causes.

## What changed

### Evidence-only derivation

- `apps/web/src/results/chronicle.ts` adds `deriveChronicle(input)` with typed `ChronicleClaim`, `StateFact`, `EvidenceSource`, `ChronicleCoverage` and `StoryCategory`.
- Sources are explicit references: `event:t{ tick }#{ sequence }:{ type }`, `feature:t{ tick }#{ sequence }:{ change.type }`, `snapshot:t{ tick }:{ field }`, `telemetry[:t{ tick }]:{ field }` and `config:{ field }`. Every claim and state fact carries at least one source.
- Claims are sorted by tick and sequence, bounded (`MAX_CLAIMS = 320`, retaining the earliest and latest recorded claims including the run outcome), and highlights are chosen by category priority then restored to chronological order (`MAX_HIGHLIGHTS = 40`). Every claim carries `seekTick` for replay navigation.
- Events are sorted chronologically before strategy-change detection, telemetry tick coverage is not misclassified as a learned preference, zero-intensity unauthored final snapshot traits are not labeled emergent, and ended final snapshots with unfinished agents are flagged incomplete even without a `RunSummary`.
- `StoryCertainty` distinguishes `observed` (directly recorded event, feature, snapshot, configuration or telemetry value) from `associated` (multiple recorded facts in time order, explicitly not a proven cause).
- Themes covered: starting setup, meaningful decisions (including switches, uncertainty, social, infeasible and selected-without-detail choices), objective crossings, live edits, execution failures, discoveries/opportunities, contradictions/uncertainty, planning search outcomes (`found`, `noGoal`, `unreachable`, `depthLimit`, `nodeLimit`), strategy outcomes and reconsideration readiness, successful plans, setbacks, alliances, dialogue, trait shifts, blocked emergence/drift, emergent trait provenance, practiced capabilities, learned action preferences, evidence ingestion, temporary state and honest run outcomes. Final snapshot traits are classified against authored configuration rather than all being labeled emergent; capability claims report practice-record values without asserting a cause.
- `StateFact` groups recorded state into `initial-configuration`, `temporary-state`, `learned-preference`, `capability` and `emergent-trait`. Temporary state is never described as learned capability, and default equal capabilities are described without invented numbers.
- `ChronicleCoverage` and `limitations` report event/feature counts, snapshot availability, telemetry availability, V3 history, legacy V1 status and incomplete runs.

### Casual and technical views

- `apps/web/src/results/ChronicleView.tsx` renders chronological highlights, category/certainty badges, seek buttons, expandable source traces, a certainty legend, coverage, limitations and grouped state facts. When no explicit `onSeek` is supplied, it subscribes to `replays/seekBridge.ts` and enables seeking only when a replay listener is mounted.
- `apps/web/src/results/CasualResults.tsx` provides a full-screen `role="dialog" aria-modal="true"` story overlay with Escape close, initial focus on Close, act navigation (`Opening`, `Turning points`, `State at the finish`), a recorded podium only for complete runs, tabs for `Story` and `Detailed experiment report`, and fallback support when `config` is unavailable (e.g. legacy snapshot-only replays).
- `apps/web/src/results/ResultsPanel.tsx` keeps the existing technical report unchanged in content, adds a `Full-screen story` trigger and a compact evidence-highlights section, and passes the same technical report into the overlay's detail tab.
- `apps/web/src/styles/results.css` styles the overlay, timeline, badges, responsive layout and reduced-motion rules via both OS media query and `[data-motion="reduced"]`. Existing `arena.css`, `game.css` and `workshop.css` were untouched.

### Replay integration

- `apps/web/src/replays/player.ts` adds cached `getFullRecording()` returning `ReplayRecording` (`ReplayPlaybackMode`, config, events, initial/final snapshots, throughTick and reason). Exact mode reconstructs full deterministic history with `simulateReplay`; snapshot-only mode exposes checkpoints with `events: []`, `config: null` and `EVENTS_UNAVAILABLE_REASON`; unsupported mode returns `null`.
- `apps/web/src/replays/ReplayPlayerPanel.tsx` derives a chronicle from `getFullRecording()`, derives an honest `RunSummary` via `deriveRunSummaryFromParts` for exact replays, registers its player with `seekBridge`, renders compact seekable highlights, and offers the full-screen story overlay for both exact and snapshot-only replays (passing `scenarioName` when `config` is unavailable).
- `apps/web/src/replays/seekBridge.ts` provides `registerReplaySeek`, `requestReplaySeek`, `hasReplaySeekListener` and `subscribeReplaySeek`.

## Verification evidence

- `node scripts/v3/verify.mjs static`: exit 0 (`oxlint` 0 warnings/0 errors across 502 files, `tsc -b` exit 0, `browser.config.ts` strict check exit 0).
- `node scripts/v3/verify.mjs components`: exit 0 (27/27 passed, including `apps/web/src/results/story.spec.mjs`).
- `pnpm exec vitest run tests/v3/storytelling apps/web/src/results apps/web/src/replays`: exit 0 (22/22 passed across 5 files: `tests/v3/storytelling/chronicle.test.ts` (9), `tests/v3/storytelling/chronicle-live.test.ts` (1), `tests/v3/storytelling/replay-chronicle.test.ts` (3), `apps/web/src/results/story-ui.test.ts` (4), and `apps/web/src/replays/replays.test.ts` (5)).
- `apps/web/src/results/story-ui.test.ts` lives under `apps/web/src/results/` (matching `apps/web/src/app/ModeStandings.test.ts` and sibling React SSR tests) because `react` and `react-dom/server` belong to `@traitverse/web`, not the root workspace package.
- `tests/v3/storytelling/chronicle-live.test.ts` imports `type { Event }` from `../../../packages/schema/src/index` (matching sibling `tests/v3/**` tests) rather than the `@traitverse/schema/index` workspace alias.
- Tests assert: all 15 `StoryCategory` values, ascending chronology, non-empty evidence sources with source tick <= claim tick, observed vs. associated labeling and non-causal wording, exact event/feature/telemetry refs, all five `StateFact` categories, live simulation derivation, legacy V1 fallback without invented narrative, incomplete run handling without a winner, bounded highlights and high-volume claim bounds retaining the ending, unsorted-event switch detection, exclusion of metadata from learned preferences, zero-intensity unauthored trait filtering, exact/snapshot-only `getFullRecording()` behavior, seek bridge routing, and React SSR markup for `ChronicleView`, `CasualResults` (with and without `config`), and `ResultsPanel`.
- `node scripts/v3/verify.mjs unit` (which first runs `pnpm build` writing `apps/web/dist`) was not run here to keep writes strictly within the milestone scope; the verifier runs build and full unit checks.
