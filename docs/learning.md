# Episodic memory, learning, and emergence

All rewards, uncertainties, capability practice gains, trait drift rules, alliance scores, and emergent trait definitions in Traitverse are **fictional game mechanics** tuned for deterministic, bounded sandbox experiments. They are not models of human learning, memory, or psychology.

## Separation from authored templates

Authored character configuration (`CharacterPersonalityConfig`) is never mutated during or across runs. Runtime learning state (`AgentLearningState`) lives strictly per `runId` and keeps the following concerns separate:

| Subsystem | Role | Restart behavior (`restartAgentLearning`) |
| --- | --- | --- |
| `baseConfig` (`CharacterPersonalityConfig`) | Original `CharacterTemplate`, base trait catalog, base `Capabilities`, budget mode, and calibration. | Preserved verbatim (`===` reference unchanged). |
| `memory` (`EpisodicMemoryState`) | Bounded, decaying per-agent episode log with deterministic eviction and provenance references. | Emptied; sequences and counters reset. |
| `actionStats` (`ActionStatsState`) | Bounded contextual action reward estimates, Welford variance, and uncertainty. | Cleared to empty table (`priorValue = 0`, `uncertainty = 1`). |
| `practice` (`PracticeState`) | Bounded diminishing-returns capability deltas applied on top of `baseConfig.capabilities`. | Cleared to `{}`; effective capabilities equal base values. |
| `traitDrift` & `traitChanges` (`RuntimeTraitChanges`) | Slow multi-event evidence accumulators and bounded intensity deltas for catalog traits. | Cleared via `createEmptyRuntimeTraitChanges()`. |
| `alliances` (`AllianceState`) | Run-scoped counterpart trust scores, allied flags with hysteresis, and evidence IDs. | Cleared to empty relation map. |
| `emergence` (`EmergenceRuntimeState`) | Validated emergence rule progress, hysteresis state, cooldowns, caps, and provenance. | Reset to `inactive`, zero activations, empty provenance. |

Emergent traits use the identical `TraitDefinitionSchema` format as built-in and custom traits. `extendTraitCatalogWithEmergence` produces a unified frozen runtime catalog without modifying `baseConfig.catalog` or `baseConfig.template`.

## Bounded episodic memory

Implemented in [packages/core/src/memory/episodic/](../packages/core/src/memory/episodic/index.ts).

- **Capacity scaling.** With `scaleByCapability: true` (default), capacity scales linearly from `memoryCapacity` (`[0, 1]`): `round(minCapacity + (maxCapacity - minCapacity) * memoryCapacity)`. With default `minCapacity = 16` and `maxCapacity = 112`, the neutral capability `0.5` yields `64` episodes. Hard ceiling is `512` episodes.
- **Validation and clamping.** Episode rewards are clamped to `[rewardMin, rewardMax]` (default `[-1, 1]`), and `salience`/`confidence` are clamped to `[0, 1]`; clamping flags are returned on `RecordEpisodeResult`. Non-finite numbers, invalid IDs/enums, and more than `8` unique tags throw `RangeError`.
- **Eviction.** When full, `salienceRecency` (default) evicts the lowest `salience * confidence`, tie-breaking by oldest `tick`, lowest `sequence`, then lexical `id`. `fifo` evicts strictly oldest.
- **Decay.** Exponential decay (`halfLifeTicks = 600` default) is idempotent across intermediate ticks; linear decay is also supported. Episodes strictly below `forgetThreshold` (`0.02`) are removed and emit `episodeEvicted` (`reason: 'decay'`).
- **Provenance.** Each episode records `runId`, `agentId`, `tick`, `sequence`, `contextKey`, optional `actionId`/`subjectId`/`counterpartAgentId`, sorted lowercase `tags`, `source`, and `evidenceRef` (`decisionTick`, `eventSequence`, `detail`).

| Limit | Default | Hard cap |
| --- | --- | --- |
| `minCapacity` / `maxCapacity` | `16` / `112` (`64` at `0.5`) | `512` |
| `maxTagsPerEpisode` | `8` | `8` |
| `maxTagLength` / `maxContextKeyLength` / `maxDetailLength` | `32` / `96` / `240` | fixed |
| `rewardMin` / `rewardMax` | `-1` / `1` | `[-10, 10]` |
| `maxEventBuffer` | `256` | `4096` |

## Contextual action statistics, reward update, and uncertainty

Implemented in [action-stats.ts](../packages/core/src/learning/action-stats.ts). Statistics are keyed by `(actionId, contextKey)` with bounded storage (`maxActionContexts = 128`, hard cap `512`). Lookups (`getActionValueEstimate`) fall back from exact `(actionId, contextKey)` to the count-weighted action aggregate, and finally to the prior (`value = 0`, `uncertainty = 1`, `confidence = 0`).

### Incremental reward update

