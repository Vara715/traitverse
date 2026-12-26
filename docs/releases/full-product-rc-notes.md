# Traitverse Full-Product Release Candidate Notes (Hold)

**Release status: Hold Phases 0–7 (local verification candidate only; external deployment, signing, notarization, and hosted services are NOT authorized).**
**Date:** `2026-12-26` · **Verified locally:** Linux `x64`, Node `v26.14.0`, `rustc` `1.97.1` (dependency-free suites only; full workspace install/lint/typecheck/test/build/E2E pending verifier runner).

These notes extend the [MVP candidate release notes](mvp-notes.md) to cover Phases 5–7. See [docs/acceptance/full-product.md](../acceptance/full-product.md) for the complete criterion-by-criterion matrix and [HANDOFF.md](../../HANDOFF.md) for exact resume steps.

## Summary of included capabilities (Phases 0–7)

### Core simulation, modes & creation (Phases 0–5)

- **Seven playable modes**: `obstacle-course` (canonical MVP demo preserved with `runtime` omitted), `coop-gate` (team objectives, `cobalt`/`amber`), `maze-puzzle`, `resource-survival` (depletion/recovery, last active), `resource-competition` (score & tie preservation), `long-term-progression` (10,800-tick circuit, bounded compaction), and `custom-sandbox` (`tickLimit: null`, `completionCondition: 'never'`, manual stop), plus `clue-puzzle`, `incentive-coop`, `incentive-solo`, `obstacle-endurance`, and `preset-lab`.
- **Four creation methods**: curated scenarios, deterministic procedural generator (`lanes`/`gauntlet`/`courtyard` with `runtime.procedural` provenance), drag-and-drop editor with `EditorRulesPanel` (modes, tie policies, timed objects, zone rules, team strategies, emergence rules, long-duration caps), and optional AI creation assistant (`local-template` default).
- **Configurable long runs & bounded storage**: `RunOptionsSchema` versioned extensions, `Run.checkpoint()` byte/count caps, `compactObjectiveEventLog`, `EVENT_CAPACITY` eviction preserving `goalCrossed`/`ended`, `LIMITS.replayBytes` enforcement, and `buildReplayRecord` oversize checks.

### Optional learning, AI providers, gallery, capture & desktop (Phases 6–7)

- **Optional tabular Q-learning policies**: `heuristic-utility@1.0.0` remains the default everywhere (including one-click demo). `Settings` → `PolicyPanel` trains bounded sample artifacts off-thread via `policy.worker.ts`, embeds verified canonical artifacts + FNV-1a checksums in `runtime.policy`, and replays execute the recorded policy identically. Paired evaluation ships in `packages/analytics/src/policy-evaluation/`.
- **Opt-in AI creation assistant & reference proxy**: disabled by default (`local-template`). External requests require explicit per-transmission consent, strict credential scanning (blocks secret patterns before sending), HTTPS or loopback proxy URL, and non-secret persistence (`ai-provider-settings`). `services/ai-proxy` enforces consent receipts, timeouts, and secret redaction.
- **Local-first moderated gallery & reference service**: defaults strictly to local fallback (`gallery.local.v1` inside `settings` store). Supports curated browsing, attributed local publishing, multi-trait import accumulation, reporting, 3-report auto-quarantine, role-gated moderation preview, and audit trail. Optional `services/gallery` enforces token auth, RLS visibility, rate limits, quotas, and moderation transitions.
- **Local presentation layouts & video capture**: `Standard`, `Cinematic 16:9` (`1280×720`), and `Vertical 9:16` (`720×1280`) layouts with video-only `webm`/`mp4` `MediaRecorder` export (live or saved replay), codec fallback reporting, and unsupported-browser guidance.
- **Minimal Tauri 2 desktop wrapper (`apps/desktop/`)**: wraps `apps/web/dist/` with zero plugins, zero custom IPC commands, `withGlobalTauri: false`, `permissions: []`, `media-src: 'blob:'`, read-only `__TRAITVERSE_DESKTOP__ = true`, local-only default gallery (`initialServiceUrl={null}`), safe `.json`/`.csv`/`.webm`/`.mp4` same-origin `blob:` downloads, and matrix CI workflow `.github/workflows/desktop.yml`.

## Test & verification changes in this pass

