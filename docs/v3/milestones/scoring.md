# V3 scoring, elimination and standings audit · 2026-12-30

## Authority and data flow

The [architecture](../../ARCHITECTURE.md) assigns the simulation to `packages/core`. The [content contract](../../content-schema.md) defines V1 crossings, terminal events and snapshot statuses. The [full-product acceptance matrix](../../acceptance/full-product.md) identifies cooperative and survival scenarios as the integration checks. The executable point values, predicates, aggregation and end conditions live in [curatedCatalog.ts](../../../packages/content/src/catalog/curatedCatalog.ts), [extendedScenarios.ts](../../../packages/content/src/catalog/extendedScenarios.ts) and [extensions.ts](../../../packages/content/src/catalog/extensions.ts).

| Owner | Responsibility |
| --- | --- |
| `packages/core/src/simulation/{run,objectives}.ts` | Convert template IDs to agent IDs. Evaluate the full roster once per tick when a runtime ruleset exists. Apply zone effects, publish first qualifying crossings and end the V1 run once. Legacy maps use the swept per-actor path. |
| `packages/core/src/interactions/evaluator.ts` | Evaluate passive zones in descending priority and then lexical rule ID order. Commit effects atomically and return ordered transitions. |
| `packages/core/src/objectives/{evaluator,types,validation}.ts` | Evaluate eligibility, predicates, stages, points, team requirements, recovery and end conditions. Supply the same requirements and tie policies to ranking derivation. |
| `packages/core/src/objectives/{rankings,longDuration}.ts` | Fold the ordered log and roster into individual and team rows. Preserve the score and progress information needed for ranking across recovery intervals. |
| `packages/core/src/simulation/{execution,subsystems}.ts` | Use objective status for action checks, switch occupancy and active message recipients. Expose the report through telemetry. |
| `packages/core/src/simulation/replay.ts` | Rebuild from the initial configuration and commands, verify checkpoints and regenerate telemetry. V1 checkpoint checksums alone cannot verify team results or points. |
| `apps/web/src/app/ModeStandings.tsx` | Check report compatibility, resolve names and render the supplied rows in order. The results podium reads the same report and uses squads for team-objective mode. |
| `packages/analytics/src/record.ts` | Derive V1 completion order from first crossing ticks and snapshot finishes, preserving competition ties. This projection has no team or score fields. |

## Outcome contract

| Case | Expected behavior |
| --- | --- |
| Completion | First qualifying finish tick wins. Equal ticks share rank. Active and DNF rows in completion order have no place or tie marker. |
| Score and progress | Rank on total points or peak progress, including incomplete rows. Respect `earlierLastScoreTick`, `higherProgress` and `earlierTick` for individuals and squads. A later crossing cannot replace the first tick at peak progress. |
| Ties | Competition gives 1, 1, 3 and dense gives 1, 1, 2. Lexical IDs stabilize display within a tie. |
| Incomplete | Live actors show `active` and `inProgress`. A stop, limit or another participant triggering completion turns unfinished active actors into DNFs with `manualStop`, `timeLimit` or `runEnded`. Completed finishes remain intact. |
| Elimination | The report keeps `eliminated` and the first loss tick until recovery. V1 has only active, finished and DNF. An eliminated actor remains active in a live V1 snapshot and becomes DNF on termination unless recovered. It cannot act or finish while out. |
| Last active | Survivors precede eliminated actors. Later losses rank higher and simultaneous losses tie. A zero-survivor draw leaves individuals unplaced. Under `latestEliminated`, the final loss group shares first. Fully eliminated squads compare their last loss tick, including equal losses across different squad sizes. |
| Teams | Each qualifying member earns the objective points. The first successful aggregation also pays the configured points once to each member. Team score sums member totals. Required team objectives govern team completion. Otherwise all members finishing qualifies the squad, and a successful last-active survivor can finish a squad with eliminated members. |

## Reproductions and corrections

The [scoring integration tests](../../../tests/v3/scoring/scoring.test.ts), [objective tests](../../../packages/core/src/objectives/objectives.test.ts) and [standings tests](../../../apps/web/src/app/ModeStandings.test.ts) cover these cases.

