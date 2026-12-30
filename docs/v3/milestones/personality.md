# V3 personality registry, compositional utility, and explanations

All sixteen named traits, behavioral dimensions, contextual weights, compositional interaction rules, normalized utility weights, and decision explanations in Traitverse are **fictional gameplay assumptions** tuned for deterministic, bounded sandbox experiments. They are not psychological measurements, assessments, or models of real human behavior.

## Preserved compatibility boundaries

- `BUILTIN_TRAITS` and `BUILTIN_TRAIT_IDS` in [traits.ts](../../../packages/content/src/characters/traits.ts) stay strictly at the original six built-in definitions matching `content/traits/*.json`, keeping `PRESET_CHARACTERS`, balanced-mode setup, and existing workshop/course tests unchanged.
- `TraitDefinitionSchema` in [traits.ts](../../../packages/schema/src/traits.ts) and the twelve existing behavioral dimensions in [types.ts](../../../packages/core/src/personality/types.ts) remain unchanged and are reused across all sixteen named traits, custom traits, and emergent traits.
- `scoreAction`, `selectAction`, `SWITCH_MARGIN` (`0.025`), and `UtilityFactorsSchema` remain verbatim in [utility.ts](../../../packages/core/src/decision/utility.ts) so V1 replays, decision records, and the Quick Start digest (`d61b1815b472aef60f8d1eade079b44106400e699ceee7f023a90e2c71e92e2b`) stay untouched.
- Authored `CharacterPersonalityConfig`, `RuntimeTraitChanges`, `Capabilities`, and `TemporaryState` remain strictly separated.

## Sixteen-trait registry with reused dimensions

`EXTENDED_TRAITS` adds ten fictional characteristics alongside the six preserved `BUILTIN_TRAITS`. `ALL_TRAITS` and `ALL_TRAIT_IDS` expose all sixteen; `createExtendedTraitCatalog(customTraits)` and `resolveTraitRegistry(options)` build unified frozen catalogs enforcing unique IDs and `LIMITS.traits` (`64`). Every trait carries both positive and negative modifiers summing to `0.0` so no single trait is strictly dominant.

| ID | Tier | Primary (+) dimensions | Trade-off (-) dimensions | Sum |
| --- | --- | --- | --- | --- |
| `ego` | builtin | `competitiveness +0.8`, `riskTolerance +0.5`, `creativity +0.2` | `cooperation -0.6`, `selfControl -0.3`, `learningRate -0.3`, `emotionalStability -0.3` | `0.0` |
| `discipline` | builtin | `planning +0.8`, `selfControl +0.6`, `resourceEfficiency +0.3`, `emotionalStability +0.3` | `creativity -0.6`, `riskTolerance -0.6`, `curiosity -0.5`, `competitiveness -0.3` | `0.0` |
| `talent` | builtin | `learningRate +0.8`, `creativity +0.6`, `adaptability +0.4` | `persistence -0.7`, `resourceEfficiency -0.6`, `selfControl -0.5` | `0.0` |
| `hard-work` | builtin | `persistence +0.8`, `resourceEfficiency +0.5`, `cooperation +0.4`, `planning +0.2` | `adaptability -0.6`, `riskTolerance -0.5`, `creativity -0.4`, `competitiveness -0.4` | `0.0` |
| `obsession` | builtin | `persistence +0.9`, `competitiveness +0.5`, `curiosity +0.4` | `emotionalStability -0.7`, `adaptability -0.6`, `cooperation -0.5` | `0.0` |
| `motivation` | builtin | `curiosity +0.7`, `adaptability +0.5`, `cooperation +0.4`, `emotionalStability +0.2` | `planning -0.7`, `selfControl -0.6`, `resourceEfficiency -0.5` | `0.0` |
| `patience` | extended | `selfControl +0.6`, `emotionalStability +0.5`, `persistence +0.4`, `planning +0.2` | `riskTolerance -0.6`, `competitiveness -0.6`, `adaptability -0.5` | `0.0` |
| `adaptability` | extended | `adaptability +0.9`, `creativity +0.4`, `learningRate +0.4` | `persistence -0.7`, `planning -0.6`, `selfControl -0.4` | `0.0` |
| `ambition` | extended | `competitiveness +0.7`, `planning +0.5`, `persistence +0.3`, `riskTolerance +0.2` | `cooperation -0.6`, `resourceEfficiency -0.6`, `emotionalStability -0.5` | `0.0` |
| `caution` | extended | `selfControl +0.6`, `resourceEfficiency +0.5`, `planning +0.5` | `riskTolerance -0.9`, `curiosity -0.4`, `competitiveness -0.3` | `0.0` |
| `curiosity` | extended | `curiosity +0.9`, `learningRate +0.4`, `creativity +0.4` | `planning -0.6`, `resourceEfficiency -0.6`, `selfControl -0.5` | `0.0` |
| `resilience` | extended | `emotionalStability +0.8`, `persistence +0.6`, `adaptability +0.3` | `riskTolerance -0.6`, `competitiveness -0.6`, `creativity -0.5` | `0.0` |
| `wisdom` | extended | `learningRate +0.6`, `planning +0.5`, `emotionalStability +0.4`, `resourceEfficiency +0.2` | `competitiveness -0.7`, `riskTolerance -0.6`, `creativity -0.4` | `0.0` |
| `charisma` | extended | `cooperation +0.8`, `creativity +0.4`, `adaptability +0.3`, `emotionalStability +0.2` | `competitiveness -0.7`, `resourceEfficiency -0.5`, `persistence -0.5` | `0.0` |
| `impatience` | extended | `competitiveness +0.7`, `riskTolerance +0.6`, `adaptability +0.4` | `selfControl -0.8`, `planning -0.5`, `emotionalStability -0.4` | `0.0` |
| `complacency` | extended | `emotionalStability +0.5`, `cooperation +0.4`, `resourceEfficiency +0.4`, `selfControl +0.3` | `competitiveness -0.5`, `persistence -0.4`, `curiosity -0.4`, `learningRate -0.3` | `0.0` |

