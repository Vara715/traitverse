# 0003 · Integrate expanded modes, opt-in services, capture, and desktop shell behind V1 runtime options

**Accepted for Phase 5–7 integration (runtime build/test verification pending verifier install).** Traitverse extends the MVP sandbox with seven modes, procedural and optional AI creation, a local-first gallery, optional tabular Q-learning policies, local canvas video export, and a locked-down Tauri 2 desktop wrapper while preserving strict V1 `Configuration`, `Replay`, `Snapshot`, and `WorkerResponse` contracts.

## Context

Earlier slices established the fixed-tick simulation core ([ADR 0001](0001-authoritative-core.md)) and strict versioned data contracts ([ADR 0002](0002-contracts.md)). Subsequent feature work introduced:

- Seven gameplay modes (`obstacle-course`, `coop-gate`, `maze-puzzle`, `resource-survival`, `resource-competition`, `long-term-progression`, `custom-sandbox`) plus authoring extensions (timed objects, zone elimination/recovery rules, team strategies, custom emergence rules, bounded long-duration settings).
- Four creation paths (curated scenarios, deterministic procedural generation, drag-and-drop course editor with rules panel, and optional natural-language generation via `@traitverse/ai-providers`).
- Local-only gallery fallback (`apps/web/src/gallery`) with an opt-in HTTP adapter and reference service (`services/gallery`).
- Optional tabular Q-learning policy training (`apps/web/src/worker/policy.worker.ts`) and paired evaluation (`@traitverse/analytics/policy-evaluation`), keeping `heuristic-utility@1.0.0` as the default.
- Local video export (`apps/web/src/capture`, `@traitverse/renderer/capture`) supporting `webm`/`mp4` when browser codecs exist.
- Minimal Tauri 2 wrapper (`apps/desktop`) with zero plugins, zero custom IPC commands, strict CSP, and same-origin `blob:` export filtering.

## Decisions

1. **Attach optional runtime extensions under `Configuration.runtime` (`RunOptionsSchema`, version 1).**
   - `runtime` carries optional `ruleset`, `extensions`, `emergence`, `procedural`, `generation` (non-secret provenance only), and `policy` (canonical artifact JSON + FNV-1a checksum + `baseline: 'heuristic-utility@1.0.0'`).
   - Canonical Quick Start (`obstacle-course` without overrides) keeps `runtime` omitted so its 279-event tick-390 digest and one-click demo remain unchanged.
   - `ReplaySchema` V1 stays strict; `resolveRunPolicy` verifies generation `configFingerprint` and embedded policy checksum/canonical serialization on run start and replay compatibility checks (incompatible or tampered options downgrade to `snapshot-only` or `unsupported`).

2. **Keep every optional integration disabled or local-only by default.**
   - AI creation defaults to `local-template` with explicit per-transmission consent, credential scanning, and zero secrets persisted in browser storage.
   - Gallery defaults to `local-only` mode backed by curated local items and `TraitverseStorage`'s `settings` store (`gallery.local.v1`), requiring explicit opt-in and HTTPS (or loopback HTTP) before contacting `services/gallery`.
   - Decision policy defaults to `heuristic-utility@1.0.0` (`hook = undefined`). Selected Q-policies are session-only, never override the one-click demo, and replays always execute their recorded policy.

3. **Bridge desktop capabilities without exposing IPC or weakening CSP.**
   - `apps/desktop/src-tauri/src/lib.rs` defines read-only `window.__TRAITVERSE_DESKTOP__ = true` via initialization script while keeping `withGlobalTauri: false`, `permissions: []`, and zero plugins/commands.
   - `apps/web/src/settings/desktop.ts` reports `{ desktop, secretStore }` (checking `__TRAITVERSE_DESKTOP_AI__` only when `hasSecretStore === true` and `invoke` is a function).
   - On desktop, `AppShell` passes `initialServiceUrl={null}` to `GalleryView` so remote gallery URLs stay disabled unless explicitly entered, and `tauri.conf.json` / `security.rs` permit `media-src: 'blob:'` and sanitized `.json`/`.csv`/`.webm`/`.mp4` downloads from same-origin `blob:` URLs.
   - `apps/desktop/package.json` is retained as a dependency-free workspace member (`apps/desktop: {}` in `pnpm-lock.yaml`) matching `apps/desktop/scripts/verify-config.mjs`.

4. **Preserve IndexedDB schema v2 and queue versioned opening before legacy reads.**
   - `apps/web/src/app/AppShell.tsx` invokes `getStorage().open()` at module load before `main.tsx` calls the legacy unversioned `idb-keyval` profile loader so v1→v2 upgrades (adding `settings`, `templates`, `scenarios`, `replays` with indexes and migrating valid `preferences` keys) run cleanly without waiting on an open v1 handle.
   - New web features (`ui-settings`, `ai-provider-settings`, `gallery.local.v1`) store versioned plain records inside the existing `settings` store, avoiding an unnecessary v3 migration. Display preference hydration skips redundant write-back while applying stored values.

5. **Enforce single-responsibility app shell wiring and honest fallbacks.**
   - All seven modes are reachable via `Setup & Demo` (`ScenarioBrowser`), `CuratedMapsPanel`, `Editor`, `Sharing`, and `Experiments`; all four creation methods are reachable via `Setup & Demo`, `Create` (procedural + optional AI), and `Editor`.
   - Imported gallery traits accumulate without overwriting prior imports, editor `Test Play` exits cleanly if ruleset validation fails during launch assembly, `ModeStandings` displays live mode/team rankings from the worker telemetry channel when `runtime.ruleset` is present, and `ReplayView` surfaces recorded mode, policy/baseline, procedural, and confirmed-generation provenance.

## Consequences and open gates

- Workspace manifests and `pnpm-lock.yaml` reconcile cleanly across all 9 packages (including `@traitverse/ai-providers`, `@traitverse/analytics`, `@traitverse/desktop`, and `react-is@19.3.0`).
- Out-of-scope follow-ups remain open: `apps/web/public/sw.js` 2,048-character URL limit, `tests/smoke/` `test.fail` annotations pending verifier rerun, stale `apps/desktop/package.json` note in `docs/desktop.md`, and native Tauri platform builds/signing/external publication.
