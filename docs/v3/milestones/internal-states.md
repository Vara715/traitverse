# V3 transient internal states · 2026-12-30

All seven internal states in Traitverse are **fictional game mechanics** for deterministic, readable, repeatable simulation experiments. They are not psychological measurements or models of real human behavior.

## Scope & module map

Implemented exclusively inside the allowed workstream paths (no modifications to shared barrels, schemas, or `Run` orchestration):

- [types.ts](../../../packages/core/src/internal-states/types.ts) — State keys, documented range specifications, event unions, config, signal, decision, report, and serialized contracts.
- [config.ts](../../../packages/core/src/internal-states/config.ts) — Validation, defaults, immutable dimension normalization, and bounded personality sensitivity multipliers.
- [transitions.ts](../../../packages/core/src/internal-states/transitions.ts) — Pure exponential decay, deadline proximity, event validation, burst damping, soft floors/ceilings, and uniform step bounds.
- [signals.ts](../../../packages/core/src/internal-states/signals.ts) — Hysteresis band classification, cooldown-gated signal emission, monotonic sequencing, and `@traitverse/schema` V3 `FeatureChange` projection.
- [decision.ts](../../../packages/core/src/internal-states/decision.ts) — Bounded contextual utility contributions across all seven `ActionKind` primitives, deterministic candidate ranking, and 12-dimension context delta projection.
- [runtime.ts](../../../packages/core/src/internal-states/runtime.ts) — Immutable per-run/per-agent runtime creation, reset, decay/event application, signal draining, `TemporaryState`/`TransientState` bridges, reporting, and strict canonical serialization/restoration.
- [index.ts](../../../packages/core/src/internal-states/index.ts) — Module barrel (`@traitverse/core/internal-states/index`).
- Tests: [native.spec.mjs](../../../tests/v3/internal-states/native.spec.mjs) (dependency-free Node suite) and [internal-states.test.ts](../../../tests/v3/internal-states/internal-states.test.ts) (Vitest + strict TypeScript integration suite).

## Seven states & documented ranges

Every state is finite, `-0`-normalized, and strictly bounded within `[0, 1]`.

| State | Range | Baseline | Polarity | Primary drivers |
| --- | --- | --- | --- | --- |
| `confidence` | `[0, 1]` | `0.5` | positive | Successes, milestones, discoveries, failures, recovery |
| `morale` | `[0, 1]` | `0.5` | positive | Successes, cooperation, discoveries, failures, inactivity, social support |
| `frustration` | `[0, 1]` | `0` | strain | Failures, passive inactivity (capped at `0.45`), decay, recovery, replan |
| `focus` | `[0, 1]` | `0.5` | positive | Discoveries, deadlines, recovery, failures, passive inactivity |
| `mentalFatigue` | `[0, 1]` | `0` | strain | Sustained failures, high deadline pressure, discovery load, rest/relief |
| `perceivedUrgency` | `[0, 1]` | `0` | strain | Active deadline proximity (`remainingTicks / horizon`), expiry, cancellation |
| `goalCommitment` | `[0, 1]` | `0.5` | positive | Milestones, discoveries, deadlines, recovery, failures, inactivity |

`mentalFatigue` is kept distinct from physical `energy`: `fromTemporaryState` defaults `mentalFatigue` and `perceivedUrgency` to `0` unless explicitly supplied, while `toTemporaryState` / `toTransientState` bridge the overlapping fields (`confidence`, `morale`, `frustration`, `focus`, `goalCommitment -> commitment`).

## Attributable event inputs

Every transition requires an `eventId` (`1..128` chars), monotonic non-negative integer `tick`, and `source` (`self | observation | objective | social | timer`), with optional `actionId`, `subjectId`, `eventSequence`, and inert `detail`.

| Event `kind` | Key fields | Duplicate / order guards |
| --- | --- | --- |
| `success` | `magnitude` (`[0, 1]`), optional `isMilestone`, `isCooperative` | Idempotent `eventId` ring buffer (`maxRecentEventIds`, default `64`, cap `256`) |
| `discovery` | `magnitude` (`[0, 1]`), optional `novelty` (`[0, 1]`) | Rejects `tick < lastUpdateTick`, non-finite values, out-of-range inputs |
| `failure` | `magnitude` (`[0, 1]`), optional `reason` | Auto-decays elapsed ticks first when `tick > lastUpdateTick` |
| `inactivity` | `elapsedTicks` (`1..10_000`), optional `intentional` | Passive friction caps `frustration` at `0.45`; intentional pacing relieves strain |
| `deadline` | `remainingTicks` (`>= 0`), optional `totalWindowTicks`, `cleared` | Escalates smoothly while approaching `targetTick`; decays after expiry or clear |
| `recovery` | `recoveryKind` (`rest | relief | replan | socialSupport`), `magnitude` | Guaranteed minimum effectiveness floor prevents permanent post-setback lockout |

## Personality sensitivity (immutable config)

`resolvePersonalitySensitivity(dimensions, scale)` reads a frozen copy of the 12 `@traitverse/schema` dimensions (`[-1, 1]`) and produces strictly positive bounded multipliers (`[0.55, 1.45]`). At `NEUTRAL_DIMENSIONS`, every multiplier is exactly `1`. Authored `CharacterPersonalityConfig` and caller-supplied `DimensionVector` objects are never mutated.

- `emotionalStability`, `selfControl`, `persistence`, `riskTolerance`, `competitiveness` shape setback impact, frustration gain/decay, commitment resilience, and deadline sensitivity.
- `curiosity`, `creativity`, `adaptability`, `learningRate` shape discovery gains and replan relief.
- `resourceEfficiency`, `selfControl`, `emotionalStability` shape mental fatigue buildup and rest/relief recovery.
- `cooperation`, `emotionalStability` shape `socialSupport` recovery and cooperative success morale.
- `planning`, `selfControl`, `emotionalStability` shape focus retention and deadline pacing.

