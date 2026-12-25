# Offline Persistence, Replay, and Portable Sharing

This document describes the modules implemented for local persistence, deterministic replay recording and playback, bounded portable sharing, and offline relaunch caching.

## Separate IndexedDB stores (`apps/web/src/storage/`)

`TraitverseStorage` opens database `traitverse` at schema version `2` with four independent object stores plus the legacy `preferences` store retained for backward compatibility with `apps/web/src/preferences.ts`:

| Store | Key path | Indexes | Contents |
| --- | --- | --- | --- |
| `settings` | `key` | `updatedAt` | User preferences (including migrated `profile`). |
| `templates` | `id` | `updatedAt` | Saved `CharacterTemplate` records. |
| `scenarios` | `id` | `updatedAt`, `name` | Saved `Configuration` records (`ScenarioRecord`). |
| `replays` | `id` | `updatedAt`, `runId`, `engineVersion` | Saved `ReplayRecord` metadata and replay payload. |
| `preferences` | out-of-line | — | Legacy key-value store mirrored for `profile`. |

- **Versioned migrations (`migrations.ts`)**: upgrades cleanly from v0 (fresh DB) or v1 (legacy `preferences`-only DB) to v2 without overwriting existing `settings` rows and without letting corrupt legacy rows abort the migration.
- **Recoverable errors (`errors.ts`, `database.ts`, `adapter.ts`)**: operations return `StorageResult<T>` (`{ ok: true, value, skipped? }` or `{ ok: false, error }`) covering `unavailable`, `blocked`, `quota`, `version`, `migration`, `validation`, `not-found`, `conflict`, `transaction`, and `unknown`. Corrupt rows encountered during list operations are skipped and reported in `skipped`. `reset()` deletes and recreates the database when recovering from an incompatible local schema version.
- **Scenario independence**: saving, renaming, exporting, or deleting records in `replays` never modifies `scenarios`. `startScenarioRunConfig(scenario, seedOverride?)` produces a fresh validated `Configuration` to start a new run independently of any recorded replays.

## Replay recording, checksums, and seeking (`packages/core/src/replay/`)

Replays conform to the strict V1 `ReplaySchema` (`@traitverse/schema/replay`) and record:

- `replayVersion` and `engineVersion`
- `runId`
- `initialConfig` (including original `seed`, scenario, characters, traits, and actions)
- `commands` (ordered tick-stamped `CommandEnvelope` entries including live edits such as `addObject` and `removeObject`)
- `checkpoints` (periodic snapshots including tick `0` and `throughTick`, capped at `LIMITS.checkpoints = 128`) with 32-bit FNV-1a checksums over canonical UTF-8 compact JSON

Key APIs:

- `createReplayRecorder` / `ReplayRecorder` / `recordReplay` / `expandReplay` / `selectCheckpointTicks`
- `ReplayStepper` / `seekReplay` / `simulateReplay` / `verifyReplay` / `snapshotAtTick`
- `canonicalJson` / `fnv1a32` / `snapshotChecksum` / `verifySnapshotChecksum` / `listCheckpointChecksums` / `verifyReplayCheckpoints`
- `checkReplayCompatibility` / `isReplayCompatible` / `readRecordedCheckpoints`

Seeking backwards restarts from `initialConfig` and deterministically reapplies tick-stamped commands in sequence order while verifying every checkpoint snapshot and checksum along the way. Seeking across a live edit (`addObject` / `removeObject`) restores both the corresponding world snapshot and exact event history up to that tick.

Compatibility checks classify inputs honestly into:

1. `compatible` — `replayVersion`, `engineVersion`, and `configVersion` match; full deterministic playback and event inspection are available.
2. `snapshot-only` — `replayVersion` matches, `engineVersion` or `configVersion` differs, and at least one readable checkpoint exists; exact re-simulation is disabled, only recorded snapshots are played, and any checkpoint checksum mismatches are flagged in `invalidCheckpointTicks` and `reason`.
3. `unsupported` — unknown `replayVersion`, invalid record, or mismatched engine/config with no readable snapshots.

## Replay library, playback controls, and UI (`apps/web/src/replays/`)

- `LiveReplayCapture` (`capture.ts`) records live simulation snapshots and commands while bounding retained snapshots in memory (always keeping tick `0`, periodic ticks, end snapshot, and latest snapshot).
- Library helpers (`library.ts`) store and manage `ReplayRecord` entries in the `replays` store: `buildReplayRecord`, `saveReplayToLibrary`, `listReplayLibrary`, `loadReplayEntry`, `renameReplayInLibrary`, `deleteReplayFromLibrary`, `importReplayIntoLibrary`, `exportReplayFromLibrary`, and `startScenarioRunConfig`.
- `ReplayPlayer` (`player.ts`) implements a `useSyncExternalStore`-compatible controller supporting `play`, `pause`, `togglePlay`, `setSpeed`, deterministic `advance(elapsedMs)`, `stepForward`, `stepBackward`, `seek`, `jumpToStart`, `jumpToEnd`, `jumpToCheckpoint`, `jumpToCommandTick`, `jumpToNextEvent`, and `jumpToPrevEvent`.
  - In `exact` mode it drives `ReplayStepper` with full tick seeking and event history.
  - In `snapshot-only` mode it never invokes the current core engine, steps strictly between recorded checkpoints, verifies each checkpoint checksum, and explains why events are unavailable.
  - In `unsupported` mode it exposes the actionable compatibility error without attempting playback.
