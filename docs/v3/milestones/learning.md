# Adaptive learning and evolution pacing

These are deterministic game mechanics. The measurements describe this simulation and its fixtures.

## What changed in short runs

On the shipped obstacle course, **18 of 18 agents** acquired a trait in the first 390 ticks under the old rules. With the standard profile, **4 of 18** did. The earliest acquisition moved from tick 61 to tick 360. At 30 ticks per second, that is a change from about 2 seconds to 12 seconds.

[The simulation regression](../../../tests/v3/learning/simulation.test.ts) runs six agents per seed for 390 ticks, with the shipped configuration and no policy override. It compares the unpaced V1 learning state restored at tick zero with a fresh run. The activation counter includes both first acquisitions and reinforcements. These are paired deterministic traces, so the totals describe the sample only.

| Seed | Agents acquiring traits, legacy | Agents acquiring traits, standard | Legacy activations | Standard activations |
| ---: | ---: | ---: | ---: | ---: |
| 0 | 6 | 2 | 30 | 5 |
| 42 | 6 | 1 | 28 | 1 |
| 20261220 | 6 | 1 | 28 | 2 |
| **Total** | **18** | **4** | **86** | **8** |

The [simulation recorder](../../../packages/core/src/simulation/subsystems.ts) labels a non-adaptive walk dispatch with `route` and `solo`, reward 0.2 and salience 0.5. A routine rest receives `recovery` and `caution`, reward 0.3 and salience 0.5. The [registry](../../../content/emergence/registry.json) allowed those repeated labels to qualify for multiple traits after spans as short as 60 ticks. There was no separate elapsed-time gate. A decision every six ticks supplied enough matching events long before the end of the run.

[The isolated reproduction](../../../tests/v3/learning/native.spec.mjs) starts at tick 1 and supplies a successful walk every six ticks. With legacy thresholds, 65 episodes over 390 ticks produce two traits, five activations and 0.4 total intensity gain. Each of the four pacing modes produces **zero** activations over 1,800 ticks of walking alone or resting alone. Other experiences can still qualify on the full course. The recorder also classifies successful non-adaptive exploration as discovery, so those labels do not guarantee a previously unseen object.

## Selecting and checking pacing

New simulations and the public [learning module](../../../packages/core/src/learning/index.ts) default to `standard`. For a headless run, choose the mode before advancing the simulation. The initializer keeps scenario-specific emergence rules and retention limits.

```ts
import { Run } from './packages/core/src/simulation/run'
import { initializeRunLearning } from './packages/core/src/learning/index'

const run = initializeRunLearning(new Run(config, 'run:practice'), 'slow')
run.step()
```

For one agent, use `createAgentLearningState(baseConfig, runId, { config: { evolutionPacing: 'slow' } })` from the public learning module. The strict V1 configuration and command replay formats have no pacing field. Use agent or run subsystem serialization to retain a custom selection. A standard `createSimulation` save reconstructs learning by replaying the recorded inputs.

The following [profile](../../../packages/core/src/evolution/pacing.ts) measurements use a discovery at tick 10 and every 60 ticks thereafter through tick 2,400. Each discovery has reward 0.85, salience 0.8, confidence 1 and the exploration and shortcut tags. Nominal rates scale step sizes. Elapsed time, evidence thresholds, cooldowns and caps also affect the observed result.

| Mode | Nominal rate | Earliest eligible tick | First pathfinder activation | Activations | Final intensity |
| --- | ---: | ---: | ---: | ---: | ---: |
| Disabled | 0× | Never | None | 0 | 0 |
| Slow | 0.5× | 900 | 900 | 3 | 0.12 |
| Standard | 1× | 360 | 370 | 3 | 0.24 |
| Accelerated | 1.5× | 60 | 250 | 3 | 0.32 (cap) |

- Emergence requires qualifying experiences across multiple ticks, sufficient span and decayed score. The standard pathfinder rule needs seven episodes across at least five distinct ticks spanning 180 ticks. Repeated evaluations of one experience cannot supply these observations.
- Standard and accelerated filter routine outcomes below 0.65 salience unless absolute reward reaches 0.25 for actions or 0.35 for rest. Slow uses 0.70, 0.30 and 0.40 respectively. Zero-confidence evidence never qualifies. The filter cannot be disabled in an enabled profile.
- Reinforcement requires fresh evidence with enough remaining score. Deactivation uses the lower hysteresis threshold. Reactivation requires a new qualifying set. The shipped run limits are three emergent traits, six activations and 0.6 cumulative positive intensity.
- Practice uses a separate per-capability interval and diminishing returns. Confirmed movement can improve speed before trait eligibility. Routine dispatches and idle rests do not earn practice. The default caps are 0.15 per capability and 0.6 total. Disabled pacing blocks practice, drift and emergence while retaining learned preferences.

