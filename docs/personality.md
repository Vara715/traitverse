# Personality model, traits, and starting setup

All traits, behavioral dimensions, capabilities, temporary states, calibration constants, and numeric bounds in Traitverse are **fictional game mechanics** tuned for readable, repeatable sandbox experiments. They are not psychological measurements, personality assessments, or models of real human behavior.

## Separate types and responsibilities

Core keeps authored configuration, in-run drift, execution limits, volatile state, and derived behavior strictly distinct via separate discriminated `kind` tags and immutable records in [types.ts](../packages/core/src/personality/types.ts).

| Type (`kind`) | Role | Reset behavior |
| --- | --- | --- |
| `CharacterPersonalityConfig` (`personalityConfig`) | Authored `CharacterTemplate`, unified `TraitDefinition` catalog, starting `Capabilities`, `TraitBudgetMode`, and `PersonalityCalibration`. | Reused unchanged; never mutated. |
| `RuntimeTraitChanges` (`runtimeTraitChanges`) | Accumulated intensity deltas (including emergent traits from the same catalog), bounded history (`256` entries), and total `appliedCount`. | Discarded via `createEmptyRuntimeTraitChanges()`. |
| `Capabilities` (`capabilities`) | Eight execution limits (`moveSpeed`, `maxEnergy`, `perceptionRange`, `puzzleProficiency`, `interactionSkill`, `planningCapacity`, `learningCapacity`, `memoryCapacity`) in `[0, 1]`. | Restored from `config.capabilities`. |
| `TemporaryState` (`temporaryState`) | Six dynamic variables (`energy`, `morale`, `focus`, `frustration`, `confidence`, `commitment`) in `[0, 1]`. | Restored to default or scenario start values. |
| `EffectiveDimensions` (`effectiveDimensions`) | Derived `[-1, 1]` values and per-dimension breakdowns across the twelve `@traitverse/schema` dimensions. | Recomputed deterministically. |

The four rule-language stats (`energy`, `morale`, `focus`, `confidence`) match `@traitverse/schema`'s `StatSchema` and bridge through `extractSchemaStats` and `applySchemaStatEffect` in [state.ts](../packages/core/src/personality/state.ts). `frustration` and `commitment` remain separate core temporary state fields and never merge into capabilities or dimensions.

## Normalized intensity-weighted dimension formula

Each trait contributes its intensity times its signed modifier for dimension `d`. An omitted modifier contributes zero. Its trait still counts toward total intensity. The core computes each of the twelve dimensions independently. [Formula implementation](../packages/core/src/personality/formula.ts)

```text
totalIntensity = sum(intensity[i])
traitDelta[d]  = sum(intensity[i] * modifier[i,d]) / max(1, totalIntensity)
dimension[d]   = clamp(baseline[d] + traitDelta[d], -1, 1)
context[d]     = clamp(stateEffect[d] + explicitEffect[d], -maxContextEffect, maxContextEffect)
effective[d]   = clamp(dimension[d] + context[d], -1, 1)
```

With zero intensity the denominator is one and the trait contribution is zero. For example, a single trait with intensity `0.4`, planning modifier `-0.75`, and a zero planning baseline yields `-0.3` before context. A second trait of intensity `0.8` with no planning modifier changes the result to `-0.3 / 1.2 = -0.25`.

Authored configuration validates intensities in `[0, 1]` and modifiers in `[-1, 1]`. The direct evaluation helper clamps finite numeric inputs to those ranges. Runtime drift also clamps each resulting intensity to `[0, 1]`. The baseline, trait contribution, bounded context change and final value are available in the dimension breakdown.

## Fictional calibration constants and bounds

| Parameter | Default | Allowed range | Purpose in the game |
| --- | --- | --- | --- |
| `baseline` | `0` | `[-1, 1]` | Shared starting value for the dimensions. |
| `dimensionBaselines` | Empty | Each value in `[-1, 1]` | Optional per-dimension overrides for the shared baseline. |
| `maxContextEffect` | `0.25` | `[0, 0.5]` | Maximum absolute shift from combined temporary state and explicit context on a dimension. |
| `DEFAULT_CAPABILITY_VALUE` | `0.5` | `[0, 1]` | Equal starting capability baseline for fair experiments. |
| `DEFAULT_TRAIT_BUDGET` | `3` | `[0, 64]` | Equal total intensity shared across the six preset characters. |
| `BUDGET_EPSILON` | `1e-9` | constant | Floating-point tolerance when verifying equal budgets. |
| `MAX_RUNTIME_CHANGE_HISTORY` | `256` | constant | Cap on retained drift log entries while net `intensityDeltas` stay exact. |

Default `TemporaryState` starts at `energy: 1`, `morale: 0.5`, `focus: 0.5`, `frustration: 0`, `confidence: 0.5`, `commitment: 0.5`. At those defaults, `deriveStateContextDeltas` returns exactly `0` on every dimension. Each coefficient is a fictional tuning weight using `fatigue = 1 - energy`, `frustration`, and centered shifts (`value - 0.5`) for `morale`, `focus`, `confidence`, and `commitment`; every dimension's derived shift is clamped to `[-maxContextEffect, +maxContextEffect]`.

## Built-in traits with tradeoffs

Standalone declarative definitions live in `content/traits/*.json` and are mirrored as `TraitDefinitionSchema`-parsed constants in [traits.ts](../packages/content/src/characters/traits.ts). Every built-in trait includes both positive and negative modifiers summing to `0.0`, and across the six traits every dimension has both positive and negative coverage.

