# Phase B integration checkpoint · 2026-12-31

**Verification in progress.** The starting revision is `dd5c6fabc4b9ca44a70575c9e1a604a3bee18e70` on `hybrid/t_3ca3d6a792`. The [checkpoint protocol](../../../HANDOFF.md#protocol-for-every-integration-gate) requires a clean tested revision, a passing gate and a matching development upstream before publication.

## Authoritative behavior

These are fictional sandbox mechanics. Configure them in `runtime.version = 1`, `runtime.v3.version = 1`. Omitted experiment flags are false. This example assumes an existing configuration whose catalog includes `ego`.

```json
{
  "version": 1,
  "experiments": {
    "uncertainty": true, "traits": true, "transientStates": true,
    "learning": true, "explanations": true
  },
  "uncertainty": {
    "perceptionNoise": 0.15, "choiceNoise": 0.2, "executionFailure": 0.05,
    "environmentVariability": 0.4, "world": { "mode": "low" }
  },
  "traits": [{ "traitId": "ego", "weight": -0.25 }],
  "transientStates": { "recoveryTicks": 48, "maxChange": 0.15 },
  "learning": { "rate": 0.2, "retention": 0.98, "pacing": "standard" },
  "explanations": { "history": 32 }
}
```

- **Uncertainty.** Commands and timed resources precede the world phase. An accepted stop skips draws. Eligible observers share one range reduction per decision tick across world eligibility and sensing. The range multiplier is one minus strength times the perception draw. World settings default to moderate with zero variability. [Lifecycle rules](luck.md) protect authored effects and occupied barriers. Choice adds signed jitter of at most 0.15 times strength per feasible option. Ordinary execution samples only a valid draft before committing reservations, costs or effects. Social failures can cancel a dispatch before the social runtime checks the payload. Each control uses its own named stream.
- **Personality.** Multiply assigned intensities by one plus their signed weight and clamp to the unit interval. Compute dimensions on a separate profile. The [offer adjustment](../../../packages/core/src/decision/intelligence.ts) uses contextual alignment and interaction weights of 0.12 and 0.08 within the existing utility scale. All offers retain feasibility checks, capable routes, costs, selection margin and final world validation.
- **Transient states.** A positive maximum change starts an isolated seven-value runtime. The implementation caps event deltas at 0.5 and the recovery half-life at 100,000 ticks. Deadlines, setbacks, confirmed movement, discoveries, waiting, rest, replanning, social and goal outcomes contribute. Authored stats remain authoritative for predicates. Snapshots expose the six-field view plus fatigue and urgency. Zero maximum change retains the existing stats projection.
- **Learning.** A positive rate configures the existing bounded contextual estimator. Retention discounts its previous value per fresh sample in that context. Practice and evolution use disabled, slow, standard or accelerated pacing. A changed sighting can release a matching stale failure hold. Positive movement requires actual displacement. Decisions read prior experience before the round executes. Disabling the V3 controls preserves the existing V2 experience and explicit adaptive policy.
- **Explanations.** The selected action, perception subjects and contributions come from the recorded decision, including any planner or policy selection. Influence values break down existing factors and must not be added to the score again. A separate ordered feature history evicts old samples at the configured limit. Active world timing and its lifecycle checksum survive eviction.

## Transport and continuation

Worker start, frames, replay serialization and restore use the same schemas and synchronous Run as headless execution. Worker restore accepts committed replays. Local saves also validate named stream words and pending commands. Rebuilding the accepted prefix reconstructs hidden memory, timers and signal cooldowns before swapping the live run. Replay format 1 uses engine 1.1.0 for the four opt-in flags and 1.0.0 otherwise. Older projection-only runs with enabled flags require snapshot playback. The scenario and worker protocol versions stay unchanged.

## Verification ledger

### Correction after c70efade54cf285b3a3356f710ef18d33631371b

The preserved source matched the portable series. With the existing dependencies, lint failed at the redundant context fallback. Further checks found an extra clamp argument, untyped interaction gates and invalid imports in the personality suite. The correction fixes these failures and preserves the legacy social path. A zero-strength configuration now keeps decisions unchanged. The detailed uncertainty reader respects the embedded world policy unless explicitly overridden. New comparisons cover projection-only runs, embedded settings and movement after history eviction using two seeds and multiple replay checkpoints.

The [cross-feature fixtures](../../../tests/v3/intelligence/integration.test.ts) exercise the 16 flag combinations, worker correlation and command history, a pending edit, an active barrier timer, replay continuation, tamper rejection, contextual selection, recovery, estimates, reservation races and disabled Quick Start parity. Run `node scripts/v3/verify.mjs intelligence` on the provisioned verifier. Integration owns contracts, static checks, the V2 baseline, soaks and license checks. Browser and desktop owners retain the [existing platform gates](../../V3_BASELINE.md). Record results against the immutable candidate before advancing the checkpoint.

#### Provisioned verification on the preserved working tree · 2026-12-31

Executed with pre-installed `node_modules` (no package installation performed) on Linux x64, Node `v26.14.0`, pnpm `10.28.0`, Chromium `141.0.7390.37` (`13th Gen Intel(R) Core(TM) i7-13620H`, 16 threads, 15.31 GiB RAM). The linked `.git` file points outside this sandbox (`fatal: gitfile does not point to a valid repository`), so HEAD SHA, working-tree cleanliness, `git diff --check`, commit, and upstream push could not be verified or performed here.

| Check | Result |
| --- | --- |
| `node scripts/v3/verify.mjs lint` | Passed: 0 warnings, 0 errors across 458 files / 128 rules (0.4 s) |
| `node scripts/v3/verify.mjs typecheck` | Passed: `tsc -b` (11.7 s) and strict `scripts/v3/browser.config.ts` check (0.9 s) |
| `node scripts/v3/verify.mjs intelligence` | Passed: 7 files, 72/72 tests (14.5 s), including `tests/v3/intelligence/integration.test.ts` (10/10) |
| `node scripts/v3/verify.mjs contracts` | Passed: `contracts-native` 4/4 (0.1 s) and 5 Vitest files, 51/51 tests (15.2 s) |
| `node scripts/v3/verify.mjs baseline` | Passed (exit 0): `lint` (0.4 s), `tooling` 16/16 (2.4 s), `desktop` 6/6 (0.1 s), `services` 15/15 (0.3 s), `persistence` 1/1 (5.8 s; 10 agents, 68,947 bytes), `subpath` `/traitverse/` build + bundle scan (7 assets) and restored `/` build + scan (7 assets), `typecheck` (13.7 s + 1.7 s), `personality` 10/10 (2.1 s), `native` 20/20 (3.9 s), `components` 27/27 (0.4 s), `quick-start` 3/3 (43.6 s), `bench-core` (39.0 s), `bench-native` (3.8 s), Vitest excl. `runs.test.ts` 64 files / 508/508 tests (83.8 s), `runs.test.ts` 13/13 (181.9 s; ten-agent capacity `[250.97, 256.91, 256.88]` ticks/s), `smoke` 27/27 (95.5 s), `recovery` 3/3 (11.5 s), `web-stability` 6/6 (18.4 s) |
| `node scripts/v3/verify.mjs evidence` | Passed: 5/5 (0.1 s) |
| `node scripts/v3/verify.mjs rust` | Passed: 7/7 (0.00 s) |
| `node scripts/v3/verify.mjs soak-native` | Passed: 500,000 ticks, 1,199,985 events in 7.64 s wall (8.1 s total). Final sample retained 48 messages, 48 indexed, 48 rejected, 2 pending, 0 inTransit, 1 largestInbox, 32 dialogue, 10 edges; heap used 10,718,120 bytes |
| Open / not executed here | Git status, `git diff --check`, immutable candidate commit, same-name upstream tracking and push; `soak-core`, `licenses`, `render`, native desktop `cargo` and multi-platform installer builds |

**Decision.** Hold Phase B sign-off until the host lead runs the locked installer + `baseline` + `git diff --check` on a clean writable checkout, commits the verified revision, runs remaining release checks (`soak-core`, `licenses`, `render`, desktop CI), and confirms upstream tracking before any push.

### Candidate 0d8492932f3a8e5c65684f1277660200a6290f98

The linked index rejected staging with a read-only filesystem error. The candidate was committed in a temporary workspace-local Git copy on the same branch and parent shown above. Its tracked tree was clean before and after testing. Node 26.14.0 ran without package installation. The source and evidence commits are preserved in `docs/v3/phase-b-checkpoints.bundle`. The linked branch has no tracking target and remains at its original revision. No push or release occurred.

| Check | Result |
| --- | --- |
| Staged review, `git diff --check HEAD^ HEAD`, `node --check` on changed TS and MJS sources | Passed |
| `node scripts/v3/verify.mjs <profile>` | Passed contracts-native 4, native 20, components 27, evidence 5, tooling 16, desktop configuration 6 and Rust 7 |
| `node --test --test-isolation=none tests/v3/<feature>/native.spec.mjs` separately | Passed luck 7, internal-states 9, personality 7 and learning 10 |
| `node scripts/v3/verify.mjs soak-native` | Passed 500,000 ticks in 8.1 s. Final sample retained 48 messages, 48 indexed entries, 48 rejections, 32 dialogue entries and 10 edges. Heap used was 10,695,704 bytes. |
| `intelligence`, `contracts`, `pnpm test` | Vitest missing. Only the native portion of contracts ran. |
| `static`, `baseline`, `pnpm typecheck`, `soak-core` | Blocked at missing Oxlint, TypeScript or Zod. The full stabilized V2 suite, validated wire round trips, builds, browsers, licenses and platform checks remain open. |

**Additional behavioral probes.** A temporary in-memory Node resolver substituted plain data copies for unavailable schema dependencies and Node assertions for the Vitest runner. It exercised the eight new test bodies, including all 16 flag combinations, plus six world lifecycle continuations. The disabled course reproduced tick 390, 279 events and digest `d61b1815b472aef60f8d1eade079b44106400e699ceee7f023a90e2c71e92e2b`. With all four features and explanations enabled, the course matched worker frames and a JSON save restored at tick 150 for seeds 0, 42 and 20261220 through ticks 450, 450 and 412 respectively. The first two were capped probes. These checks exercised simulation behavior only. Schema acceptance, rejection and version checks require the real dependencies.

**Decision.** Hold Phase B sign-off. Integration must run the provisioned gate on this source revision and confirm tracking with the lead before pushing. The evidence-only successor changes documentation. To recover on a separate clean writable checkout at the recorded parent, verify the bundle against that checkout, fetch its HEAD without tags and compare the candidate tree before any fast-forward. Do not apply the bundle over the already integrated workspace edits.