### Custom traits, budgets, and modes

Custom traits continue to pass through the exact same `TraitDefinitionSchema` and catalog builder. Existing `createConfiguredLineup` and `createSeededStartingArrangement` in [setup.ts](../../../packages/content/src/characters/setup.ts) accept `baseTraits: ALL_TRAITS` alongside `customTraits` and preserve both `{ mode: 'equal', budget }` (balanced mode) and `{ mode: 'unrestricted' }` (`[0, 1]` per-trait bounds).

## Contextual and compositional interactions

Implemented in [interactions.ts](../../../packages/core/src/personality/interactions.ts) and re-exported from [index.ts](../../../packages/core/src/personality/index.ts):

- **Reused primary action affinities:** `explore -> curiosity`, `navigate -> planning`, `collect -> resourceEfficiency`, `inspect -> learningRate`, `rest -> selfControl`, `wait -> emotionalStability`, `replan -> adaptability`.
- **Contextual modulation:** Secondary weights scale with normalized context signals (`risk`, `urgency`, `novelty`, `socialOpportunity`, `congestion`, `energyDeficit`, `setbackPressure`, `goalProximity`, `uncertainty`, and `socialRole`). Optional `temporaryState` and `explicitDimensionDeltas` shift effective dimensions within `[-maxContextEffect, +maxContextEffect]` (default `0.25`) without mutating base profiles, and opposing shifts are recorded as `contextShiftConflicts`.
- **Compositional rules:** Twelve dimension-based rules (six `synergy`, six `conflict`) capture representative complementary and conflicting combinations (`discipline+hard-work`, `patience+wisdom`, `curiosity+adaptability`, `resilience+hard-work`, `charisma+motivation`, `talent+discipline`, `ambition+caution`, `ego+patience`, `obsession` stability gap, `impatience` overreach, `obsession+adaptability`, `complacency` inertia). Because rules read the shared twelve dimensions, custom and emergent traits participate identically to named traits.
- **Smooth saturation:** Each rule weight is clamped to `[-0.5, 0.5]`, gated by `clampUnit(sign * effectiveDimension)` and a `[0, 1]` context gate. Both `personalityAlignment` and `interactionAlignment` pass through `cap * tanh(rawSum / cap)` (default `cap = 1`), guaranteeing finite, strictly bounded, monotonic contributions with no guaranteed actions.

