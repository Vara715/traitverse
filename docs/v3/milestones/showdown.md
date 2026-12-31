# Classic Trait Showdown & Configurable V3 Setup

The Classic Trait Showdown provides a prominent quick-start entry point on the home screen (`GameHome`), a full workshop (`ShowdownWorkshop`) reachable from quick start, standard setup, and the Create view, and validated V3 rule controls integrated into both the Scenario Library (`SetupRulesPanel`) and the Course Editor (`EditorRulesPanel`).

## Pure Lineup & Fairness

- Six pure-personality characters launch by default: **Ego**, **Discipline**, **Talent**, **Hard Work**, **Obsession**, and **Motivation**.
- Each pure character starts with an equivalent `1`-point trait budget and identical baseline physical capabilities (`EQUAL_DEFAULT_CAPABILITIES`).
- No winner is predetermined by the mode, challenge, or ruleset. Fairness indicators verify equal budgets, equal starting capabilities, unique start slots, and shared luck streams.

## Challenges

Five playable challenges are exposed from `packages/content/src/scenarios/showdown/challenges.ts` (backed by existing validated curated maps):

| Challenge | Mode | Curated Map | Default Seed | Default Tick Limit |
| --- | --- | --- | ---: | ---: |
| Three-Lane Gauntlet | `completionOrder` | `obstacle-course` | `20250106` | `1800` |
| Twin-Plate Gate | `teamObjective` | `coop-gate` | `20250107` | `1500` |
| Resource Scarcity | `lastActive` | `resource-survival` | `20250108` | `2400` |
| Clue Vault | `completionOrder` | `clue-puzzle` | `20250109` | `2100` |
| Open Sandbox | `score` | `custom-sandbox` | `20250110` | Unlimited (`null`) |

## Starting Positions

`packages/content/src/scenarios/showdown/starts.ts` supports three reproducible arrangements:

- `fixed`: preserves roster order across spawn slots.
- `rotate`: shifts assignments by a normalized integer offset (positive, zero, or negative) modulo roster size.
- `random`: applies seeded Fisher-Yates shuffling (`shuffleStartingOrder`) using an unsigned 32-bit seed.

## Mixed, Custom & Additional Characters

- Users can switch between `pure` (six pure personalities), `mixed` (`PRESET_CHARACTERS`), and `custom` rosters (2–10 characters).
- Budget equalization uses `fitShowdownBudget` (handling both positive and negative rounding residuals within `1e-9`), while unrestricted builds allow custom intensity distributions and custom traits.
- `ShowdownWorkshop` supports adding pool characters, creating brand-new custom characters, adding custom traits, and editing per-character trait intensities.

## V3 Controls & Contextual Disclosure

`packages/content/src/scenarios/showdown/v3.ts` converts UI state to schema-validated `V3Options` and reads existing `V3Options` back into editable controls:

- **Luck presets**: `disabled` (strict `{ mode: 'disabled' }` with no extra keys), `low`, `moderate`, `high`, and `custom` (per-kind probabilities, severity, duration ticks, cooldown ticks).
- **Uncertainty channels**: environment variability, perception noise, choice noise, execution failure, and optional individual luck modifiers (filtered to the active roster on build).
- **Learning & evolution pacing**: adaptive learning toggle, learning rate/retention, runtime evolution toggle, pacing (`disabled`, `slow`, `standard`, `accelerated`), minimum evidence, cooldown ticks, and maximum trait delta.
- **Applicable world-object settings**: luck eligibility allowlist (explicit empty list excludes all objects from world luck events) and probabilistic object-specific world actions (filtered to non-`walk`/`wait` actions).

Both `SetupRulesPanel` and `EditorRulesPanel` render `V3RulesControls` behind contextual button-based disclosures (`aria-expanded` / `aria-controls`), keeping a single top-level `<details>`/`<summary>` per panel. In the Course Editor, `updateObjectReferences` updates V3 object references on rename, `validateEditorDraft` checks V3 schema and object/character/trait/action cross-references, and `importEditorDraft` surfaces invalid imported V3 payloads as validation errors instead of dropping them.

## Preserved Flows

Existing mixed-character, custom-trait, capability, scenario library, and procedural generator flows in `QuickStartCard`, `ScenarioBrowser`, and `CreateView` remain accessible and unchanged in default behavior.

## Verification

- `node scripts/v3/install-locked.mjs`
- `node scripts/v3/verify.mjs static`
- `node scripts/v3/verify.mjs browser`
- `pnpm exec vitest run tests/v3/showdown/showdown.test.ts`