- **Required team checkpoints.** A goal reached before a second required `allMembers` checkpoint froze all six participants on tick 1. Each member must contribute to every required all-member gate before finishing. In the two-tick regression, both squads finish at tick 2 with 660 points each. Worker replay, snapshot finishes, the results podium and standings agree. Quorum and any-member rules retain collective eligibility.
- **Zone order.** Processing eliminations and recoveries in separate batches lost a lower-priority hazard after a rescue. The simulation now passes ordered zone transitions to the evaluator. After one recovery each, all six participants are eliminated again at tick 2. The draw has no individual winner, no survival award and six V1 DNFs.
- **Compaction.** Folding across a recovery that preserved values changed a later ranking override from 5 points and 30% progress to 265 points and 0%. Rollups now separate valid recovery intervals even when event flags preserve both values. With preservation enabled the same log yields 265 points and 80%. Stray recovery events do not reset scores. Structural events can exceed the compaction target.
- **Report compatibility.** Empty and partial rosters passed a check that only examined the supplied rows. The adapter requires every configured participant exactly once, the configured mode and tie policy, and matching team definitions and assignments. It rejects rulesetless configurations, clamps displayed progress and renders an unplaced rank as a dash.
- **Same-tick scoring.** Declaring the 60-point finish before the 40-point pickup used to omit the pickup. Evaluate the full tick before marking finishes. Both declaration orders give 100 per participant and 300 per squad.
- **Survival awards.** The stage-free `last_active` objective was skipped. A qualifying survivor now receives the declared 100 points at successful last-active completion after recovery blocking, without a fabricated crossing. Recovery respects the tighter zone and policy windows and the longer cooldown.
- **Completion timing.** Required individual milestones can finish score and progress participants. A terminal objective cannot emit a premature crossing while required work remains. Optional sandbox team objectives award points without finishing the squad. A team reaching 100% through aggregation uses its completion tick for progress ties.
- **Lifecycle and validation.** Initialize telemetry with the run ID even before the first event. Finalize a shorter scenario limit in the objective log as well as the snapshot. The schema requires matching limits, so a separate unparsed fixture exercises the defensive path. Duplicate eliminations preserve the original tick. Invalid numeric payloads and events after termination fail validation.

## Preserved behavior and boundaries

- Canonical Quick Start without runtime rules still ends at tick 390 with 279 events and history SHA-256 `d61b1815b472aef60f8d1eade079b44106400e699ceee7f023a90e2c71e92e2b`. Legacy maps without a `finish` ID finish on the first satisfied objective.
- The curated cooperative run still gives Cobalt 750 points at tick 205 and Amber 750 at tick 280. A stopped cooperative run preserves two tied finishers and four unplaced DNFs through replay and analytics. V1 alliances remain independent of squad assignments.
- The curated resource competition still gives five participants 230 points and the earlier finisher 180. Global `objectActive` predicates apply to every eligible actor. The schema has no predicate identifying who changed an object.
- Standalone `recoverWhen` changes eligibility. Restoring energy requires a zone effect. Runtime predicates sample end-of-tick positions, while the legacy course also checks swept contacts.
- The worker forces telemetry at start, restore, every sixth tick and termination, with dialogue changes able to trigger interim updates. The standings adapter receives no active run ID from the shell, so it cannot distinguish rematches with identical configurations.

## Verification

With existing dependencies, 227 tests passed across 30 files, including all 18 scoring integration cases, seven-mode acceptance, first-course integration and seeded runs. Scoped lint and no-emit TypeScript checks passed. No install, build or browser check ran.

```sh
node node_modules/vitest/vitest.mjs run --no-cache --configLoader runner --maxWorkers=3 packages/core packages/schema packages/content packages/analytics apps/web/src/app/ModeStandings.test.ts apps/web/src/arena/deriveViewModel.test.ts apps/web/src/simulation-client/client.test.ts tests/v3/scoring/scoring.test.ts tests/acceptance/full-product.test.ts tests/integration/first-course/course.test.ts tests/acceptance/runs.test.ts
node node_modules/oxlint/bin/oxlint --react-plugin -D correctness -D typescript/no-explicit-any --deny-warnings packages/core/src/objectives packages/core/src/simulation apps/web/src/app/ModeStandings.tsx apps/web/src/app/ModeStandings.test.ts tests/v3/scoring
node node_modules/typescript/bin/tsc -p tsconfig.tools.json --noEmit
node node_modules/typescript/bin/tsc -p apps/web/tsconfig.json --noEmit
node node_modules/typescript/bin/tsc -p packages/core/tsconfig.json --noEmit --composite false --emitDeclarationOnly false
```

`node scripts/v3/verify.mjs scoring` exits 2 before running any tests. The runner has no scoring profile and is outside the write scope. The supported focused invocation on a provisioned verifier host is

```sh
node scripts/v3/verify.mjs targeted packages/core/src/objectives/objectives.test.ts packages/core/src/interactions/interactions.test.ts packages/core/src/simulation/subsystems.test.ts packages/core/src/simulation/core.test.ts tests/v3/scoring/scoring.test.ts apps/web/src/app/ModeStandings.test.ts tests/acceptance/full-product.test.ts tests/integration/first-course/course.test.ts
```