| ID | Name | Positive modifiers | Negative modifiers |
| --- | --- | --- | --- |
| `ego` | Ego | `competitiveness +0.8`, `riskTolerance +0.5`, `creativity +0.2` | `cooperation -0.6`, `selfControl -0.3`, `learningRate -0.3`, `emotionalStability -0.3` |
| `discipline` | Discipline | `planning +0.8`, `selfControl +0.6`, `resourceEfficiency +0.3`, `emotionalStability +0.3` | `creativity -0.6`, `riskTolerance -0.6`, `curiosity -0.5`, `competitiveness -0.3` |
| `talent` | Talent | `learningRate +0.8`, `creativity +0.6`, `adaptability +0.4` | `persistence -0.7`, `resourceEfficiency -0.6`, `selfControl -0.5` |
| `hard-work` | Hard Work | `persistence +0.8`, `resourceEfficiency +0.5`, `cooperation +0.4`, `planning +0.2` | `adaptability -0.6`, `riskTolerance -0.5`, `creativity -0.4`, `competitiveness -0.4` |
| `obsession` | Obsession | `persistence +0.9`, `competitiveness +0.5`, `curiosity +0.4` | `emotionalStability -0.7`, `adaptability -0.6`, `cooperation -0.5` |
| `motivation` | Motivation | `curiosity +0.7`, `adaptability +0.5`, `cooperation +0.4`, `emotionalStability +0.2` | `planning -0.7`, `selfControl -0.6`, `resourceEfficiency -0.5` |

## Preset characters

Six validated, deeply frozen `CharacterTemplate` records live in [presets.ts](../packages/content/src/characters/presets.ts). Each sums to `DEFAULT_TRAIT_BUDGET = 3.0` with all intensities in `[0, 1]`. Dividing the 12-point ratios in [profiles.ts](../apps/web/src/profiles.ts) by `4` aligns `mara` with `Balanced` (`2:2:2:2:2:2`) and `taro` with `Focused` (`1:4:1:3:1:2`).

| ID | Name | Color | Ego | Discipline | Talent | Hard Work | Obsession | Motivation | Total |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `mara` | Mara | `#0072b2` | `0.50` | `0.50` | `0.50` | `0.50` | `0.50` | `0.50` | `3.0` |
| `taro` | Taro | `#009e73` | `0.25` | `1.00` | `0.25` | `0.75` | `0.25` | `0.50` | `3.0` |
| `juno` | Juno | `#d55e00` | `0.90` | `0.20` | `0.50` | `0.20` | `0.70` | `0.50` | `3.0` |
| `bram` | Bram | `#cc79a7` | `0.20` | `0.60` | `0.20` | `1.00` | `0.40` | `0.60` | `3.0` |
| `lina` | Lina | `#56b4e9` | `0.40` | `0.25` | `1.00` | `0.20` | `0.35` | `0.80` | `3.0` |
| `noor` | Noor | `#e69f00` | `0.35` | `0.30` | `0.45` | `0.55` | `1.00` | `0.35` | `3.0` |

## Custom traits, budgets, alternatives, and seeded arrangements

Implemented in [traits.ts](../packages/content/src/characters/traits.ts) and [setup.ts](../packages/content/src/characters/setup.ts):

- **Custom traits (same model).** `createTraitCatalog(customTraits)` validates custom and built-in traits through the identical `TraitDefinitionSchema`, enforces unique IDs and `LIMITS.traits` (`64`), and returns a frozen catalog accepted by both content setup and core evaluation.
- **Equal budgets vs unrestricted bounds.** `TraitBudgetMode` supports `{ mode: 'equal', budget }` (every character's trait total matches `budget` within `1e-9`) and `{ mode: 'unrestricted' }` (arbitrary total intensity while every individual intensity remains in the inclusive range `[0, 1]`).
- **Equal default capabilities vs configured alternatives.** `CapabilityConfig` supports `{ mode: 'equal', shared? }` (all agents share identical values, defaulting to `0.5` across all eight fields) and `{ mode: 'configured', shared?, perCharacter? }` (validated per-character alternatives in `[0, 1]`).
- **Seeded starting arrangements.** `createSeededStartingArrangement` uses a pure ES2022 Mulberry32 PRNG keyed by an unsigned 32-bit seed (`SeedSchema`) with no `Math.random()`. It deterministically shuffles starting order/slot assignments, optionally generates bounded trait mixes via capped-simplex allocation (`equal`) or uniform `[0, 1]` sampling (`unrestricted`), and validates optional `startPositions` within `LIMITS.worldExtent`.

## Module map

- Core personality API: [index.ts](../packages/core/src/personality/index.ts), [types.ts](../packages/core/src/personality/types.ts), [state.ts](../packages/core/src/personality/state.ts), [config.ts](../packages/core/src/personality/config.ts), [formula.ts](../packages/core/src/personality/formula.ts), [personality.test.ts](../packages/core/src/personality/personality.test.ts)
- Content catalog & setup API: [index.ts](../packages/content/src/characters/index.ts), [traits.ts](../packages/content/src/characters/traits.ts), [presets.ts](../packages/content/src/characters/presets.ts), [setup.ts](../packages/content/src/characters/setup.ts), [characters.test.ts](../packages/content/src/characters/characters.test.ts)
- Standalone trait JSON files: `content/traits/{ego,discipline,talent,hard-work,obsession,motivation}.json`