- Removed stray `tests/local-toolchain.config.ts` (referenced an external sibling worktree path).
- Updated `tests/smoke/player.spec.ts` keyboard navigation test to match the 10-scenario `ScenarioBrowser` order.
- Removed the 4 stale `test.fail(true, ...)` annotations in `tests/smoke/migration.spec.ts` and `tests/smoke/player.spec.ts` now that `AppShell.tsx:26` queues IndexedDB v2 opening before `main.tsx`'s legacy v1 `loadPreference()`. Retained `test.fail(true, ...)` on the still-broken 2,795-char share-URL offline reload (`sw.js:31`).
- Added `tests/acceptance/full-product.test.ts` (Vitest integration covering all 7 modes, MVP digest regression, all 4 creation methods, AI consent/secret/fallback/provenance, long-run compaction/checkpoint/replay limits, migrations, embedded Q-policy parity, desktop bridge/capture capability fallback, and gallery authorization/moderation/offline fallback).
- Added `tests/smoke/full-product.spec.ts` (Playwright offline E2E covering all 10 scenarios, `ModeStandings`, procedural + local AI + gallery draft + editor Test Play, AI consent secret block, gallery multi-trait import accumulation + report + moderation, `PolicyPanel` worker training/reset, real `Cinematic 16:9` video capture + `<video>` decode + container magic bytes + Playwright artifact attachment, `__TRAITVERSE_DESKTOP__` offline launch + unsupported `MediaRecorder` fallback, and `ui-settings` reload persistence).
- Extended `.github/workflows/ci.yml` (desktop config tests, `services/*` tests, dependency-free Node suites, `checkBundle` on root and `/traitverse/` subpath builds, Playwright artifact upload) and `.github/workflows/desktop.yml` (`shell: bash` cross-platform verification of collected artifact sizes and `SHA256SUMS.txt`).

## Verified locally vs. pending / unmet

- **Verified locally (2026-12-26, no `node_modules`)**: `verify-config.mjs` (6/6), `services/ai-proxy` + `services/gallery` tests (15/15), `tests/core/primitives.spec.mjs` + `tests/acceptance/native.mjs` (20/20), `security.rs` via `rustc --test` (7/7), `collect-artifacts.mjs` synthetic checksum smoke test, syntax checks on `services/**/*.mjs` & `apps/desktop/scripts/*.mjs`, and Node 26 TS-strip/syntax checks on all 4 touched/added test files.
- **Pending verifier runner (with installed dependencies)**: `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm test`, `pnpm test:e2e` (including `full-product.spec.ts` real video export attachment), `quick-start` comparison, `ten-agent core capacity`, `ten-agent` browser benchmark, subpath `/traitverse/` build check, and `pnpm licenses list`.

## Known defects and open limitations

1. **Long share-URL offline reload (still open, `test.fail`)**: `apps/web/public/sw.js:31` rejects raw URLs `> 2,048` characters (generated `obstacle-course` hash is `~2,795` chars), causing `net::ERR_FAILED` on offline `page.reload()`. Use JSON export/import envelopes until fixed.
2. **Ten-agent SwiftShader rendering baseline (still open)**: `16.1739` FPS vs. `60` FPS target and `30.0135` ticks/s (virtually zero margin) on software WebGL ([ten-agents.md](../benchmarks/ten-agents.md)). Hardware-GPU verification required.
3. **Prior lint observations to recheck in verifier**: [docs/policy-evaluation.md](../policy-evaluation.md) reported earlier `oxlint` errors in `apps/web/src/capture/useCanvasCapture.ts:196` and `apps/web/src/arena/ArenaWorkspace.tsx:220,224` (out of scope here); verify status during `pnpm lint`.
4. **Native desktop builds unverified locally**: Linux (`webkit2gtk-4.1` absent), Windows (no host), and macOS ARM64/Intel (no host) installer bundles and live WebView runtime behaviors (including `sw.js` under WebView2 and WebKitGTK `blob:` download filenames) require `.github/workflows/desktop.yml` or native machines.
5. **Stale documentation note**: `docs/desktop.md:9` still states `apps/desktop/` has no `package.json`, although `apps/desktop/package.json` and `apps/desktop: {}` in `pnpm-lock.yaml` are intentionally active (outside write scope here).
6. **Service-worker subpath static array limit**: `apps/web/public/sw.js` `assetPathRegex` does not match `/<base>/assets/...` literals in static Vite `mapDeps` arrays (runtime warmup and ES imports remain covered).
7. **Other open checks**: real multi-browser video export check (Firefox/Safari), indefinite browser heap/quota soak, manual screen-reader/zoom/contrast/touch review, `pnpm licenses list --json` & `cargo metadata` license archive.
8. **Fictional mechanics disclaimer**: all traits, dimensions, capabilities, learning policies, Q-values, rewards, and emergence rules are fictional game mechanics and make no scientific claims about real human psychology or behavior.

## External deployment, signing & approval gate

External hosting, public release tags, store submissions, code signing/notarization (Windows Authenticode, macOS Developer ID + notarization), and hosted `services/ai-proxy` / `services/gallery` deployments are **separate from this candidate and NOT authorized**. Complete owner approval, open-gate decisions/waivers, license export, and runner artifact verification before publishing externally.