```text
r_clamped  = clamp(r_raw, rewardMin, rewardMax)
alpha_eff  = clamp(schedule(baseAlpha, count) * (1 + k_dim * learningRate) * (0.5 + learningCapacity), alphaMin, alphaMax)
tdError    = r_clamped - Q_n(a, c)
delta      = clamp(alpha_eff * tdError, -maxStepDelta, +maxStepDelta)
Q_{n+1}    = clamp(Q_n(a, c) + delta, rewardMin, rewardMax)
```

Supported schedules: `hybrid` (`baseAlpha / (1 + count * alphaDecay)`, default), `constant`, and `sampleAverage` (`1 / (count + 1)`).

### Uncertainty

Online mean and variance use Welford's algorithm over clamped rewards. For `count === 0`, uncertainty is `1`. For `count >= 1`:

```text
u_count    = k / (k + count)
var_norm   = count > 1 ? clamp(variance / ((rewardMax - rewardMin) / 2)^2, 0, 1) : 0
u_base     = clamp(u_count + w_var * (1 - u_count) * var_norm, 0, 1)
u_stale    = 1 - 0.5^(elapsedTicks / stalenessHalfLifeTicks)
uncertainty = clamp(u_base + (1 - u_base) * w_stale * u_stale, minUncertainty, 1)
```

Uncertainty strictly decreases with consistent samples, rises with contradictory/high-variance outcomes and elapsed staleness, and stays within `[minUncertainty, 1]`.

| Parameter | Default | Range / limit |
| --- | --- | --- |
| `maxActionContexts` | `128` | `1..512` |
| `rewardMin` / `rewardMax` | `-1` / `1` | `-10..10` |
| `baseAlpha` / `alphaMin` / `alphaMax` | `0.2` / `0.02` / `0.35` | `0 < alphaMin <= alphaMax <= 1` |
| `alphaDecay` (`hybrid`) | `0.05` | `0..10` |
| `maxStepDelta` | `0.35` | `(0, rewardMax - rewardMin]` |
| `uncertaintyPriorCount` (`k`) | `3` | `(0, 100]` |
| `uncertaintyVarianceWeight` (`w_var`) | `0.35` | `[0, 1]` |
| `uncertaintyStalenessWeight` (`w_stale`) | `0.30` | `[0, 1]` |
| `stalenessHalfLifeTicks` | `300` | `> 0` |
| `minUncertainty` | `0.05` | `[0, 1]` |

## Bounded practice gains

Implemented in [practice-and-drift.ts](../packages/core/src/learning/practice-and-drift.ts). Practice only increases live effective capabilities computed over `baseConfig.capabilities`; fatigue and frustration remain in `TemporaryState`.

```text
rawGain = baseRate * outcomeFactor * intensity * (1 + k_dim * learningRate) * (0.5 + learningCapacity)
          * (1 - effectiveCapability) * (1 - cumulativeGain / maxRunGainPerCapability)
delta   = clamp(rawGain, 0, min(maxStepGain, 1 - effectiveCapability, remainingCapBudget, remainingTotalBudget))
```

| Parameter | Default | Bound |
| --- | --- | --- |
| `baseRate` | `0.008` | `[0, 0.1]` |
| `maxStepGain` | `0.01` | `(0, 0.1]` |
| `maxRunGainPerCapability` | `0.15` | `[0, 0.5]` |
| `maxTotalRunGain` | `0.60` | `[0, 4]` |
| `minIntervalTicks` | `6` | `>= 0` |
| `outcomeFactors` | `success: 1, partial: 0.5, failure: 0.2, neutral: 0.1` | `[0, 1]` |

## Slow evidence-based trait drift and alliances

### Trait drift

Evidence accumulates per catalog trait keyed by distinct `episodeId` (duplicate IDs are ignored). A bounded drift step enters `RuntimeTraitChanges` only when every gate passes:

- `bufferedCount >= minEvidenceCount` (`5`, must be `>= 2`)
- `distinctTickCount >= minDistinctTicks` (`3`, must be `>= 2`)
- `spanTicks >= minSpanTicks` (`60`)
- `abs(netScore) >= driftThreshold` (`1.5`)
- `tick - lastDriftTick >= cooldownTicks` (`120`)
- Per-trait absolute cumulative delta `< maxDeltaPerTraitPerRun` (`0.15`), total run absolute delta `< maxTotalDeltaPerRun` (`0.60`), and drift count `< maxChangesPerRun` (`12`)
- Each applied step magnitude is capped by `maxStepDelta` (`0.02`), and final intensity is clamped to `[0, 1]`.

### Alliances

Social interactions update a bounded counterpart table (`maxRelations = 10` default, hard cap `32`) with bounded trust in `[-1, 1]` (`trustAlpha = 0.2`, `maxTrustStepDelta = 0.25`), hysteresis (`formThreshold = 0.45`, `breakThreshold = 0.15`), `cooldownTicks = 60`, and up to `24` evidence episode IDs. Self-alliances are rejected.

## Validated emergence registry

