# Persistence, Replay, Sharing, and Offline Recovery Milestone · 2026-12-29

This record summarizes the persistence, replay, sharing-validation, and offline service-worker audit, confirmed repairs, added regression tests, and verification status for this worktree.

## Environment and constraints

- Runtime: Linux x64, Node `v26.14.0`, pnpm `10.28.0`.
- `node_modules` and `apps/web/dist` are absent in this restricted worktree; package installation, Chromium binaries, and loopback sockets are unavailable here.
- Dependency-free verification (`node --check`, `node --experimental-strip-types`, and `node:vm` harnesses against `apps/web/public/sw.js` and `apps/web/src/offline/basePath.ts`) ran directly. TypeScript (`tsc -b`), `oxlint`, Vitest, Vite production builds, and Playwright browser specs require verifier execution after dependency installation.

## Documented failures and reproduced edge cases

Existing repository records (`docs/acceptance/mvp.md`, `docs/V3_BASELINE.md`, `tests/smoke/migration.spec.ts`, `tests/smoke/player.spec.ts`, and `tests/v3/persistence/`) document:

1. Legacy v1 `preferences` IndexedDB upgrade blocking (`Local storage upgrade is waiting for another Traitverse tab to close.`) when an unversioned `idb-keyval` connection opens before `TraitverseStorage` (mitigated by `AppShell.tsx`'s queued v2 open and `migrations.ts`).
2. Long compressed `#scenario=v1.` share URLs exceeding the 2,048-character URL cap on offline reload. All 10 fixtures in `content/scenarios/*.json` currently compress to hashes between 2,476 and 2,939 characters (2,502–2,976 total URL chars under `/` and `/traitverse/`).
3. Interrupted/aborted IndexedDB transactions and upgrades where `request.error` or `transaction.error` may drop the underlying quota/validation error or settle inconsistently.

Direct audit and standalone Node reproduction confirmed the following additional defects:

| Area | Confirmed defect | Repair |
| --- | --- | --- |
| `apps/web/public/sw.js` | `isCacheableResponse` accepted HTTP `206 Partial Content`, `204 No Content`, and `Vary: *` responses (`PARTIAL_206_CACHED: true` reproduced in `node:vm`). | Require `response.status === 200`, reject `Vary: *`, and skip invalid/HTML entries when checking `existing` during `CACHE_URLS` warmup. |
| `apps/web/public/sw.js` | Caching a redirected `/index.html` → `/` response stored `redirected: true`, which browsers reject for navigation `event.respondWith`; `serveNavigation` also did not check `!cached.redirected`. | Materialize a clean non-redirected `Response` from the decoded HTML (dropping `content-encoding`, `content-length`, `location`, and `transfer-encoding`) when caching a redirected shell, and verify `!cached.redirected` on offline read. |
| `apps/web/src/offline/basePath.ts` | `normalizeHostingBasePath('/a/%2e%2e/b')` and `resolveOfflineAssetUrl('a%2fb.js', '/')` accepted percent-encoded traversal and slashes. | Reject encoded traversal (`%2e%2e`, `.%2e`, `%2e.`) and encoded separators (`%2f`, `%5c`) consistently with `sw.js` and `discovery.ts`. |
| `apps/web/src/offline/register.ts` | Post-disposal `controllerchange`/`statechange`/async cache replies could still emit status updates, and `statechange` listeners were not removed on `dispose()`. Missing trailing slash on `resolvedScope` could also resolve `index.html` against the parent directory. | Add a `disposed` guard, track and detach `statechange` listeners on `dispose()`, and normalize `resolvedScope` to end with `/`. |
| `apps/web/src/storage/database.ts` | A late `onupgradeneeded` firing after `onblocked` still ran migrations in the background; `onsuccess` ignored `migrationError` when `!request.transaction`; `transaction.onabort` discarded `unavailable`/`validation` error codes and missed request-level errors captured in `transaction.onerror`. | Abort late upgrades when `settled` is already `true`; close and fail in `onsuccess` if `migrationError` is set; capture `transaction.onerror` request errors as fallback cause for `transaction.onabort` and preserve `quota`, `unavailable`, and `validation` codes (omitting `cause` when `null`). |
| `apps/web/src/storage/migrations.ts` | Existing indexes were accepted even if their `keyPath` conflicted; synchronous exceptions inside `copyLegacyPreferences` cursor callbacks were not routed through `migrationError`. | Check `store.index(name).keyPath` when supported and abort cleanly via optional `onError` callback on synchronous cursor/`put` failures. |
| `apps/web/src/storage/adapter.ts` | `InvalidStateError` (closed handle without `onclose`) left a dead connection cached; `getProfile`/`setProfile` failed with `NotFoundError` if `preferences` was absent; `saveTemplate`/`saveScenario` checked `createdAt` outside the write transaction and did not guard non-object input; `renameReplayRecord` allowed whitespace-only names. | Invalidate cached DB handle on `InvalidStateError`; guard `LEGACY_PREFERENCES_STORE` presence in `getProfile`/`setProfile`; guard object inputs and preserve `createdAt` atomically inside a single `readwrite` transaction; trim and validate `name` in `renameReplayRecord` before opening a write transaction. |
| `apps/web/src/replays/player.ts` | Non-positive or non-finite `tickIntervalMs` could hang `advance()`; seeking to `throughTick` while playing left the interval running until the next tick; `stepForward`/`stepBackward` did not clear a stale `error` state; `jumpToCommandTick` omitted the `disposed` guard. | Validate `tickIntervalMs > 0 && Number.isFinite(...)`; extract `stopPlayback()` and invoke it on seeking to the end or seek failure; clear and emit stale errors on step actions; guard `disposed` in `jumpToCommandTick`. |
| `apps/web/src/replays/library.ts` | `exportReplayFromLibrary` omitted `warning` for `unsupported` replays. | Include `warning: loaded.value.compatibility.reason` whenever `compatibility.status !== 'compatible'`. |
| `apps/web/src/sharing/fragment.ts` | Non-canonical leading-zero fragment versions (e.g. `#scenario=v01.`) passed `Number(versionMatch[1]) === 1` even though `sw.js` rejects them. | Reject leading-zero format versions with `SharingError('malformed')`. |
| `apps/web/src/app/ReplayView.tsx` | Deleting one replay cancelled an unrelated in-flight `handleOpen`; export dropped `res.warning` and revoked the blob URL synchronously; async handlers lacked an unmount guard; `skipped` notice had a trailing space when `notice` was null. | Track `openingId` and `mounted` inside the existing `requests` ref, surface `res.warning`, delay `URL.revokeObjectURL` by 1,000 ms (matching `experiments/download.ts`), and join non-empty notice parts cleanly. |
| `apps/web/src/app/SharingView.tsx` | Initial mount matched `hash.includes('scenario=')` instead of `(?:^#|&)scenario=` and flashed `importedConfig` to `null` before re-parsing `initialImportedConfig`; replay import dropped `res.warning`; cleanup did not cancel in-flight imports. | Align initial hash detection with `hashchange`, preserve `initialImportedConfig` until mount parse settles (still clearing immediately on `hashchange`), surface `res.warning`, and bump `importRequest.current.id` in cleanup. |

Note: `ReplayLibraryPanel.tsx` intentionally keeps closing the import form on submit (while preserving `importDraft` on failure) so the existing `tests/smoke/player.spec.ts` loop toggling `Import Replay JSON` remains compatible. `sw.js` and `discovery.ts` intentionally keep the canonical `/^#scenario=v1\.[A-Za-z0-9_-]+$/` ceiling for URLs above 2,048 characters; multi-parameter long hashes (`#mode=offline&scenario=v1.…`, `#scenario=v1.…&mode=offline`) remain rejected.

## Tests added

- `apps/web/src/storage/storage.test.ts`: missing legacy store profile recovery, blank replay name validation, atomic `createdAt` preservation on templates/scenarios, and reopen recovery after `InvalidStateError`.
- `apps/web/src/replays/replays.test.ts`: non-positive `tickIntervalMs` guard and immediate playback stop when seeking to the end.
- `apps/web/src/sharing/sharing.test.ts`: rejection of non-canonical `#scenario=v01.AAAA` as `malformed`.
- `apps/web/src/offline/offline.test.ts`: percent-encoded traversal/slash rejection in `basePath.ts`, rejection of HTTP `206` and `Vary: *` from SW cache, and clean non-redirected offline shell serving after a redirected `/index.html` → `/` install.
- `tests/v3/persistence/recovery.test.ts`: late `onupgradeneeded` abort after `onblocked`, `onsuccess` failure when `migrationError` is set without a transaction, idempotent `runMigrations` skip at current version, and incompatible index `keyPath` detection.

## Verification executed in this environment

Passed:
- `node --check apps/web/public/sw.js`
- `node:vm` service-worker verification across all 10 `content/scenarios/*.json` fixtures under `/` and `/traitverse/` (compressed `#scenario=v1.` hashes 2,476–2,939 chars), confirming offline `200` shell serving, rejection of HTTP `206`/`204`/`Vary: *` caching, clean non-redirected shell storage with `content-encoding`/`content-length`/`location` stripped, `503` server-error offline fallback, online uncached-entry protection, and rejection of oversized/multi-parameter fragments.
- `node --experimental-strip-types` checks on `apps/web/src/offline/basePath.ts` confirming normalization and rejection of traversal, encoded traversal (`%2e%2e`), encoded separators (`%2f`, `%5c`), queries, hashes, credentials, and unsupported schemes.

Blocked in this environment (require verifier host with installed dependencies, Chromium, and loopback):
- `pnpm lint`
- `pnpm typecheck`
- `pnpm build` (root and `/traitverse/` subpath + `check-bundle.mjs`)
- `pnpm exec vitest run apps/web/src/storage/storage.test.ts apps/web/src/replays/replays.test.ts apps/web/src/sharing/sharing.test.ts apps/web/src/offline/offline.test.ts tests/v3/persistence/recovery.test.ts`
- `pnpm exec playwright test --config tests/v3/persistence/playwright.config.ts`
- `pnpm exec playwright test --config scripts/v3/browser.config.ts --project=smoke` (especially `tests/smoke/migration.spec.ts` and `tests/smoke/player.spec.ts`)