## Normalized ten-factor utility model

Implemented in [utility.ts](../../../packages/core/src/decision/utility.ts) via `scoreActionNormalized` and `evaluateNormalizedDecision`. Custom weight overrides are validated (finite, non-negative, positive sum) and normalized to sum to `1.0`.

| Factor | Input domain | Default weight | Sign | Contribution bound |
| --- | --- | --- | --- | --- |
| `progress` | `[0, 1]` | `0.24` | `+` | `[0, +0.24]` |
| `personality` | `[-1, 1]` | `0.12` | `±` | `[-0.12, +0.12]` |
| `interactions` | `[-1, 1]` | `0.08` | `±` | `[-0.08, +0.08]` |
| `learnedValue` | `[-1, 1]` | `0.08` | `±` | `[-0.08, +0.08]` |
| `information` | `[0, 1]` | `0.12` | `+` | `[0, +0.12]` |
| `socialValue` | `[-1, 1]` | `0.08` | `±` | `[-0.08, +0.08]` |
| `cost` | `[0, 1]` | `0.08` | `-` | `[-0.08, 0]` |
| `risk` | `[0, 1]` | `0.08` | `-` | `[-0.08, 0]` |
| `repeatedFailure` | `[0, 1]` | `0.06` | `-` | `[-0.06, 0]` |
| `uncertainty` | `[0, 1]` | `0.06` | `-` | `[-0.06, 0]` |

With `minPossible = -0.64` and `maxPossible = +0.72` (`span = 1.36`), candidate utility is:

```text
normalizedUtility = clamp((rawWeightedSum - minPossible) / (maxPossible - minPossible), 0, 1)
utility           = clamp(normalizedUtility + noise, 0, 1)   // |noise| <= 0.008
```

Even maximum combined `personality` and `interactions` shift (`0.20 / 1.36 ≈ 0.147`) cannot guarantee an action against strong `progress`, `information`, `learnedValue`, `socialValue`, `cost`, `risk`, `repeatedFailure`, or `uncertainty` evidence. `toLegacyUtilityFactors` projects a ten-factor score onto the nine-key V1 `UtilityFactorsSchema` for backward-compatible inspection.

## Structured decision explanations

Both `evaluateNormalizedDecision` (for the ten-factor model) and `explainDecisionRecord` (for existing V1 `DecisionRecord`s) return a frozen `StructuredDecisionExplanation` containing:

- `selectedActionId`, `incumbentActionId`, `keptIncumbentByMargin`, `runnerUpActionId`, `selectionMargin`, and `selectionReason`.
- `selected` and ranked `alternatives`, each with `rank`, `utility`, `rawWeightedSum`, `deltaFromSelected`, `factors`, `dominantContributions`, `dominantPositive`, `dominantNegative`, `conflicts` (factor-level, compositional interaction, and context-shift conflicts), optional `personalityDetail`, and `summary`.
- `rejected`: every illegal/infeasible candidate explicitly marked `feasible: false, excluded: true` with its `RejectionReason` and detail; illegal actions are never scored, ranked, or retained as incumbents.
- `fictionalAssumptionNote`: explicit statement that the mechanics are fictional gameplay assumptions.

## Verification

Headless native check (Node 26, no `node_modules` required):

```sh
node --test --test-isolation=none --test-reporter=spec tests/v3/personality/native.spec.mjs
```

Full checks on a provisioned verifier host:

```sh
node node_modules/vitest/vitest.mjs run tests/v3/personality/personality.test.ts packages/content/src/characters/characters.test.ts packages/core/src/simulation/decision-kernel.test.ts packages/core/src/simulation/core.test.ts packages/core/src/simulation/subsystems.test.ts
node node_modules/vitest/vitest.mjs run --config scripts/v3/personality.config.mjs
node node_modules/oxlint/bin/oxlint --react-plugin -D correctness -D typescript/no-explicit-any --deny-warnings packages/content/src/characters/traits.ts packages/core/src/personality packages/core/src/decision/utility.ts tests/v3/personality
node node_modules/typescript/bin/tsc -p tsconfig.tools.json --noEmit
node node_modules/typescript/bin/tsc -p packages/core/tsconfig.json --noEmit --composite false --emitDeclarationOnly false
```