Declarative definitions live in [content/emergence/registry.json](../content/emergence/registry.json) and are mirrored as `DEFAULT_EMERGENCE_REGISTRY` in [emergence-registry.ts](../packages/core/src/learning/emergence-registry.ts). `validateEmergenceRegistry` rejects unknown/prototype keys, non-finite values, invalid IDs, duplicate traits or rules, missing trait references, `minEpisodeCount < 2`, `minDistinctTicks < 2`, `minDistinctTicks > minEpisodeCount`, `deactivationThreshold >= activationThreshold`, invalid filter ranges, and excessive `stepDelta` (`> 0.25`).

Run-wide limits: `maxEmergentTraitsPerRun = 3`, `maxActivationsPerTraitPerRun = 3`, `maxTotalActivationsPerRun = 6`, `maxTotalIntensityDeltaPerRun = 0.6`, `maxEvidenceRefsPerRule = 32`.

| Rule ID | Trait ID | Matching criteria | Min events / ticks / span | Activation / deactivation | Cooldown | Step / max intensity |
| --- | --- | --- | --- | --- | --- | --- |
| `emerge-pathfinder` | `pathfinder` | `discovery`/`actionOutcome`, `success`, tags `exploration`/`shortcut`/`route` | `5` / `3` / `60` | `2.5` / `1.2` | `120` | `0.08` / `0.32` |
| `emerge-resilient` | `resilient` | `actionOutcome`/`milestone`/`rest`, `success`, tags `recovery`/`setback-recovered`/`comeback` | `5` / `3` / `90` | `2.4` / `1.1` | `150` | `0.08` / `0.32` |
| `emerge-strategist` | `strategist` | `interaction`/`milestone`, `success`, tags `planning`/`puzzle`/`switch` | `5` / `3` / `90` | `2.5` / `1.2` | `150` | `0.08` / `0.32` |
| `emerge-collaborator` | `collaborator` | `social`, `success`/`partial`, tags `cooperative`/`alliance`/`shared-info`, counterpart required | `4` / `3` / `80` (`>= 1` counterpart) | `2.2` / `1.0` | `120` | `0.08` / `0.32` |
| `emerge-lone-wolf` | `lone-wolf` | `actionOutcome`/`social`, `success`/`failure`/`partial`, tags `solo`/`competitive`/`rivalry`/`conflict` | `5` / `3` / `90` | `2.4` / `1.1` | `150` | `0.08` / `0.32` |
| `emerge-cautious` | `cautious` | `setback`/`rest`, any outcome, tags `setback`/`caution`/`rest` | `5` / `3` / `60` | `2.3` / `1.1` | `120` | `0.08` / `0.32` |

Each rule uses deterministic per-episode linear age decay (`max(0, contribution - age * decayPerTick)`) inside `evidenceWindowTicks` so repeated evaluations are idempotent. While `active`, scores inside `[deactivationThreshold, activationThreshold)` remain in the hysteresis band with no transition. Reinforcement requires fresh unconsumed episodes meeting the rule's count, distinct-tick, and span gates. Every transition records qualifying `episodeIds`, `eventSequences`, `distinctTicks`, `spanTicks`, `score`, and `threshold` in provenance and emits `emergenceTransition`.

## Snapshots, events, and restart

- `snapshotAgentLearning(state, temporaryState?, tick?)` returns a deeply frozen detached snapshot exposing `originalTemplate`, `episodicMemory`, `actionStats`, `practice`, `traitChanges`, `traitDrift`, `alliances`, `emergence` (progress, blocked reasons, hysteresis status, cooldowns, and provenance), `effectiveTraits`, and `effectiveDimensions`.
- `drainLearningEvents(state)` drains frozen detached events (`episodeRecorded`, `actionStatsUpdated`, `practiceGainApplied`, `traitDrifted`, `allianceChanged`, `emergenceTransition`, `learningReset`) in monotonic sequence order from a bounded buffer (`maxEventBuffer = 256`, hard cap `512` for learning events and `4096` for episodic memory events).
- `serializeAgentLearning` and `restoreAgentLearning` round-trip JSON state with bounds validation.
- `restartAgentLearning(state, newRunId)` enforces a fresh run ID, clears all learned values, episodic memories, capability gains, alliances, trait drift evidence, emergence state, and evolved traits, emits a single `learningReset` event, and preserves the exact untouched `baseConfig` template.

## Module map

- Episodic memory: [index.ts](../packages/core/src/memory/episodic/index.ts), [types.ts](../packages/core/src/memory/episodic/types.ts), [store.ts](../packages/core/src/memory/episodic/store.ts), [episodic.test.ts](../packages/core/src/memory/episodic/episodic.test.ts)
- Learning & emergence: [index.ts](../packages/core/src/learning/index.ts), [types.ts](../packages/core/src/learning/types.ts), [action-stats.ts](../packages/core/src/learning/action-stats.ts), [practice-and-drift.ts](../packages/core/src/learning/practice-and-drift.ts), [emergence-registry.ts](../packages/core/src/learning/emergence-registry.ts), [emergence-runtime.ts](../packages/core/src/learning/emergence-runtime.ts), [store.ts](../packages/core/src/learning/store.ts), [learning.test.ts](../packages/core/src/learning/learning.test.ts)
- Emergence content: [registry.json](../content/emergence/registry.json)
