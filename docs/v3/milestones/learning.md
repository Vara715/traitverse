# Adaptive Memory, Learning, Evolution Pacing & Policies Milestone · 2026-12-30

All rewards, uncertainties, strategy scores, transfer weights, failure backoffs, capability practice gains, trait drift rules, alliance scores, emergence definitions, and Q-learning policies described here are **fictional game mechanics** tuned for deterministic, bounded sandbox experiments. They make **no scientific claims** about human or animal learning, memory, or psychology.

## 1. Baseline audit & reproduced rapid short-run evolution

### Root causes identified

1. **Missing minimum elapsed simulation time & pacing control (`emergence-runtime.ts`, `practice-and-drift.ts`).** Default `DEFAULT_EMERGENCE_REGISTRY` / `content/emergence/registry.json` rules allow activation as soon as `minSpanTicks` elapses (`60` ticks / `2.0 s` for `pathfinder` and `cautious`; `80` ticks / `2.67 s` for `collaborator`; `90` ticks / `3.0 s` for `resilient`, `strategist`, and `lone-wolf`) with no minimum simulation tick (`minElapsedTick`), no pacing mode (`disabled` / `slow` / `standard` / `accelerated`), and no filtering of low-salience routine episodes.
2. **Routine episode inflation in non-adaptive runs (read-only finding in `packages/core/src/simulation/subsystems.ts` & `model.ts`).**
   - `subsystems.ts:253` tags non-adaptive `walk` dispatches with `['route', 'solo']` and records `kind: 'actionOutcome', outcome: 'success', reward: 0.2, salience: 0.5, confidence: 1.0` every 6 ticks (`DECISION_INTERVAL = 6`), simultaneously satisfying `emerge-pathfinder` and `emerge-lone-wolf`.
   - `subsystems.ts:240` tags routine `rest` with `['rest', 'recovery', 'caution']` and `reward: 0.3`, simultaneously satisfying `emerge-cautious` and `emerge-resilient`.
   - `model.ts:110` spawns `createAgentLearningState` without an explicit `evolutionPacing` configuration.
3. **Consumed episode reuse & unbounded tracking (`emergence-runtime.ts`, `practice-and-drift.ts`).**
   - `emergence-runtime.ts` checked `consumedEpisodeIds` only while `status === 'active'`, allowing previously consumed episodes to contribute toward re-activation after deactivation, and did not require fresh episodes to carry meaningful decayed score during reinforcement.
   - `ruleState.consumedEpisodeIds` was an unbounded `Set<string>` on long runs.
   - `practice-and-drift.ts` checked duplicate `episodeId` only against the active `buffer` (cleared on drift), permitting a previously applied `episodeId` to be re-submitted in a later drift cycle.
4. **Missing cross-problem transfer, strategy memory, observed evidence ingestion, and failure reconsideration.**
   - `action-stats.ts` fell back directly from exact `(actionId, contextKey)` to the un-contextualized `actionAggregate` (mixing opposing contexts) or `prior`, with no structural feature similarity or family transfer.
   - No bounded successful vs. unsuccessful strategy memory, transient vs. persistent failure backoff, or evidence-triggered failure invalidation existed inside `learning/`.
   - No bounded, deduplicated, reliability-weighted observed evidence ingestion pipeline existed inside `learning/`.
5. **Policy history & eviction gaps (`learning/policies/`).**
   - `trainer.ts` only supported `'dropNew'` when `qTable.size >= maxStates`.
   - `createTabularQLearningHook` tracked aggregate counters without a bounded, deterministically evicting decision history buffer.
   - Heuristic fallback and learned tabular Q-learning policies did not share a single `DecisionPolicy` interface and bounded registry.

### Reproduced baseline frequency (unpaced legacy rules, 30 ticks/s)

Measured directly against `content/emergence/registry.json` (`maxEmergentTraitsPerRun = 3`, `maxTotalActivationsPerRun = 6`, `maxTotalIntensityDeltaPerRun = 0.6`, neutral `memoryCapacity = 0.5` → `64` episodes, `halfLifeTicks = 600`):

