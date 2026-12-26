# Third-Party Licenses and Attribution

Project-owned source code, schemas, curated content JSON, and documentation in this repository are licensed under the [MIT License](LICENSE). Third-party packages installed via pnpm retain their respective upstream licenses and copyright notices.

> [!NOTE]
> `node_modules` is not populated in the worktree where this notice was prepared, so full verbatim upstream `LICENSE`/`NOTICE` texts and transitive dependency graphs were **not** extracted here. Before publishing built artifacts or source archives externally, run the verification commands below after `pnpm install --frozen-lockfile` to confirm every runtime and transitive license matches upstream package metadata and bundle any required notices (including Apache-2.0 `NOTICE` files where present).

## Direct runtime dependencies

Versions match `apps/web/package.json`, `packages/*/package.json`, and `pnpm-lock.yaml`.

| Package | Version | Workspace consumer | License (SPDX, upstream) | Project / attribution |
| --- | --- | --- | --- | --- |
| `idb-keyval` | `6.2.2` | `@traitverse/web` | `Apache-2.0` | Jake Archibald (`jakearchibald/idb-keyval`) |
| `phaser` | `3.90.0` | `@traitverse/renderer` | `MIT` | Photon Storm Ltd. / Richard Davey (`phaserjs/phaser`) |
| `react` | `19.3.0` | `@traitverse/web` | `MIT` | Meta Platforms, Inc. (`facebook/react`) |
| `react-dom` | `19.3.0` | `@traitverse/web` | `MIT` | Meta Platforms, Inc. (`facebook/react`) |
| `react-is` | `19.3.0` | `@traitverse/web` | `MIT` | Meta Platforms, Inc. (`facebook/react`) |
| `recharts` | `3.3.0` | `@traitverse/web` | `MIT` | Recharts Group (`recharts/recharts`) |
| `zod` | `3.25.76` | `@traitverse/schema`, `@traitverse/web` | `MIT` | Colin McDonnell (`colinhacks/zod`) |
| `zustand` | `5.0.8` | `@traitverse/web` | `MIT` | Poimandres / Daishi Kato (`pmndrs/zustand`) |

## Direct build, lint, type, and test dependencies

These packages are declared under `devDependencies` in the root `package.json` and `apps/web/package.json` (not intended as standalone runtime libraries, though bundlers may inline build-time transforms or CSS utilities such as Tailwind output).

| Package | Version | Workspace consumer | License (SPDX, upstream) | Project / attribution |
| --- | --- | --- | --- | --- |
| `@playwright/test` | `1.56.1` | root | `Apache-2.0` | Microsoft Corporation (`microsoft/playwright`) |
| `@tailwindcss/vite` | `4.1.16` | `@traitverse/web` | `MIT` | Tailwind Labs, Inc. (`tailwindlabs/tailwindcss`) |
| `@types/node` | `24.13.6` | root | `MIT` | DefinitelyTyped contributors (`DefinitelyTyped/DefinitelyTyped`) |
| `@types/react` | `19.2.2` | `@traitverse/web` | `MIT` | DefinitelyTyped contributors (`DefinitelyTyped/DefinitelyTyped`) |
| `@types/react-dom` | `19.2.2` | `@traitverse/web` | `MIT` | DefinitelyTyped contributors (`DefinitelyTyped/DefinitelyTyped`) |
| `@vitejs/plugin-react` | `5.1.0` | `@traitverse/web` | `MIT` | VoidZero / Vite contributors (`vitejs/vite-plugin-react`) |
| `oxlint` | `1.85.0` | root | `MIT` | Oxc / VoidZero contributors (`oxc-project/oxc`) |
| `tailwindcss` | `4.1.16` | `@traitverse/web` | `MIT` | Tailwind Labs, Inc. (`tailwindlabs/tailwindcss`) |
| `typescript` | `5.9.3` | root | `Apache-2.0` | Microsoft Corporation (`microsoft/TypeScript`) |
| `vite` | `7.3.8` | root, `@traitverse/web` | `MIT` | VoidZero / Vite contributors (`vitejs/vite`) |
| `vitest` | `3.2.6` | root | `MIT` | VoidZero / Vitest contributors (`vitest-dev/vitest`) |

## Direct workspace packages and zero-dependency services

All internal workspace packages (`@traitverse/ai-providers`, `@traitverse/analytics`, `@traitverse/content`, `@traitverse/core`, `@traitverse/renderer`, `@traitverse/schema`, `@traitverse/desktop`, `@traitverse/web`) and standalone reference services (`services/ai-proxy`, `services/gallery`) are project-owned MIT code. `apps/desktop`, `services/ai-proxy`, and `services/gallery` declare **zero** third-party JS runtime dependencies.

## Direct Rust desktop dependencies (`apps/desktop/src-tauri/Cargo.toml`)

Versions are resolved at Cargo build time (no `Cargo.lock` committed in this worktree). Audit exact transitive crate licenses via `cargo metadata` / `cargo-deny` before external release.

| Crate | Requirement | Workspace consumer | License (SPDX, upstream) | Project / attribution |
| --- | --- | --- | --- | --- |
| `tauri` | `2` (`features = ["unstable"]`) | `traitverse-desktop` | `Apache-2.0 OR MIT` | Tauri Programme (`tauri-apps/tauri`) |
| `tauri-build` | `2` (build dependency) | `traitverse-desktop` | `Apache-2.0 OR MIT` | Tauri Programme (`tauri-apps/tauri`) |

## Verify and export complete transitive license data

Run these commands from the repository root after `pnpm install --frozen-lockfile` (not run during headless preparation):

```sh
pnpm licenses list --prod
pnpm licenses list --json
```

When redistributing desktop bundles, also archive resolved Cargo dependency licenses (e.g. `cargo metadata --manifest-path apps/desktop/src-tauri/Cargo.toml --format-version 1` or `cargo deny check licenses`).

When redistributing built static artifacts externally:

1. Archive the exact `pnpm licenses list --json` output alongside the release tag.
2. Verify no unexpected copyleft or restricted licenses were introduced transitively.
3. Preserve upstream copyright notices and Apache-2.0 license/NOTICE texts (for example `idb-keyval` and any Apache-2.0 transitive dependencies included in the bundle).
4. Confirm that Phaser, React, Recharts, Zod, Zustand, and Tailwind CSS transitive notices remain satisfied.

## First-party assets and fictional data

All bundled scenario JSON files (`content/scenarios/*.json`), maps (`content/maps/*.json`), traits (`content/traits/*.json`), emergence rules (`content/emergence/registry.json`), generated fixtures (`content/generation/*.json`), and character names/profiles are original project-owned fictional data released under the MIT License.
