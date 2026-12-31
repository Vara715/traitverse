# V3 Environment & Multi-Solution Interactions Milestone

## Scope

Extends the headless simulation's world-object and action registries with declarative, validated, deterministic, bounded environment mechanics while preserving full V1/V2/Phase-B parity (`packages/core/src/world/{edits,route,rules}.ts`, `packages/core/src/actions/{registry,execute,puzzle/index}.ts`, and existing simulation code remain untouched).

### Modules added

- **Declarative schemas & import security** — [`packages/schema/src/environment/`](file:///data/traitverse/.hybriddev/worktrees/t_a4e36b0ccc/packages/schema/src/environment/index.ts):
  - `security.ts`: pre-parse scanner rejecting functions, getters/accessors, non-plain prototypes, sparse arrays, circular references, reserved prototype-pollution keys, script/executable keys, and executable text patterns without invoking accessors.
  - `types.ts`: Zod v3 schemas (`ENVIRONMENT_SCHEMA_VERSION = 1`) for items, tools, inventory limits, retention limits, planning budgets, periodic windows, expiry, costs, prerequisites, declarative effects, uncertainty profiles, consequences, reusable object/action templates, and all 12 object mechanic configs (`barrier`, `pickup`, `container`, `exchange`, `temporaryPassage`, `movingObstacle`, `puzzle`, `coopSwitch`, `timedOpportunity`, `constructionSite`, `clue`, `rest`). Note: `ObjectMechanicSchema` keeps raw `z.object(...).strict()` variants inside `z.discriminatedUnion` with per-variant refinements in an outer `.superRefine(...)` for strict Zod 3.25 compatibility.
  - `index.ts`: `validateEnvironmentScenario`, `parseEnvironmentScenario`, `parseObjectTemplate`, `parseActionTemplate`, `instantiateObjectFromTemplate`, and `validateEnvironmentAction` with cross-reference validation, geometry bounds, static solid overlap rejection, puzzle DAG cycle detection, construction support cycle detection, initial inventory slot/weight checks, and dynamic retention bounds.
- **Carryable items & bounded inventory** — [`packages/core/src/inventory/`](file:///data/traitverse/.hybriddev/worktrees/t_a4e36b0ccc/packages/core/src/inventory/index.ts):
  - Slot, weight, stack, durability, and expiry bounds on detached `AgentInventory` drafts.
  - Atomic `applyAtomicInventoryExchange` (removes `giveItems` before adding `receiveItems` so 1-for-1 swaps succeed on full inventories), atomic `transferItemsBetweenInventories`, tool wear & `repairToolInInventory`, `expireInventoryItems`, `auditInventoryInvariants`, and exact mass-conservation auditing (`initial + spawned === inventories + worldPickups/containers + consumed + expired`).
- **Extended world-object registry** — [`packages/core/src/objects/`](file:///data/traitverse/.hybriddev/worktrees/t_a4e36b0ccc/packages/core/src/objects/index.ts):
  - Reusable templates, V1 `WorldObject` projection (`toV1WorldObject`, `projectObjectsToV1`), periodic window evaluator, stateless drift-free `computeMovingObstaclePose`, structural support checks (`areSupportsActive`), distinct-agent matching for `coopSwitch` (`evaluateCoopSwitchOccupancy` supporting `sameTeam` including `null` and `anyTeam`), and deterministic bounded dynamic object retention (`enforceDynamicRetention` with tombstone ring buffer).
- **Extended action registry & builders** — [`packages/core/src/actions/environment/`](file:///data/traitverse/.hybriddev/worktrees/t_a4e36b0ccc/packages/core/src/actions/environment/index.ts):
  - Reusable declarative builders for pickup, key unlock, tool barrier breach (with uncertainty/wear/consequences), exchange, construction, clue inspection, cooperative switch, timed opportunity claim, rest recovery, wait, navigate, reroute, and assistance request.
  - `createEnvironmentActionRegistry` compiles actions in lexical ID order and projects V1 definitions through the existing `createActionRegistry`.
- **World invariants** — [`packages/core/src/world/environment.ts`](file:///data/traitverse/.hybriddev/worktrees/t_a4e36b0ccc/packages/core/src/world/environment.ts):
  - Bounds, circle-vs-rect overlap, static solid overlap, dynamic retention checks, and deterministic `findSafeSeparationPoint` for moving obstacles and closing temporary passages.
- **Runtime, perception, selection, planning & V1 bridge** — [`packages/core/src/environment/`](file:///data/traitverse/.hybriddev/worktrees/t_a4e36b0ccc/packages/core/src/environment/index.ts):
  - `runtime.ts`: `createEnvironmentRuntime`, pure-draft atomic `executeEnvironmentAction` (costs, merged `max` item requirements, tool durability, deterministic seeded `NamedStreams` uncertainty with `success`/`partial`/`failure` outcomes & refund support, consequences, expiry, bounded dynamic drops & eviction ledger accounting, assistance requests, dismantle completion guards), deterministic `stepEnvironmentTick` (moving obstacles with `yield`/`separate`/`block`, temporary passages with `holdOpen`/`evacuate`, coop latch expiry, puzzle idle reset, pickup respawn/expiry, opportunity expiry & missed consequences, inventory expiry, retention enforcement), `auditEnvironmentInvariants`, `serializeEnvironmentState`, and `restoreEnvironmentState`.
  - `perception.ts`: `perceiveEnvironment` wraps existing `perceiveWorld` so range, FOV, and occlusion (walls, moving obstacles, closed passages) strictly gate visible facts; emits structured `EnvironmentPerceptionFact[]` capped at `ENVIRONMENT_LIMITS.perceptionFacts` with synchronized open/solid passage state.
  - `selection.ts`: `evaluateEnvironmentCandidates` evaluates inspection, tools, rerouting, assistance, waiting, recovery, construction, exchange, puzzle, inventory, opportunity, and navigation candidates strictly from perceived facts and three-valued `believedTruth`, with transparent 10-factor utility scoring, structured rejection reasons, lexical tie-breaking, and incumbent switch margin stability.
  - `planner.ts`: `planEnvironmentDecision` wraps existing `uniformCostSearch` with hard caps on depth, expanded nodes, operators, and horizon ticks; models inventory, tool durability, exchanges, multi-solution strategies, temporary passage windows, puzzle DAGs, construction stages & declared dynamic result blueprints, timed opportunities, waiting, and recovery with bounded modular periodic phases.
  - `index.ts`: exports unified API plus `projectScenarioToV1Configuration` (includes inactive placeholders for dynamic construction `resultObject` blueprints so V1 `parseConfiguration` and `createSimulation` run cleanly).

## Declarative V3 Scenario Fixtures

Located in [`packages/content/src/scenarios/v3/`](file:///data/traitverse/.hybriddev/worktrees/t_a4e36b0ccc/packages/content/src/scenarios/v3/index.ts):

| Fixture ID | Key mechanics & solutions |
| --- | --- |
| `multi-solution-vault` | Five distinct valid solutions to `vault_gate`: `key` (keycard), `tool` (prybar with durability wear & uncertainty), `exchange` (tokens → override pass), `construct` (supported bypass bridge), `reroute` (lever → temporary side passage). Includes clue inspection and rest recovery. |
| `barrier-breach-alternate` | Second fixture targeting the same `vault_gate` barrier with three additional solutions: `puzzle` (2-step lock sequence with wrong-order reset), `coop` (dual plates, `anyTeam`, latch), and `timed` (limited-window hatch key opportunity). |
| `coop-switch-bridge` | Two-stage supported bridge construction requiring `pier_north` + `pier_south`, hammer tool, and beams, with dismantle refund and periodic ferry passage using `evacuate` safe exit policy. |
| `moving-obstacle-timing` | Drift-free `pingPong` (`yield`) and `loop` (`separate`) moving obstacles, expiring bonus drop opportunity with missed consequences and eviction grace, and limited-use recovery pod. |
| `puzzle-chain-vault` | 3-step ordered DAG puzzle requiring clue discovery, durable scanner tool, and cipher shard, with wrong-order reset penalty, idle expiry reset, and completion gate/relic reward. |
| `survival-exchange` | Tight 4-slot / 12-weight inventory, perishable cells, respawnable rations, periodic market exchange offers with stock/cooldowns, peer item transfer, bounded dynamic drops, and shelter recovery. |

## Verification

Test suites in [`tests/v3/environment/`](file:///data/traitverse/.hybriddev/worktrees/t_a4e36b0ccc/tests/v3/environment/agency.test.ts):

- `validation.test.ts`: fixture parsing, V1 projection, template instantiation, executable/prototype-pollution/getter/sparse/circular rejection, cross-reference/overlap/cycle/probability/window/retention rejections.
- `mechanics.test.ts`: all 5 + 3 multi-solution executions against `vault_gate`, uncertainty (`success`/`partial`/`failure`), inventory limits & atomic 1-for-1 swaps, tool durability & repair, peer handoff, expiry, bounded dynamic retention & conservation, moving obstacle drift-freedom & yield/separate invariants, two-stage supported construction & dismantle refund, temporary passage evacuation, puzzle wrong-order/idle resets, and state serialization round-trip.
- `agency.test.ts`: occlusion/range/cap perception checks, action selection covering inspection/tools/rerouting/assistance/waiting/recovery + incumbent margin, bounded planning across `key`, `tool`, `exchange`, `construct`, `reroute`, `puzzle`, `timed`, and multi-step puzzle chains plus node/operator budget caps, and deterministic V1 `createSimulation` runs on projected fixtures.

### Checks executed in this worktree

- `node scripts/v3/verify.mjs static` — passed (exit 0):
  - `pnpm lint`: 0 warnings, 0 errors (482 files, 128 rules).
  - `pnpm typecheck` (`tsc -b`): exit 0 (after aligning exported schema types in `packages/schema/src/environment/types.ts` with `Immutable<...>` to match `deepFreeze`, and switching `tests/v3/environment/validation.test.ts` from package subpath imports to relative imports matching `tsconfig.tools.json` and other `tests/v3/**` suites).
  - `pnpm exec tsc --noEmit --skipLibCheck --strict --exactOptionalPropertyTypes --target ES2022 --module ESNext --moduleResolution Bundler scripts/v3/browser.config.ts`: exit 0.
- `pnpm exec vitest run tests/v3/environment --maxWorkers=1 --minWorkers=1` — passed (3/3 test files, 15/15 tests, 2.88s).
- `node scripts/v3/verify.mjs unit` (started prior to the `validation.test.ts` import fix) — `pnpm build` exit 0, `scripts/v3/check-bundle.mjs /` checked 7 production assets (exit 0), 67/67 other test files (532/532 tests) passed; the sole failure was the pre-edit `validation.test.ts` import, which passed in the targeted re-run above.
- Earlier in-worktree native checks: `node scripts/v3/verify.mjs contracts-native` (4/4) and `node scripts/v3/verify.mjs native` (20/20).

### Pending host verifier checks

- Re-run `node scripts/v3/verify.mjs unit` cleanly on the final tree (only type-only `Immutable<...>` annotations and `validation.test.ts` import paths changed after the concurrent unit run).
- `node scripts/v3/verify.mjs baseline` (or relevant regression suites) if full browser/benchmark gates are required.