| Baseline stream (horizon) | First activation | Emergent traits active | Total activations | Total intensity delta | `moveSpeed` practice gain |
| --- | --- | --- | ---: | ---: | --- |
| Non-adaptive `walk` every 6 t (`390 t` / `13.0 s`) | `61 t` (`2.03 s`, `pathfinder`); `91 t` (`3.03 s`, `lone-wolf`) | `2 / 3` (`pathfinder`, `lone-wolf`) | `5 / 6` | `0.400 / 0.600` | `0.1164` (`77.6%` of `0.15` cap) |
| Routine `rest` every 12 t (`390 t` / `13.0 s`) | `61 t` (`2.03 s`, `cautious`); `97 t` (`3.23 s`, `resilient`) | `2 / 3` (`cautious`, `resilient`) | `5 / 6` | `0.400 / 0.600` | `0.0000` (`0.0%`) |
| Routine `social_share_clue` every 18 t (`390 t` / `13.0 s`) | `91 t` (`3.03 s`, `collaborator`) | `1 / 3` (`collaborator`) | `3 / 6` | `0.240 / 0.600` | `0.0000` (`0.0%`) |
| Mixed routine `walk` + `rest` + `social` (`1800 t` / `60.0 s`) | `61 t` (`2.03 s`); run cap hit at `241 t` (`8.03 s`) | `3 / 3` (`pathfinder`, `lone-wolf`, `collaborator`) | `6 / 6` (cap exhausted in `13.4%` of run) | `0.480 / 0.600` | `0.1496` (`99.8%` of `0.15` cap) |
| Single 7-ep discovery burst (`600 t` / `20.0 s`) | `70 t` (`2.33 s`, `pathfinder`), deactivated at `213 t` | `1 / 3` | `1 / 6` | `0.080 / 0.600` | `0.0000` (`0.0%`) |

The `walk`-only baseline is reproduced deterministically by `tests/v3/learning/native.spec.mjs` (asserting first activation at tick `61`, `2` emergent traits, `5` total activations, and `0.400` total intensity delta within `390` ticks).

## 2. Evolution pacing modes & documented relative rates

Implemented in [packages/core/src/evolution/pacing.ts](../../../packages/core/src/evolution/pacing.ts) and re-exported from [packages/core/src/learning/index.ts](../../../packages/core/src/learning/index.ts).

| Mode | Nominal rate (`standard = 1.0`) | Emergence / Drift / Practice | `minElapsedTick` (at 30 Hz) | Count × / Distinct ticks × / Span × | Threshold × / Decay × / Window × | Cooldown × / Step × / Max intensity × | Meaningful evidence filter |
| --- | ---: | --- | ---: | --- | --- | --- | --- |
| `disabled` | `0.0×` | `false` / `false` / `false` | blocked | blocked | blocked | `0×` / `0×` / `0×` | blocked |
| `slow` | `0.5×` | `true` / `true` / `true` | `900` (`30.0 s`) | `2.0×` / `2.0×` / `5.0×` | `1.6×` / `0.1×` / `4.0×` | `4.0×` / `0.5×` / `0.75×` | required (`actionOutcome >= 0.30`, `rest >= 0.40`, or `salience >= 0.70`) |
| `standard` | `1.0×` | `true` / `true` / `true` | `360` (`12.0 s`) | `1.4×` / `1.5×` / `3.0×` | `1.25×` / `0.25×` / `2.0×` | `2.0×` / `1.0×` / `1.0×` | required (`actionOutcome >= 0.25`, `rest >= 0.35`, or `salience >= 0.65`) |
| `accelerated` | `1.5×` | `true` / `true` / `true` | `60` (`2.0 s`) | `1.0×` / `1.0×` / `1.0×` | `1.0×` / `0.5×` / `1.0×` | `1.0×` / `1.5×` / `1.0×` | required (`actionOutcome >= 0.25`, `rest >= 0.35`, or `salience >= 0.65`) |

Meaningful-evidence filtering is mandatory across **all** enabled pacing modes (including `accelerated`); passing `requireMeaningfulEvidence: false` is rejected with a `RangeError`. Acceleration operates strictly through timing (`minElapsedTick`), threshold/decay/window multipliers, and step multipliers while preserving bounded per-trait and per-run caps.

