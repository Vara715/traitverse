# Contributing to Traitverse

Thank you for contributing to Traitverse. This guide explains the workspace setup, architecture boundaries, content authoring rules, verification gates, and licensing terms.

## Prerequisites

- **Node.js**: `^22.12.0 || ^24.0.0 || ^26.0.0` (verified on `v26.14.0`)
- **pnpm**: `10.28.0` (exact version pinned in `package.json`)
- **Playwright Chromium** (for E2E/benchmark tests): matching `@playwright/test@1.56.1`

Install dependencies with the frozen lockfile:

```sh
pnpm install --frozen-lockfile
```

If you plan to run browser tests locally:

```sh
pnpm exec playwright install --with-deps --only-shell chromium
```

## Repository layout and boundaries

Keep package boundaries clean (see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and ADRs):

| Path | Ownership & rules |
| --- | --- |
| `packages/schema/` | Versioned Zod contracts, limits, and `CreateSimulation` types. Runtime depends only on Zod + ES2022. |
| `packages/content/` | Immutable validated catalogs, traits, presets, geometry/prerequisite validators, and procedural generators. Imports only `@traitverse/schema`. |
| `packages/core/` | Authoritative deterministic simulation (`createSimulation(config)`), perception, decisions, planning, learning, social, replay checksums. Imports only `@traitverse/schema`; no browser or Node globals. |
| `packages/renderer/` | Phaser 3 presentation, camera controls, snapshot interpolation. Imports only `@traitverse/schema` and `phaser`. |
| `packages/analytics/` | Experiment planning, start-slot rotation, statistical summaries, and CSV/JSON exporters. |
| `apps/web/` | React UI, simulation & batch worker pools, IndexedDB storage, sharing, editor, replay library, offline registration, and Vite build config. |
| `content/` | Declarative JSON maps, scenarios, traits, emergence rules, and generated fixtures. |
| `tests/` | Acceptance, core, integration, smoke, Quick Start parity, and benchmark suites. |

Use separate branches or git worktrees for independent parallel tasks with non-overlapping file ownership. Do not edit unrelated files or commit build artifacts, `.env` files, credentials, or local logs.

## Coding conventions

- **Strict TypeScript**: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `isolatedModules`, `verbatimModuleSyntax`.
- **Linting**: zero warnings under `oxlint --react-plugin -D correctness -D typescript/no-explicit-any --deny-warnings`.
- **Determinism**: never use `Math.random()`, `Date.now()`, or host-dependent iteration order inside `packages/core/`. Use serializable seeded PRNG streams and lexical tie-breaking.
- **Declarative data**: imported configs, maps, rules, and replays must be parsed through `@traitverse/schema` boundaries. Never execute script strings or host callbacks from user data.
- **Fictional framing**: document traits, dimensions, capabilities, learning, and emergence as fictional game mechanics—never psychological claims.
- **Offline safety**: avoid external network calls, CDN dependencies, or telemetry services in local play. Any future optional service must require explicit user consent.
- **Hosting base paths**: keep asset/worker/service-worker URLs compatible with `VITE_BASE_PATH` (`apps/web/src/offline/basePath.ts`). Never hardcode secrets or tokens into `VITE_*` variables.

## Content authoring

1. Follow the schema definitions and size limits in [docs/content-schema.md](docs/content-schema.md).
2. Add or update JSON files under `content/maps/`, `content/scenarios/`, `content/traits/`, or `content/emergence/`, keeping `packages/content/src/` catalogs aligned.
3. Validate geometry, clearance, start positions, action effects, and reachability using `packages/content/src/validation/` (via `pnpm test`) and test interactively in the **Editor** tab.
4. Preserve deterministic behavior across repeated runs, seed variations, and roster order.

## Required checks before proposing changes

Build **before** running `pnpm test` because `apps/web/src/offline/offline.test.ts` reads `apps/web/dist/`:

```sh
pnpm lint
pnpm typecheck
pnpm build
pnpm test
node --input-type=module -e "import {checkBundle} from './tests/acceptance/bundle.ts'; console.info('Production assets checked', checkBundle('apps/web/dist'))"
node --test --test-isolation=none --test-reporter=spec tests/core/primitives.spec.mjs tests/acceptance/native.mjs
pnpm test:e2e
```

If you modify hosting base paths, workers, or offline helpers, also verify a subpath build locally and then restore the default root build:

```sh
VITE_BASE_PATH=/traitverse/ pnpm build
pnpm build
```

When touching simulation behavior, rendering cadence, or performance, also run the serial suites:

```sh
pnpm exec playwright test --config tests/e2e/quick-start/playwright.config.ts --workers=1
pnpm exec vitest run tests/acceptance/runs.test.ts -t 'ten-agent core capacity' --maxWorkers=1 --minWorkers=1
pnpm exec playwright test --config tests/e2e/benchmark/playwright.config.ts --workers=1
```

Remember to run `pnpm lint` before Quick Start E2E or delete `tests/e2e/quick-start/build` afterward.

### Handling expected failures

All five previously annotated `test.fail(true, ...)` smoke cases in `tests/smoke/migration.spec.ts` and `tests/smoke/player.spec.ts` have been removed after source fixes (awaiting verifier loopback-enabled browser rerun per [docs/V3_BASELINE.md](docs/V3_BASELINE.md)). Do **not** silence new failures with `test.fail` or skip assertions. When fixing a defect behind an expected-failure annotation, remove the annotation in the same change and verify the test passes normally.

## Pull requests and release policy

- Describe the change, affected packages, verification commands run, exact results, and any remaining limitations or open gates.
- Keep `DEVELOPMENT_STATE.md`, `HANDOFF.md`, `docs/acceptance/mvp.md`, and `docs/releases/mvp-notes.md` accurate whenever gate status changes (coordinate through the integration owner).
- Prepare release artifacts locally only. **Do not push tags, publish packages, or deploy externally without explicit project authorization.**

## Licensing

By contributing code, content, or documentation to Traitverse, you agree that your contribution is licensed under the repository's [MIT License](LICENSE). Do not submit code or assets from incompatible licenses. If adding or updating a dependency, update [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) and confirm transitive notices via `pnpm licenses list --json`.