## Bounded decay, cooldowns & anti-feedback safeguards

1. **Uniform per-event step cap**: every event delta is clamped to `[-maxStepDelta, +maxStepDelta]` (default `0.18`, max `0.5`).
2. **Exact exponential decay**: `relaxToward` uses `1 - 0.5^(elapsed / halfLife)` toward baseline (or active deadline target), preserving semigroup composition (`decay(a)` then `decay(b)` equals `decay(a + b)`).
3. **Failure burst damping**: repeated failures within `failureBurstWindowTicks` (default `18`) attenuate progressively via `max(failureMinMultiplier, 1 / (1 + count * step))` (default floor `0.25`), with additional `0.75×` damping when `frustration >= 0.72` or `mentalFatigue >= 0.72`.
4. **Soft floors and organic caps**: organic erosion tapers smoothly near `confidence >= 0.08`, `morale >= 0.08`, `focus >= 0.10`, `goalCommitment >= 0.12`; organic strain tapers below `frustration <= 0.94`, `mentalFatigue <= 0.94`, and inactivity frustration `<= 0.45`.
5. **Guaranteed recovery & cooldown**: first recovery executes with at least `recoveryMinEffectiveness` (`0.5`) even at extreme strain, decrements failure streak/burst pressure, and engages `recoveryCooldownTicks` (`6`). Immediate spam inside cooldown is attenuated (`cooldownAttenuated: true`) rather than permitting single-tick full resets.
6. **Zero self-amplification**: decision contributions and personality context projections are pure read-only outputs that never feed back into state mutation.

## Contextual decision contributions & signals

- `computeInternalStateDecisionContribution` evaluates bounded adjustments (`[-maxDecisionContribution, +maxDecisionContribution]`, default `0.2`) across `'explore' | 'navigate' | 'inspect' | 'collect' | 'rest' | 'wait' | 'replan'` using centered deviations so `DEFAULT_INTERNAL_STATE_VALUES` yields exact `0` on every term.
- `deriveInternalStateContextDeltas` maps all seven states into bounded `[-0.25, +0.25]` shifts across the 12 personality dimensions (exact `0` at default values), directly consumable as `ContextEffects['explicit']`.
- Signal kinds: `stateShift`, `thresholdCrossed`, `thresholdCleared`, `recoveryStarted`, `setbackStreak`, `deadlineEscalation`, `cooldownActivated`, `stateReset`.
- Band hysteresis (`lowEnter`/`lowExit`, `elevatedEnter`/`elevatedExit`, `highEnter`/`highExit`) prevents flicker near boundaries; routine `stateShift` signals respect `signalCooldownTicks` (`6`), while structural crossings emit immediately.
- `signalHistory` and `pendingSignals` are bounded FIFO buffers (default `64`, cap `256`) with strictly monotonic `sequence` numbers.
- `toFeatureStateChange` projects `confidence`, `morale`, `frustration`, `focus`, and `goalCommitment -> commitment` onto `@traitverse/schema`'s V3 `FeatureChange` (`stateChanged`); `mentalFatigue` and `perceivedUrgency` remain core/report-level until a wire version bump authorizes extending `TransientStateSchema`.

## Reset, serialization & Lead integration

- `createInternalStateRuntime` allocates completely isolated frozen state with zero module-level mutable state.
- `resetInternalStateRuntime(runtime, newRunId, options?)` enforces a fresh `runId` and clears values, bands, cooldowns, deadlines, streaks, deduplication IDs, stats, and signals (optionally emitting `stateReset` signals when `emitResetSignal: true`).
- `serializeInternalStates` emits canonical plain JSON-safe objects covering all values, bands, config, dimensions, cooldowns (including pruned `signalReadyAtTick` keys), deadline, streaks, stats, `recentEventIds`, `signalSequence`, `signalHistory`, and `pendingSignals`.
- `restoreInternalStates` strictly validates exact keys (including `config` sub-objects), ID patterns, key allowlists for `signalReadyAtTick`, bounds, monotonic signal sequences, `min <= value <= max`, and `peak >= current`, detaching completely from caller input and preserving subsequent transitions, cooldowns, duplicate suppression, and signal sequences.

### Suggested Lead wiring (outside this workstream's write scope)

1. Export `@traitverse/core/internal-states/index` from `packages/core/src/index.ts` if desired alongside `explainDecision`.
2. Attach one `InternalStateRuntime` per actor in `Run` / `spawn`, reset on `createSimulation.reset(newRunId)`, and serialize/restore alongside `streams` when enabling full save continuation (preserving V1 default digests when `runtime.v3.experiments.transientStates` is false).
3. Feed observed action outcomes, discoveries, rejections/stalls, idle ticks, scenario deadlines, and rest/replan/social recovery events at the existing `decay` / `outcomes` / `objectives` phases, calling `computeInternalStateDecisionContribution` inside `scoreAction` / `decide` when enabled.
4. Surface `buildInternalStateReport` and `drainInternalStateSignals` in worker telemetry / `RunStory` and project compatible changes via `toFeatureStateChange`.

## Verification

Dependency-free Node `v26.14.0` run (executed in this checkout, where `node_modules` is absent):

```sh
node --experimental-strip-types --test --test-isolation=none --test-reporter=spec tests/v3/internal-states/native.spec.mjs tests/v3/contracts/native.spec.mjs
```

Pending on provisioned verifier host (with `node_modules` installed):

```sh
node scripts/v3/verify.mjs targeted tests/v3/internal-states/internal-states.test.ts
node scripts/v3/verify.mjs static
```