Note on double decay: episodic memory already applies exponential confidence decay (`halfLifeTicks = 600`), and emergence rules apply linear age decay (`decayPerTick`) on top. `decayMultiplier` (`0.1`, `0.25`, `0.5`) and `windowMultiplier` (`4.0`, `2.0`, `1.0`) are calibrated together so sustained meaningful evidence reaches threshold cleanly across every enabled mode. Activation and deactivation steps both scale symmetrically by `stepDeltaMultiplier` (bounded by `<= 0.25` and `maxIntensity`).

Measured results (`tests/v3/learning/native.spec.mjs`, meaningful `discovery` every `60 t`, `2400 t` horizon):

| Mode | First activation tick | Activations | `pathfinder` active intensity | Routine `walk`-only (`1800 t`) | Routine `rest`-only (`1800 t`) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `disabled` | `null` | `0` | `0.00` | `0` activations | `0` activations |
| `slow` | `900` (`30.0 s`) | `3` | `0.12` (`0.5×` of standard) | `0` activations | `0` activations |
| `standard` | `370` (`12.3 s`) | `3` | `0.24` (`1.0×` reference) | `0` activations | `0` activations |
| `accelerated` | `250` (`8.3 s`) | `3` | `0.32` (capped at `maxIntensity`) | `0` activations | `0` activations |

Backward compatibility: legacy callers (`createAgentLearningState(baseConfig, runId)` and `createEmergenceRuntimeState(DEFAULT_EMERGENCE_REGISTRY)`) that omit `evolutionPacing` retain unpaced rule thresholds so existing acceptance tests (`tests/acceptance/behavior.test.ts`, `packages/core/src/learning/learning.test.ts`) and `content/emergence/registry.json` equality remain intact. V3 callers pass `{ config: { evolutionPacing: 'standard' } }` (or `'disabled' | 'slow' | 'accelerated'`).

## 3. Subsystem improvements (strictly within write scope)

