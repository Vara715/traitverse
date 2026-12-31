# Phase C integration checkpoint · 2026-12-31

**Verification candidate · pending provisioned host gate.** Built on `ac1815f4efbd857f2c11467da46759a778eb8e96` (`hybrid/t_aca59f6acb`), integrating [environment mechanics](environment.md) and [social systems](social.md) into perception, utility scoring, bounded planning, learning, live runs, and replay. The [checkpoint protocol](../../../HANDOFF.md#protocol-for-every-integration-gate) requires a frozen-installed host run on the immutable candidate before publication or advancing past Phase C.

## Authoritative integration scope

All mechanics are fictional, deterministic, offline-first sandbox systems.

- **Configuration and engine version.** `packages/schema/src/content.ts` accepts an optional validated `environment` scenario alongside matching V1 geometry, roster, action catalog, dynamic object budget (`static + maxDynamicObjects <= LIMITS.objects`), and `runtime.v3.experiments.worldActions`. `packages/schema/src/shared.ts` extracts `ObjectKindSchema` so environment schemas avoid circular imports. `packages/schema/src/replay.ts` introduces `ENVIRONMENT_ENGINE_VERSION = '1.2.0'` for runs with `config.environment`, `socialKnowledge`, or enabled `worldActions` overrides, keeping `'1.1.0'` for Phase B intelligence-only runs and `'1.0.0'` for legacy V1 runs.
- **Snapshot projection and validation.** `packages/schema/src/v3/views.ts` adds `v3.environment` with an 8-hex-digit canonical checksum plus per-agent plan (capped at 16 steps), strategy, role (`coordinator` | `anchor`), partner, agreement phase (`proposed` | `accepted` | `fulfilled` | `fallback`), replans, node count (capped at 512), invalidation cause, inventory, clues, and directed relationships (`trust`, `reliability`), enforcing unique roster-member references and matching configuration presence in `validateReplay`.
- **Simulation orchestration.** `packages/core/src/simulation/environment.ts` (`EnvironmentDirector`) drives `config.environment` runs inside `Run.step()` while `Run` retains the tick clock, command journal (rejecting geometry edits on scenario-owned environments while allowing `stop`), event outbox, and replay/save lifecycle. `packages/core/src/simulation/run.ts` and `packages/core/src/simulation/subsystems.ts` also wire `worldActions` overrides (`successProbability`, `cooldownTicks`, `worldAction` feature events), `socialKnowledge` (`trust`, `maxHops`, `ttlTicks`, `learnFromSocialPerception`), and `config.environment` capability detection into the V1 simulation path. `packages/core/src/decision/kernel.ts` scales V1 target confidence by configured `worldActions` `successProbability`.
- **Environment agency, perception, planning and execution.**
  - `packages/core/src/environment/index.ts` exports `createEnvironmentConfiguration(scenario, { social, traits })` preserving full mechanics under `runtime.v3` (`worldActions`, `socialKnowledge`, `learning`, `explanations`).
  - `packages/core/src/environment/perception.ts` adds `onSight` hooks (feeding belief integration and social perception learning), reports live `coop.holders` from `evaluateCoopSwitchOccupancy`, includes peer `teamId`, and aligns contact tolerance (`radius + 1e-9`) with execution.
  - `packages/core/src/environment/selection.ts` enforces `minConfidence`, `requiredPuzzleSteps`, and live `coop` holder/active checks, and accepts a social `cooperation` factor for assistance scoring.
  - `packages/core/src/environment/planner.ts` adds `pruneTransit` and utility-weighted `strategyBias`, skips inert non-destination navigation targets and exhausted/expired opportunities, enforces `minConfidence`, `requiredPuzzleSteps`, predicates, and live `coop.holders` containment, and avoids speculative waits when no window/start constraint applies.
  - `packages/core/src/environment/runtime.ts` validates target/controller identity, enforces `sameTeam` non-null team and `maxPartnerDistance` plus distinct live occupants, tracks holder-identity continuity (`sameHolders`) across `holdTicks` and save/restore, invokes `failsExecution` only after preconditions pass (recording `actionFailed` and preserving rollback), commits `coopSwitch` activation effects atomically, and serializes/restores per-agent `NamedStreams` verified against `scenario.seed` and `agent.id`.
- **Cooperation and role selection (`packages/core/src/environment/cooperation.ts`).** `PlateAgreements` manages one active agreement per pair, requires compatible teams/range/energy/items/tools/clues, assigns complementary `coordinator` and `anchor` roles deterministically by capability/planning fit (breaking ties lexically), opens and advances negotiations through `social.negotiations` (accept, decline, bounded renegotiate), verifies live active `alliance.roles` against assigned roles, and resolves both fulfilled and failed agreements into bounded `fallback` cooldowns while recording role outcomes and dissolving managed alliances.
- **Bounded reconsideration and fallback (`packages/core/src/environment/intent.ts`).** Plans are invalidated and reconsidered under `planningBudget` for `expired` (retaining the cause through the decision frame before replanning), `depleted` (with balanced team resource-yielding when a peer is collecting a shared multi-item plan), `horizon`, `blocked` (6 stalled ticks), `prerequisite`, `lost`, `surveyed`, `failure`, and `cooperation`, and tag `moving` when obstructed by a moving obstacle. When cooperation is unavailable or fails, agents fall back to independent planning (key/tool preference shaped by traits, local pickups/exchanges/inspections, frontier/report exploration).
- **Verification profile.** `scripts/v3/verify.mjs` adds the `phase-c` profile covering `tests/v3/environment`, `tests/v3/social`, `tests/v3/intelligence`, `tests/v3/contracts`, `packages/core/src/replay`, and `packages/core/src/simulation` with `--maxWorkers=1 --minWorkers=1`.

## Matched-seed strategy comparison

From `tests/v3/environment/phase-c.test.ts` (recorded in `all-results.txt`, 120-tick cap, `maxNodes <= planningBudget.maxNodes`, `auditEnvironmentInvariants` clean on every run):

| Seed | Scenario | `social` | Executed actions | Finishes | Seen | Survey | Moving / Expired | Negotiations | Consumed | `v3.environment` checksum |
| ---: | --- | :---: | --- | --- | ---: | ---: | :---: | ---: | --- | --- |
| 14 | `multi-solution-vault` | `true` | `take_keycard`, `take_prybar`, `breach_vault_tool`, `unlock_vault_key` | `[59, 59]` | 17 | 0 | `false` / `false` | 0 | `{"vault_key":1}` | `911947ab` |
| 14 | `barrier-breach-alternate` | `true` | `request_help`, `coop_open_vault` | `[31, 31]` | 11 | 0 | `false` / `false` | 1 | `{}` | `7749ea5e` |
| 14 | `barrier-breach-alternate` | `false` | `puzzle_step_1`, `puzzle_step_2` | `[20, 20]` | 11 | 0 | `false` / `false` | 0 | `{}` | `4be2b727` |
| 14 | `coop-switch-bridge` | `true` | `take_beams`, `take_hammer`, `build_frame`, `build_deck` | `[64, 64]` | 11 | 47 | `false` / `false` | 0 | `{"beam":2}` | `2290350c` |
| 14 | `coop-switch-bridge` | `false` | `take_beams`, `take_hammer` | `[]` | 11 | 154 | `false` / `false` | 0 | `{}` | `74839268` |
| 14 | `moving-obstacle-timing` | `true` | — | `[]` | 9 | 130 | `true` / `true` | 0 | `{}` | `7d59d9a9` |
| 14 | `puzzle-chain-vault` | `true` | `read_alpha_clue`, `take_scanner`, `read_alpha_clue`, `take_shard`, `step_decode`, `step_calibrate`, `step_engage` | `[104]` | 10 | 55 | `false` / `false` | 0 | `{"cipher_shard":1}` | `53856a14` |
| 14 | `survival-exchange` | `true` | `take_ration`, `take_cell`, `trade_ration_for_token`, `trade_token_for_prybar`, `take_ration`, `take_ration` | `[38]` | 9 | 12 | `false` / `false` | 0 | `{"ration":2,"token":3}` | `5e07b31c` |
| 42 | `multi-solution-vault` | `true` | `take_keycard`, `take_prybar`, `breach_vault_tool` | `[58, 58]` | 17 | 0 | `false` / `false` | 0 | `{}` | `40c015ec` |
| 42 | `barrier-breach-alternate` | `true` | `request_help`, `coop_open_vault` | `[31, 31]` | 11 | 0 | `false` / `false` | 1 | `{}` | `edcd26d9` |
| 42 | `barrier-breach-alternate` | `false` | `puzzle_step_1`, `puzzle_step_2` | `[20, 20]` | 11 | 0 | `false` / `false` | 0 | `{}` | `6323d5a2` |
| 42 | `coop-switch-bridge` | `true` | `take_beams`, `take_hammer`, `build_frame`, `build_deck` | `[64, 64]` | 11 | 47 | `false` / `false` | 0 | `{"beam":2}` | `ac3d1239` |
| 42 | `coop-switch-bridge` | `false` | `take_beams`, `take_hammer` | `[]` | 11 | 165 | `false` / `false` | 0 | `{}` | `ad2e7250` |
| 42 | `moving-obstacle-timing` | `true` | — | `[]` | 9 | 130 | `true` / `true` | 0 | `{}` | `e4d0c03e` |
| 42 | `puzzle-chain-vault` | `true` | `read_alpha_clue`, `take_scanner`, `read_alpha_clue`, `take_shard`, `step_decode`, `step_calibrate`, `step_engage` | `[104]` | 10 | 43 | `false` / `false` | 0 | `{"cipher_shard":1}` | `b2fdb023` |
| 42 | `survival-exchange` | `true` | `take_ration`, `take_cell`, `trade_ration_for_token`, `trade_token_for_prybar`, `take_ration`, `take_ration` | `[38]` | 9 | 12 | `false` / `false` | 0 | `{"ration":2,"token":3}` | `83df4e24` |

Notable observable differences:
- **Strategy selection across seeds.** `multi-solution-vault` ends via `unlock_vault_key` (`consumed: {"vault_key": 1}`) on seed 14 and `breach_vault_tool` on seed 42.
- **Cooperation vs independent fallback.** `barrier-breach-alternate` negotiates and activates `coop_open_vault` with `social: true` (tick 31, 1 negotiation) vs solving `puzzle_step_1`/`puzzle_step_2` independently with `social: false` (tick 20, 0 negotiations).
- **Resource yielding and construction.** `coop-switch-bridge` completes `build_frame` and `build_deck` (`consumed: {"beam": 2}`, `survey: 47`) with `social: true` vs stalling without `build_deck` (`survey: 154` / `165`) with `social: false`.
- **Exploration and invalidation.** `moving-obstacle-timing` triggers both `moving` and `expired` invalidations with `survey: 130` (vs `0` on `barrier-breach-alternate` and `multi-solution-vault`).
- **Save and replay boundaries.** `phase-c.test.ts` rebuilds both `live.serialize()` and `live.serializeReplay()` (`engineVersion: '1.2.0'`, compatible checkpoints) at tick 13 and confirms identical events and serialized state over 30 continuation ticks for active agreements (roles `['anchor', 'coordinator']`, `'accepted'`), directional knowledge, inventory, and plans, plus atomic rejection of tampered plans/checksums.

## Verification ledger

### Executed directly in this shell (dependency-free, Linux x64, Node `v26.14.0`, `rustc` `1.97.1`)

| Check | Result |
| --- | --- |
| `node scripts/v3/verify.mjs native` | Passed: 20/20 (observation hash `38e37fb9e2cff5bbea08ce8105dc72742fae6e0317c55ce7ac0e9e6faf1c840e`, social digest `d5854411a6cfb8fcd6eafe723421a1b7afeed1c25660f55fc838c257c15ee422`) |
| `node scripts/v3/verify.mjs components` | Passed: 27/27 |
| `node scripts/v3/verify.mjs contracts-native` | Passed: 4/4 |
| `node scripts/v3/verify.mjs evidence` | Passed: 5/5 |
| `node scripts/v3/verify.mjs desktop` | Passed: 6/6 |
| `node scripts/v3/verify.mjs tooling` | Passed: 16/16 |
| `node scripts/v3/verify.mjs rust` | Passed: 7/7 |
| `node scripts/v3/verify.mjs services` | Passed: 15/15 |
| `node --experimental-strip-types --test --test-isolation=none --test-reporter=spec tests/v3/{social,luck,internal-states,personality,learning}/native.spec.mjs` | Passed: 39/39 |
| `node scripts/v3/verify.mjs soak-native` | Passed: 500,000 ticks, 1,199,985 events in 9.35 s wall (9.9 s total); final sample retained 48 messages, 48 indexed, 48 rejected, 2 pending, 0 inTransit, 1 largestInbox, 32 dialogue, 10 edges; heap 11,637,568 B; speed-parity digest `aafff708…` |
| `checkBundle('apps/web/dist')` | Passed: 7 production assets checked |
| `git --git-dir=checkpoint-repo --work-tree=. diff --check` | Passed (exit 0) |

### Prior in-worktree runs recorded in `*-results.txt` (pre-shell `node_modules` unavailable here)

- **`all-results.txt` (20:13, after final `20:11:59` edits):** 68/70 Vitest files passed (545/551 tests), including `tests/v3/environment/phase-c.test.ts` (6/6), `agency.test.ts` (4/4), `mechanics.test.ts` (7/7), `validation.test.ts` (4/4), `tests/v3/social/social.test.ts` (13/13), `tests/v3/intelligence/integration.test.ts` (10/10), `tests/v3/contracts/roundtrip.test.ts` (8/8), `packages/core/src/simulation/core.test.ts` (18/18), `decision-kernel.test.ts` (5/5), `subsystems.test.ts` (5/5), `packages/core/src/replay/replay.test.ts` (6/6), `tests/v3/scoring/scoring.test.ts` (19/19), `tests/acceptance/full-product.test.ts` (10/10), `tests/acceptance/runs.test.ts` (13/13; ten-agent capacity `[325.21, 332.85, 337.38]` ticks/s), and `tests/integration/first-course/course.test.ts` (7/7; Quick Start digest `d61b1815b472aef60f8d1eade079b44106400e699ceee7f023a90e2c71e92e2b`, tick 390, 279 events). The 2 failures were `tests/smoke/workspace.test.ts` (6/6) and `tests/v3/web-stability/web-stability.test.ts` (load error) because the local alias runner (`check-local.mjs`) lacks pnpm workspace `node_modules` symlinks.
- **`type-results.txt` (20:11:32, prior to `20:11:59` edits):** `218 488` with 0 diagnostics.
- **`build-results.txt` (20:08:57, prior to `20:11:59` edits):** Vite production build succeeded (923 modules, 8.10 s).
- **`phase-results.txt` (20:11:27, prior to `20:11:59` edits):** 4/6 passed; `moving-obstacle-timing` failed `expired === true` before `intent.ts` was updated to retain `expired` through the decision frame (passing 6/6 in `all-results.txt`).

### Open / pending provisioned host verifier checks

- This shell has no workspace `node_modules` (`vitest`, `tsc`, `oxlint`, `zod`, workspace links are absent), and the linked `.git` file points outside the sandbox (`fatal: gitfile does not point to a valid repository`). The Phase C checkpoint is committed in the workspace-local `checkpoint-repo` on branch `hybrid/t_aca59f6acb` (parent `ac1815f4efbd857f2c11467da46759a778eb8e96`) and exported as `docs/v3/phase-c-checkpoints.bundle` (no stray `*-results.txt` or `check-local.mjs` included).
- On a provisioned host runner, run `pnpm install --frozen-lockfile`, `node scripts/v3/verify.mjs static`, `node scripts/v3/verify.mjs phase-c`, `node scripts/v3/verify.mjs unit` (verifying `workspace.test.ts` and `web-stability.test.ts` with workspace symlinks), and `node scripts/v3/verify.mjs baseline` (re-confirming `typecheck`, `lint`, and `build` after the `20:11:59` edits). Browser GPU rendering, `soak-core`, license inventory, and native desktop installer builds remain governed by the existing release gates.

**Decision.** Hold final Phase C sign-off and push until the provisioned host verifier passes `static`, `phase-c`, `unit`, and `baseline` on the committed revision and confirms upstream tracking.
