# Optional Headless Learning Policies & Evaluation

All policies, observations, actions, rewards, Q-values, traits, and evaluation metrics in Traitverse are **fictional game mechanics** designed for reproducible sandbox comparisons. They make **no scientific claims** about human or animal personality, intelligence, or behavior.

> **Verification status.** `pnpm typecheck` (`tsc -b`), `pnpm build` (`vite build`), targeted `oxlint` across `packages/core/src/learning/policies`, `packages/analytics/src/policy-evaluation`, and `tests/policy` (13 files, 0 warnings/errors), and `pnpm vitest run tests/policy/` (2 files, 8 tests) passed on Node v26.14.0 / pnpm 10.28.0. See [Recorded baseline evaluation](#recorded-baseline-evaluation) below for exact reproducible metrics. Full-workspace `pnpm test` passed 43/44 files (290/291 tests) with the sole failure in out-of-scope `apps/web/src/capture/actionSummary.test.ts:96` (`formatSimTime` returns `00:02.0` while the test expects `2.0s`). Full-workspace `pnpm lint` reported 3 errors in out-of-scope files (`apps/web/src/capture/useCanvasCapture.ts:196`, `apps/web/src/arena/ArenaWorkspace.tsx:220,224`).

## Module map

| Path | Responsibility |
| --- | --- |
| [types.ts](../packages/core/src/learning/policies/types.ts) | Version constants, explicit observation/action/reward schemas, Q-table artifact types, hard limits, inference stats, run/replay metadata types, and non-scientific disclaimer. |
| [encoding.ts](../packages/core/src/learning/policies/encoding.ts) | Pure local observation encoder (`1.0.0`), canonical action classifier (`1.0.0`), explicit decomposed transition reward (`1.0.0`), and deterministic physical start-slot rotation helper. |
| [tabular-q.ts](../packages/core/src/learning/policies/tabular-q.ts) | Artifact validation, FNV-1a checksum signing/verification, bounded JSON serialization, read-only inference index, deterministic `argmax` selection with canonical tie-breaking, and `createTabularQLearningHook`. |
| [metadata.ts](../packages/core/src/learning/policies/metadata.ts) | Heuristic default reference (`heuristic-utility@1.0.0`), seed-set disjointness validation, `createPolicyDecisionHook` (preserves `hook = undefined` when no artifact is passed), `PolicyRunMetadata`, and `PolicyReplayEnvelope`. |
| [trainer.ts](../packages/core/src/learning/policies/trainer.ts) | Bounded, reproducible headless tabular Q-learning trainer using isolated `RandomStream` instances and explicit episode/tick/update/state caps. |
| [packages/analytics/src/policy-evaluation/](../packages/analytics/src/policy-evaluation/index.ts) | Disjoint evaluation planner, budget-parity checks, matched `(seed, rotation)` evaluator, quantile/IQR distributions, Wilson/normal CIs, paired deltas, repeatability checks, and JSON/CSV/Markdown exporters. |
| [tests/policy/](../tests/policy/) | Unit and integration tests covering heuristic default preservation, observation/action/reward contracts, bounded training, artifact integrity, deterministic inference, replay metadata, disjoint seeds, paired stats, and reproducible evaluations. |

Existing simulation files, `ReplaySchema`, and default exports outside this write scope remain untouched.

## Preserving the heuristic default

The existing heuristic utility kernel (`heuristic-utility@1.0.0`) remains the default everywhere:

- `getDefaultPolicyRef()` returns `{ id: 'heuristic-utility', version: '1.0.0', kind: 'heuristic' }`.
- `createPolicyDecisionHook(null)` and `createPolicyDecisionHook(undefined)` return `{ policy: HEURISTIC_POLICY_METADATA_REF, hook: undefined, stats: null }`, keeping the exact zero-overhead core simulation path with **no training artifact required**.
- `createHeuristicDecisionHook()` offers an optional passthrough hook when callers want decision counts without altering heuristic selections.

## Explicit observations, actions, and rewards

### Observation space (`OBSERVATION_SCHEMA_VERSION = '1.0.0'`)

Encoded exclusively from local `DecisionRecord` and `DecisionEvidence` (no omniscient map access and no character identity features):

| Feature | Values | Derivation |
| --- | --- | --- |
| `energyBucket` | `low` / `mid` / `high` | `< 0.3`, `< 0.7`, `>= 0.7` |
| `goalRelation` | `unseen` / `far` / `mid` / `near` | Nearest known active `goal` distance relative to agent radius (`<= 8r` near, `<= 24r` mid, `> 24r` far) |
| `hasInteractable` | `0` / `1` | Feasible `inspect` or `collect` action available |
| `needsRest` | `0` / `1` | `energy < 0.45` and feasible `rest` action available |
| `blocked` | `0` / `1` | `lastFailure` within the last `24` ticks |
| `crowded` | `0` / `1` | Another observed agent within `4 * radius` |
| `incumbentKind` | `none` / `move` / `interact` / `rest` / `wait` | Category of the incumbent action |

Canonical key format: `e=<energy>|g=<goal>|i=<0|1>|r=<0|1>|b=<0|1>|c=<0|1>|p=<incumbent>` (at most `960` theoretical states).

### Action space (`ACTION_SCHEMA_VERSION = '1.0.0'`)

Every feasible alternative maps deterministically to a finite canonical action class:

`collect`, `explore`, `inspect`, `navigate_goal`, `navigate_object`, `navigate_other`, `replan`, `rest`, `social`, `wait`.

When multiple concrete feasible actions map to the same class, the highest heuristic-utility candidate is retained (ties broken lexically by concrete `actionId`).

### Reward specification (`REWARD_SCHEMA_VERSION = '1.0.0'`)

Used only during bounded training (never passed into inference observations):

```text
raw   = stepPenalty (-0.01)
      + progressWeight (0.5) * clamp(progressDelta, -0.2, 0.2)
      + energyDeltaWeight (0.05) * clamp(energyDelta, -1, 1)
      + (newFailure ? failurePenalty (-0.1) : 0)
      + (finished ? finishBonus (1.0) : dnf ? dnfPenalty (-0.5) : 0)
total = clamp(raw, rewardMin (-1.0), rewardMax (1.0))
```

`computeTransitionReward` returns every named component plus `raw`, `total`, and `clamped`.

## Bounded training and artifact integrity

`trainTabularQPolicy` applies shared-table tabular Q-learning across `(seed, rotation)` episodes with:

- **Hard limits (`POLICY_LIMITS`)**: `maxStates <= 4096` (default `1024`), `maxEpisodes <= 500`, `maxTicksPerEpisode <= 3600`, `maxDecisionUpdates <= 100000`, `maxArtifactBytes <= 2 MiB`, `maxSeeds <= 1000`.
- **Update rule**: `effectiveAlpha = alpha / sqrt(1 + visits * 0.05)`, `delta = clamp(effectiveAlpha * (r + gamma * maxQ(s') - Q(s, a)), -maxStepDelta, maxStepDelta)`, `Q <- clamp(Q + delta, qMin, qMax)`.
- **Overflow behavior**: once `qTable.size === maxStates`, new unseen states are not inserted and `stateUpdatesDropped` is incremented.
- **Exploration isolation**: epsilon-greedy exploration uses `RandomStream.named(seed, "train-q:<episode>:r<rotation>")`, independent of actor RNG streams.
- **Integrity**: exported artifacts sort `stateKey` and `action` entries lexically, record `trainingSeeds`, `trainingSeedHash` (FNV-1a over canonical JSON), `rotations`, `budgetSummary`, `convergence`, and `disclaimer`, and sign the body with an FNV-1a `checksum`. `parsePolicyArtifact` rejects tampered checksums, schema mismatches, non-finite values, prototype keys, unsorted/duplicate entries, and oversized payloads.

## Deterministic inference

`selectTabularQAction` and `createTabularQLearningHook`:

- Never mutate the Q-table.
- Perform **zero RNG draws** (`rngDraws: 0`).
- Select the feasible action class with the highest Q-value (`visits >= minVisitsForInference`).
- Break ties within `tieTolerance` (`1e-12`) lexically by canonical `PolicyActionId`, then concrete `actionId`.
- Fall back deterministically to the heuristic proposal (`record.selected`) when a state is unseen or lacks sufficient visits (configurable via `fallback: 'heuristic' | 'firstFeasible'`).
- Track `decisions`, `seenStateDecisions`, `unseenStateDecisions`, `policySelections`, `fallbackSelections`, `nullSelections`, and per-class counts.

## Run metadata and replay compatibility

Because the V1 `ReplaySchema` is strict and outside this module's write scope, policy provenance lives alongside an unmodified V1 `Replay` inside `PolicyReplayEnvelope`:

- `metadata.policy`: selected policy `id`, `version`, `kind`, `artifactChecksum`, and observation/action/reward schema versions.
- `metadata.baseline`: always identifies `heuristic-utility@1.0.0`.
- `metadata.trainingSeeds`, `metadata.trainingSeedHash`, `metadata.evaluationSeedHash`, `seed`, `rotation`, `runId`, `tickLimit`, `inference`, and `disclaimer`.
- `replayChecksum` and `envelopeChecksum`: FNV-1a checksums verified by `verifyPolicyReplayEnvelope`.

## Evaluation protocol

`buildPolicyEvaluationPlan` and `runPolicyEvaluation` enforce:

1. **Disjoint seed sets**: `assertDisjointSeedSets` validates that `evaluationSeeds` shares zero seeds with both `artifact.training.trainingSeeds` and any supplied `trainingSeeds`. Both arrays and FNV-1a hashes are recorded in the report.
2. **Comparable budgets**: baseline and policy run the exact same `evaluationSeeds`, `rotations`, `runCount`, `tickLimit`, `sampleInterval`, and physical `startAssignments`. `parityChecks.allMatch` verifies all six checks.
3. **Physical start-slot rotation**: reuses `buildExperimentPlan` (`packages/analytics/src/plan.ts`) to rotate starts across configured slots, reporting slot-level distributions separately.
4. **Distributions and uncertainty**:
   - Proportions (`completed`, `incomplete`, `topTie`, `finishAcrossAgentRuns`, `seenStateRate`, `policySelectionRate`, `fallbackRate`): Wilson score CIs via `wilsonInterval`.
   - Continuous distributions (`completionTime`, `finishTick`, `progressFinal`, `progressArea`, `energyFinal`, `energyDelta`, `decisionsPerRun`, `resourcesConsumed`): `n`, `mean`, `median`, `p10`, `p25`, `p75`, `p90`, `iqr`, `min`, `max`, `sd` (`n - 1`), `stderr`, and normal CI.
   - Paired deltas (`policy - baseline` matched on `(seed, rotation)`): mean/median delta, sample SD, normal CI, and `policyWins / baselineWins / ties`.
5. **Repeatability check**: re-runs the first `(seed, rotation)` job under both baseline and policy and compares V1 replay checksums.
6. **Exports**: `policyEvaluationToJson` (canonical JSON), `policyEvaluationRunsToCsv` (RFC 4180 CSV with policy/baseline versions and seed hashes), and `policyComparisonToMarkdown`.

## Limitations

- **Normal-approximation intervals on small `n`**: continuous and paired-difference CIs use `z` rather than Student's `t`; treat intervals cautiously when `n < 30`.
- **Discrete local state aliasing**: the compact 7-feature observation cannot capture full obstacle geometry, multi-step routes, or social interaction history.
- **Bounded training coverage**: capped episodes, ticks, updates, and state capacity can leave states unseen or under-visited, causing deterministic fallback to the heuristic baseline.
- **Single-artifact variance**: comparisons measure one trained artifact (one training seed set and hyperparameter tuple) rather than an ensemble of training runs.
- **Scenario and reward specificity**: reward shaping encodes arbitrary fictional course mechanics (progress, energy, failure, finish) and does not generalize claims beyond the evaluated scenarios.
- **Physical start-slot asymmetry**: lane geometry differs across start slots; rotation and paired matching control for this bias, and per-slot distributions remain visible.
- **No scientific personality claims**: all traits, policies, rewards, and Q-values are fictional game mechanics.

## Recorded baseline evaluation

Executed via `pnpm vitest run tests/policy/` on Node v26.14.0 (`content/scenarios/obstacle-course.json`, `tests/policy/evaluation.test.ts`, `generatedAt = 2026-12-26T00:00:00.000Z`):

- **Policy**: `tabular-q-learning@1.0.0-bench` (artifact checksum `20621884`)
- **Baseline**: `heuristic-utility@1.0.0` (heuristic default, no training artifact)
- **Training seeds** (2, hash `3335da9e`): `3001, 3002`
- **Evaluation seeds** (2, hash `07c73bac`): `4001, 4002` (`disjoint: true`, overlap `0`)
- **Start rotations**: `0, 3` (`tickLimit = 90`, `4` matched runs per condition, `parityChecks.allMatch = true`)
- **Training budget used**: `3/4` episodes, `250/250` decision updates, `270` ticks, `18` states discovered, `0` dropped
- **Baseline completion rate**: `0.0%` (95% Wilson CI `[0.0%, 49.0%]`, `0/4`)
- **Policy completion rate**: `0.0%` (95% Wilson CI `[0.0%, 49.0%]`, `0/4`)
- **Baseline terminal tick (completed)**: `n=0`
- **Policy terminal tick (completed)**: `n=0`
- **Baseline progress final (mean/run)**: mean `0.381`, med `0.373`, IQR `[0.366, 0.388]`, range `[0.365, 0.414]`, SD `0.023`, 95% normal CI `[0.359, 0.403]`
- **Policy progress final (mean/run)**: mean `0.312`, med `0.320`, IQR `[0.301, 0.331]`, range `[0.258, 0.348]`, SD `0.038`, 95% normal CI `[0.274, 0.349]`
- **Policy inference coverage**: seen `337/360` (`93.6%`), fallback `27/360` (`7.5%`), unseen `23/360` (`6.4%`), RNG draws `0`
- **Repeatability**: baseline and policy replay checksums matched on repeat, and canonical JSON reports matched identically.

| Metric | Pairs | Mean Δ (`policy - baseline`) | Median Δ | 95% Normal CI | Policy / Baseline / Tie |
| --- | ---: | ---: | ---: | --- | --- |
| `completedRun` | 4 | `0.000` | `0.000` | `[0.000, 0.000]` | `0 / 0 / 4` |
| `terminalTick` | 4 | `0.00` | `0.00` | `[0.00, 0.00]` | `0 / 0 / 4` |
| `progressFinalMean` | 4 | `-0.069` | `-0.052` | `[-0.129, -0.010]` | `0 / 4 / 0` |
| `progressAreaMean` | 4 | `-0.030` | `-0.022` | `[-0.052, -0.007]` | `0 / 4 / 0` |
| `energyFinalMean` | 4 | `-0.038` | `-0.038` | `[-0.038, -0.037]` | `0 / 4 / 0` |
| `decisionsPerRun` | 4 | `0.00` | `0.00` | `[0.00, 0.00]` | `0 / 0 / 4` |
| `finishRate` | 4 | `0.000` | `0.000` | `[0.000, 0.000]` | `0 / 0 / 4` |

Note that `terminalTick` reports the simulation end tick (`90`, i.e. `tickLimit`) for incomplete runs, while completion-time distributions only include completed runs (`n=0` at this 90-tick horizon). With this minimal 2-seed, 250-update, 90-tick smoke budget, the under-trained tabular policy trails the heuristic baseline on progress and final energy.

## Reproducing evaluations

After running frozen install:

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm test
```

The integration test in [tests/policy/evaluation.test.ts](../tests/policy/evaluation.test.ts) runs a reproducible paired evaluation on `content/scenarios/obstacle-course.json` with disjoint seed sets (`trainingSeeds = [3001, 3002]`, `evaluationSeeds = [4001, 4002]`, `rotations = [0, 3]`, `tickLimit = 90`), asserts seed disjointness, budget parity, replay checksum repeatability, heuristic default preservation, and exports, and prints the Markdown summary via `console.info`.

For larger experiments, invoke `trainTabularQPolicy` and `runPolicyEvaluation` with wider disjoint seed ranges (e.g. training `1000-1019`, evaluation `2000-2029`) and all scenario rotations (`0..5`).