| Module | Key improvements |
| --- | --- |
| [packages/core/src/evolution/pacing.ts](../../../packages/core/src/evolution/pacing.ts) | Explicit `disabled`, `slow`, `standard`, and `accelerated` profiles; validation rejecting `requireMeaningfulEvidence: false`; mandatory meaningfulness filter across all enabled modes; emergence/drift/practice adapters; rate summary helper. |
| [packages/core/src/learning/action-stats.ts](../../../packages/core/src/learning/action-stats.ts) | Preserves `getActionValueEstimate` contract; adds `computeContextSimilarity`, `getContextualActionValueEstimate` (`context` → `similarContext` → `familyTransfer` → non-opposing `actionAggregate` → `prior`), and `computeContextFailurePressure`. Opposite blockage conditions (`clear` vs `blocked`) return similarity `0` and are excluded from contextual aggregate fallback so they never bleed together. |
| [packages/core/src/learning/strategy-memory.ts](../../../packages/core/src/learning/strategy-memory.ts) | Independent bounded successful (`48`, hard cap `256`) and unsuccessful (`48`, hard cap `256`) buckets with deterministic utility-recency eviction; problem signature extraction; cross-problem transfer (`recommended` + `avoid`); transient vs. persistent failure backoff; context-change, staleness, and subject-scoped evidence invalidation (preventing generic tag bleed across distinct subjects); strict prototype-safe JSON restore validating config, enums, tags, and evidence IDs. |
| [packages/core/src/learning/evidence-ingestion.ts](../../../packages/core/src/learning/evidence-ingestion.ts) | Observation-only evidence ingestion rejecting future ticks, stale evidence, self-reports, excessive hops (`> maxHops`), and non-finite/out-of-range confidences; source/trust/`0.85^hops` weighting; bounded FIFO deduplication ring (`256`, hard cap `1024`) and provenance tail (`64`, hard cap `256`); strict restore validation for config, `dedupKeys`, and `invalidationReason`. |
| [packages/core/src/learning/practice-and-drift.ts](../../../packages/core/src/learning/practice-and-drift.ts) | Applies pacing modes (`disabled` blocks gains and drift); adds bounded cross-cycle `consumedEpisodeIds` ring (cap `256`, hard cap `1024`) on trait drift so applied episodes cannot be re-submitted after buffer flush; exposes `getCapabilityPracticeSummary`. |
| [packages/core/src/learning/emergence-runtime.ts](../../../packages/core/src/learning/emergence-runtime.ts) | Enforces pacing modes, `minElapsedTick`, structural meaningful-evidence filtering, fresh-evidence gating on both reinforcement and post-deactivation re-activation, and deterministic bounding of `consumedEpisodeIds` (`512`, evicting expired IDs first). |
| [packages/core/src/memory/episodic/store.ts](../../../packages/core/src/memory/episodic/store.ts) | Adds `queryRelatedEpisodes` for deterministic overlap-ranked retrieval across actions/contexts/tags; hardens `restoreEpisodicMemory` against invalid/missing episode IDs and `__proto__` keys. |
| [packages/core/src/learning/store.ts](../../../packages/core/src/learning/store.ts) | Integrates `evolutionPacing`, `strategyMemory`, and `evidenceIngestion`; gates `traitEvidence` drift input with `isEpisodeMeaningfulForPacing`; exposes `ingestObservedEvidence` and `getActionRecommendation`; distinguishes `originalTemplate`, `temporaryState`, learned preferences (`actionStats`, `strategyMemory`), capabilities (`practice`), and emergent characteristics (`emergence`, `traitChanges`, `traitDrift`) on `AgentLearningSnapshot`; preserves explicit `evolutionPacing: null` on serialized continuations (omitting any caller override from `state.config` as well) while persisting all V3 fields on continuation; resets every accumulated change on `restartAgentLearning` with `baseConfig` preserved by reference. |
| [packages/core/src/learning/policies/](../../../packages/core/src/learning/policies/index.ts) | Adds `interface.ts` (`DecisionPolicy`, `PolicyRegistry`, `createBoundedPolicyHistory`, `createHeuristicPolicy`, `createLearnedPolicy`, `createPolicyRegistry`); adds `maxHistoryEntries: 512` and `maxRegisteredPolicies: 16` to `POLICY_LIMITS`; preserves offline heuristic default (`toHook() === undefined`, zero artifacts, zero RNG draws); adds optional deterministic `evictionPolicy: 'dropNew' | 'leastVisitedOldest'` to `trainTabularQPolicy` with checksum-verified `statesEvicted` / `evictionPolicy` metadata. |

## 4. Required Lead integration patch & write-scope blockers

The following files are outside this task's write scope (`packages/**/learning/**`, `packages/**/memory/**`, `packages/**/evolution/**`, `packages/**/policies/**`, `packages/**/learning.ts`, `packages/**/memory.ts`, `packages/**/evolution.ts`, `tests/v3/learning/**`, `docs/v3/milestones/learning.md`) and were left untouched:

1. **`packages/core/src/simulation/model.ts:110` & `tests/acceptance/behavior.test.ts:27` (blocks defaulting new simulations to `standard` pacing)**:
   - `model.ts:110` calls `createAgentLearningState(personalityConfig, runId, ...)` without `evolutionPacing`, so new simulations inherit `evolutionPacing: null` (legacy unpaced).
   - Flipping `createAgentLearningState`'s omitted-option default to `'standard'` inside `store.ts` alone would fail out-of-scope `tests/acceptance/behavior.test.ts:27` (executed by `node scripts/v3/verify.mjs unit`), which omits `evolutionPacing` and asserts `pathfinder` activates after 5 discoveries at tick `125` (whereas `standard` requires `minElapsedTick: 360`, `minEpisodeCount: 7`, `minSpanTicks: 180`).
   - Required wider-scope fix: pass `evolutionPacing: 'standard'` (or the selected mode from `RunOptions`/`V3Options` once added to `packages/schema/src/v3/options.ts`) in `simulation/model.ts:110`, and/or migrate `tests/acceptance/behavior.test.ts:27` and `packages/core/src/learning/learning.test.ts:605` to either test `standard` pacing or explicitly opt into legacy unpaced mode.