- Event inspection helpers (`events.ts`): `formatReplayEvent`, `filterReplayEvents`, `summarizeReplayEvents`, and `inspectCheckpointDiff`.
- React components: `ReplayLibraryPanel` and `ReplayPlayerPanel`.

## Bounded JSON sharing and scenario URL fragments (`apps/web/src/sharing/`)

- **JSON envelopes (`envelope.ts`, `json.ts`)**: `traitverse-share` v1 envelopes for `configuration`, `template`, and `replay` enforce UTF-8 byte caps before `JSON.parse` (`LIMITS.configBytes + 4 KiB` for configs/templates, `LIMITS.replayBytes + 4 KiB` for replays) and reject malformed JSON, non-plain/circular objects, excessive nesting/node/property/array counts, reserved property names (`__proto__`, `constructor`, `prototype`), wrong `kind`, and unsupported `shareVersion`.
- **Replay compatibility on import**: strict `importReplay` throws `SharingError('incompatible')` with an actionable message when engine, replay, or config versions differ; `inspectReplayImport` returns the compatibility classification so callers can offer honest `snapshot-only` fallback playback when checkpoints are readable. `exportRawReplayEnvelope` allows re-exporting stored legacy snapshot-only records within the bounded size cap.
- **Compressed scenario URL fragments (`fragment.ts`)**: `encodeScenarioFragment`, `createScenarioShareUrl`, and `parseScenarioFragment` encode validated configurations with `deflate-raw` + base64url under `#scenario=v1.<payload>`. Limits enforced before and during decoding:
  - Fragment length cap: `MAX_SCENARIO_FRAGMENT_LENGTH` (64 KiB characters)
  - Compressed payload cap: `MAX_COMPRESSED_SCENARIO_BYTES` (`LIMITS.configBytes + 1 KiB`)
  - Streaming decoded-size cap: `MAX_DECODED_SCENARIO_BYTES` (`LIMITS.configBytes = 256 KiB`), aborting decompression immediately on overflow to stop decompression bombs
  - Version mismatch (`v2`, incompatible `configVersion`) and missing `CompressionStream`/`DecompressionStream` produce explicit `SharingError` codes (`incompatible` / `unsupported`)

## Offline service worker caching (`apps/web/public/sw.js`, `apps/web/src/offline/`)

- On `install`, `apps/web/public/sw.js` caches `./index.html` and `./`, parses the built HTML for same-origin `<script>` and `<link>` assets, and recursively scans fetched JavaScript bundles for Vite worker and chunk URLs (including `new URL("/assets/simulation.worker-*.js", import.meta.url)` and dynamic `import()` calls). This caches both the built application shell and worker assets on the initial visit without requiring build-config changes.
- On `activate`, stale `traitverse-app-*` caches are removed and active clients are claimed.
- On `fetch`:
  - Same-origin navigation requests use **network-first** with fallback to the cached `index.html` (stripping search/hash so URLs like `/#scenario=v1...` reload offline).
  - Same-origin static and worker assets use **cache-first**, populating the cache for any newly fetched `ok` basic responses and returning a clear `503` response if uncached while offline.
  - `/sw.js`, cross-origin requests, non-`GET` requests, and `Range` requests are bypassed.
- Client helpers (`registerOfflineServiceWorker`, `getOfflineCacheStatus`, `requestOfflineWarmup`, `clearOfflineCache`, `OfflineStatusBadge`) register the worker safely, handle unsupported browsers or registration failures recoverably, and warm runtime resource URLs reported by `performance.getEntriesByType('resource')`.

## Integration notes

Host UI entry points (`apps/web/src/main.tsx`, `apps/web/src/App.tsx`, `apps/web/src/arena/ArenaWorkspace.tsx`) are outside this module's scope. To wire everything into the running shell:

1. Call `registerOfflineServiceWorker()` on startup in `main.tsx` and render `<OfflineStatusBadge>` with the returned status.
2. Parse any initial `window.location.hash` with `parseScenarioFragment()` to prefill setup (showing `SharingError.message` when invalid, oversized, or incompatible).
3. Save/load configurations via `storage.saveScenario` / `storage.listScenarios` and launch fresh runs with `startScenarioRunConfig`.
4. Attach `LiveReplayCapture` to simulation ticks/commands, save finished recordings with `saveReplayToLibrary`, and mount `ReplayLibraryPanel` + `ReplayPlayerPanel` for replay inspection.