## Decisions and evidence

Both adaptive paths in the [decision kernel](../../../packages/core/src/decision/kernel.ts) pass a context to [getActionValueEstimate](../../../packages/core/src/learning/action-stats.ts). Agent-owned statistics share their agent's strategy memory, so these lookups use `getActionRecommendation`. Its `estimate` describes the underlying preference and `decision` supplies the value and confidence used in scoring. Standalone statistics and context-free heuristic queries retain the original lookup behavior.

Exact experience takes precedence. Sparse contexts can borrow from similar observations. For unseen contexts, related actions in the same family can contribute discounted successful or unsuccessful strategies. Opposing blocked and clear contexts are excluded. A failure temporarily lowers utility without removing feasible actions. The hold expires with simulation ticks, a changed situation or relevant fresh evidence. The kernel retains its feasibility checks, score weights and random draw order.

Use `ingestObservedEvidence` for sightings, contacts and reports. It checks observation time, source, identity, confidence and hop count, deduplicates reports and discounts peer evidence by trust, reliability and hops. Optional episodes contribute confidence-weighted rewards. A peer report cannot earn practice or count as the agent's own successful retry. An observation predating the failure cannot lift its hold. Callers supply observed facts explicitly. The learning module does not inspect hidden world state.

[Simulation tests](../../../tests/v3/learning/simulation.test.ts) check the winning action for a new puzzle after successful and unsuccessful related attempts. They also check that a failure changes inspection to solving and requesting to offering, then a fresh state change makes the original choice win again.

## Retention, continuation and independent runs

| State | Default retention and eviction |
| --- | --- |
| Episodes and learning events | 64 episodes at neutral memory capacity, hard maximum 512. Salience and recency determine eviction with deterministic ties, or use FIFO. Learning events keep the newest 256, maximum 512. |
| Action values | 128 contexts, maximum 512. Evict the least sampled, then oldest, then lexically first key. |
| Strategies | 48 successful, 48 unsuccessful and 96 total including mixed outcomes. Evict by lowest decayed confidence weighted by attempts, then oldest tick and lexical key. Each retains at most 12 evidence IDs and six failure reasons by default. |
| Observations | FIFO windows of 256 deduplication keys and 64 provenance entries, with hard maxima of 1,024 and 256. |
| Trait evidence | Drift retains 256 consumed IDs per trait. Emergence retains 512 per rule by default, removing expired IDs first with lexical ties. A per-rule sequence marker prevents reuse after IDs leave the buffer. |
| Policies | History keeps the newest 128 decisions by default, maximum 512. The registry holds up to 16 policies and evicts the earliest registered optional policy first. The heuristic is reserved. |

`snapshotAgentLearning` separates the original template, temporary state, action preferences and strategy memory, base and effective capabilities, trait drift and emergent traits with provenance. Practice and trait changes leave the authored configuration untouched.

`serializeAgentLearning` and `restoreAgentLearning` retain accumulated changes, pacing, scoped memory, cooldowns and evidence. Missing or null pacing on a V1 learning payload retains legacy behavior even when the new host has standard pacing. The original two-argument direct import from `learning/store.ts` remains a V1 compatibility entry point. Use the public learning module for new agents. A fresh run or `restartAgentLearning` clears learned state, including consumed evidence and failure holds. Restarting a legacy continuation uses standard pacing.

## Optional policy evaluation

[DecisionPolicy](../../../packages/core/src/learning/policies/interface.ts) exposes the offline heuristic and validated tabular Q policies. The default and unknown registry keys resolve to the heuristic, whose `toHook()` returns `undefined`. Unseen states fall back to the heuristic by default. The tabular hook and shared interface use the same bounded decision history and make no inference-time RNG draws.

Training rejects overlap with reserved evaluation seeds. At capacity, the default drops new states. The optional `leastVisitedOldest` policy evicts by visits, last update episode and lexical state key. [The evaluation test](../../../tests/v3/learning/learning.test.ts) trains on 5101 and 5102, holds out 6101 and 6102, and checks equal evaluation budgets and zero inference draws. It tests reproducibility and separation of seeds without assuming a trained policy wins.

## Reproduction

With workspace dependencies available, run the native and simulation regressions from the repository root.

```sh
node --experimental-strip-types --test --test-isolation=none --test-reporter=spec tests/v3/learning/native.spec.mjs
pnpm exec vitest run tests/v3/learning packages/core/src/learning packages/core/src/simulation tests/policy
```