2. **`packages/core/src/simulation/subsystems.ts:253` & `:240`**: stop tagging non-adaptive `walk` dispatch episodes with `['route', 'solo']` and only emit `exploration`/`route` tags on real discovery events; keep routine pacing `rest` lower salience (`<= 0.5`).
3. **`packages/core/src/decision/kernel.ts:473` & `:580` (import at `:8`; review cited `:527`, which is inside the `navigate` priority filter) (blocks adaptive decision integration)**:
   - `kernel.ts` currently calls `getActionValueEstimate(context.learning.actionStats, ...)` rather than `getActionRecommendation(context.learning, ...)`, so `strategyMemory` (cross-problem strategy transfer and failure reconsideration) is never read during adaptive action selection.
   - `getActionValueEstimate` cannot be silently replaced inside `action-stats.ts` because `packages/core/src/learning/learning.test.ts:214` explicitly asserts `actionAggregate` fallback semantics and `actionStats` does not hold `strategyMemory`.
   - Required wider-scope fix: wire `getActionRecommendation` (which already supports both `target:<k>|energy:<b>` and `adaptation.ts` positional `<k>|<b>` formats) into adaptive action selection so related successful strategies transfer and failed strategies respect backoff/reconsideration after fresh evidence while preserving the offline heuristic default, plus add simulation-level regression tests exercising those decision paths.
4. **`apps/web/src/worker/policy.worker.ts`**: adopt `createPolicyRegistry` / `createLearnedPolicy` once the policy worker protocol is completed.

## 5. Verification status

### Executed in this environment (Linux x64, Node `v26.14.0`)

- `node --experimental-strip-types --test tests/v3/learning/native.spec.mjs tests/v3/contracts/native.spec.mjs packages/core/src/decision/adaptation.spec.mjs tests/core/primitives.spec.mjs tests/acceptance/native.mjs` — **38/38 passed**:
  - Covers `disabled`/`slow`/`standard`/`accelerated` pacing & relative rates (`0`, `0.5`, `1.0`, `1.5`), and verifies `requireMeaningfulEvidence: false` is rejected across modes
  - Reproduces baseline unpaced rapid `walk`-only evolution (`61 t`, `2` traits, `5` activations, `0.400` delta) and confirms `disabled`, `slow`, `standard`, AND `accelerated` suppress both routine `walk`-only and routine `rest`-only loops over `1800 t`
  - Confirms routine low-value `rest` episodes with `traitEvidence` are gated out under `accelerated` pacing
  - Consumed-episode re-activation prevention & bounded `consumedEpisodeIds`
  - Contextual similarity/family transfer across both key-value and positional context key formats, with `clear` vs `blocked` isolation (`0` similarity and non-opposing contextual aggregate fallback)
  - Strategy memory independent bucket caps, deterministic eviction, failure backoff, context-change & subject-scoped evidence invalidation, transfer recommendations, and tamper-rejecting round-trip restore
  - Evidence ingestion reliability/trust/hop weighting, future/self/max-hop/duplicate rejection, bounded FIFO rings, and strict restore validation
  - Practice pacing & trait drift cross-cycle duplicate prevention
  - Bounded policy history, non-evictable offline heuristic default, shared `DecisionPolicy` interface, and `AgentLearningState` end-to-end continuation vs restart & legacy V1 / explicit `evolutionPacing: null` restore
- `node scripts/v3/verify.mjs static` — **passed** (`oxlint`: 0 warnings/0 errors on 433 files; `tsc -b`: exit 0; `tsc --noEmit ... scripts/v3/browser.config.ts`: exit 0).
- `node scripts/v3/verify.mjs targeted tests/v3/learning/learning.test.ts packages/core/src/learning/learning.test.ts packages/core/src/memory/episodic/episodic.test.ts tests/policy/tabular-q.test.ts tests/policy/evaluation.test.ts tests/acceptance/behavior.test.ts packages/core/src/simulation/core.test.ts packages/core/src/simulation/subsystems.test.ts` — **8/8 files, 65/65 tests passed**.

### Full verifier suite (run after wider-scope integration if desired)

- `node scripts/v3/verify.mjs unit` and `node scripts/v3/install-locked.mjs` were not run in this headless session (install is run by the verifier; full `unit` builds the web bundle and runs the entire Vitest suite).
