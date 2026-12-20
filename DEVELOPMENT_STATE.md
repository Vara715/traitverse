# Development state

## Phase 0 · inspection and design

Inspected on 2026-12-20 at `8b3d24c1a7f5b1f9755e3ab93596ed8ee22d4663` (“first commit”), branch `hybrid/t_4609d22578`. HEAD contains only a title in README.md. The retry started with an unstaged README edit and five untracked files: DEVELOPMENT_PROMPT.md, this state, HANDOFF.md, docs/ARCHITECTURE.md and docs/adr/0001-authoritative-core.md. The staged diff was empty. No executable game, workspace, lockfile, tests, CI workflow or AGENTS.md was present.

The main checkout at the same revision holds the original 18-section specification, ignored by its untracked .gitignore. This checkpoint owns the state, handoff, architecture and ADR. The [handoff](HANDOFF.md) records recovery of the inherited drafts. The product contract below can be read in a fresh checkout.

## Product contract and release gates

- **Play.** Build a free, open-source, offline-first 2D sandbox for 2–10 autonomous named circles. Players choose a map, rules, traits and intensities. Ego, Discipline, Talent, Hard Work, Obsession and Motivation are fictional behavioral biases. Support custom traits, equal starting capabilities by default, budgeted or unrestricted traits and randomized starts. Seed all randomness.
- **Agents.** Perception has range and occlusion. Decisions use observations, memory and trait-weighted utility. Bounded planning, learning, trait emergence and social messages must yield inspectable reasons drawn from actual events. Capabilities can improve within bounds. Reset starts from immutable templates and clears experience. Challenges and elimination are fictional and non-graphic.
- **World and controls.** Support obstacle courses and team challenges first, then mazes/puzzles, resource survival, resource competition, long-term progression and custom sandboxes. Include curated and procedural maps, a drag-and-drop editor and optional natural-language creation. Support pause, step, resume, speed and validated live edits. Short, long and unlimited runs use scenario-defined completion, survival, score, team or custom objectives with explicit ties and incomplete results.
- **MVP target (2–4 weeks).** Phase 0 establishes the workspace and CI. Phase 1 verifies deterministic headless agents. Phase 2 takes a player from setup through a visible arena to rankings and inspection, with three curated maps including a team challenge. Phase 3 adds bounded multi-step plans, learning, alliances, procedural maps and editing. Phase 4 adds replay, validated JSON, share URLs, cancellable batches of at least 100 seeded runs, accessibility and a production web build. Verify offline play, reproducibility across speeds, bounded memory and measured performance with ten agents at 30 ticks/s and a 60 FPS rendering target.
- **Full release.** Phases 5–7 extend modes, long-run stability and configurable objectives, evaluate optional AI/learning, and add desktop packaging, video export and an opt-in moderated gallery. Configurations and replays are saved independently. Local play requires no account, service or paid API. Imported or generated content is validated declarative data. Optional services require consent before sending user content. Document attribution, license (MIT proposed) and deployment prerequisites.
- **Delivery stack.** Use strict TypeScript with pnpm workspaces, Vite, React, Zustand, Tailwind, Phaser 3, Zod, IndexedDB and Recharts. Use Vitest, Playwright and GitHub Actions for verification. Tauri 2 wraps the web build at the desktop milestone. Preserve each working slice and record deferred gates.

## Installed tools

| Area | Observed on Linux x86_64 | Consequence for bootstrap |
| --- | --- | --- |
| JavaScript | Node 26.14.0, npm 12.2.3. pnpm, Corepack, tsc, Vite and Playwright CLI absent from PATH. | Use npm to bootstrap a pinned pnpm 10 locally. Resolve TypeScript and build/test tools in the workspace. |
| Browsers | Firefox 161.0.1 and Brave 139.1.81.135 on PATH. Playwright cache contains Chromium and headless shell revision 1259. Shell reports Chrome for Testing 160.0.8195.19. | Use an installed browser for the first visual check. For E2E, match the browser revision to the pinned Playwright runner and verify a launch. Only version probes ran here. |
| Native build | Rust/Cargo 1.97.1, installed Rust target x86_64-unknown-linux-gnu, GCC 16.2.1, Clang 23.1.5, CMake 4.5.1, Ninja 1.13.2, Make 4.4.1, Python 3.14.10. | Web and worker can be built independently of desktop packaging. |
| Linux desktop | GTK 3.24.52 and libsoup 3.8.1 visible to pkg-config. No webkit2gtk-4.1 or javascriptcoregtk-4.1 metadata, no cargo-tauri on PATH. | Recheck Linux Tauri 2 prerequisites at the desktop milestone. |

**Toolchain decision.** Use installed Node 26.14.0 with the proposed pnpm 10.28.0 pin. Its manifest accepts Node >=18.12. Node 26 also meets the published Vite and Vitest Node minimums. At bootstrap, resolve a Vite release accepted by the selected Vitest and React plugin, pin exact versions, then verify a frozen install, typecheck, tests and build. The local offline pnpm metadata probe returned `ENOTCACHED`. Installation and runtime compatibility remain untested. [pnpm 10.28.0 manifest](https://github.com/pnpm/pnpm/blob/v10.28.0/pnpm/package.json) · [Vite requirements](https://vite.dev/guide/) · [Vitest requirements](https://vitest.dev/guide/)

## Shortest path to the visible run

| Order | Work and observable exit condition |
| --- | --- |
| 1 · Workspace and contracts | **Next action:** bootstrap pnpm, create root scripts and workspaces, then define versioned config, commands, snapshots and events. Validate one reachable obstacle course with a fork, six preset characters, equal starting capabilities and an explicit seed. Gate on frozen install and green CI, including schema tests. |
| 2 · Headless obstacle run | Advance fixed ticks using limited observations, trait-weighted action choices, navigation and collision-safe movement. On the reference seed, all six reach the goal within the scenario tick limit. Run twice and compare ordered event digests and finish ticks. Exercise timeout separately and show unfinished participants as DNF. |
| 3 · Visible obstacle run | Quick Start loads that same config in a worker. Draw six named agents and obstacles in Phaser. Observe continuous movement, pause, single-step and resume to a results view derived from finish events. Verify the browser and headless runs agree on finish ticks, ties and DNF for identical inputs, also at a second speed. Capture the command, seed, result and browser evidence in the handoff. |

Inspection and design are complete. The first open Phase 0 gate is a clean workspace install and CI. The integration owner starts with the pinned pnpm command in the [handoff](HANDOFF.md). All gameplay gates are pending.
