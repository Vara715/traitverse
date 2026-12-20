# Development state

## Phase 0 · inspection and design

Inspected on 2026-12-20 on `hybrid/t_6dbef91a34` at `c05244b5ba51e8e033a43b53b77b6402ce1747f9`. The task worktree and index were clean at entry.

| What was inspected | Finding |
| --- | --- |
| Tracked files | Five files in HEAD. README.md contains only the project title. DEVELOPMENT_STATE.md, HANDOFF.md, docs/ARCHITECTURE.md and docs/adr/0001-authoritative-core.md are tracked documents. The supplied excerpts describe an earlier checkout. |
| Working code and package boundaries | No application code, package manifests, workspace, lockfile, tests or CI workflow. No reusable implementation of simulation, validation, transport, rendering or storage was found. |
| Reusable decisions | The [architecture](docs/ARCHITECTURE.md) and [accepted ADR](docs/adr/0001-authoritative-core.md) specify the core API, seed and tick rules, worker protocol and ownership. All package paths there are proposed. |
| Requirements source | DEVELOPMENT_PROMPT.md is absent from this worktree. The complete 18-section original is in the main checkout at `/data/traitverse/DEVELOPMENT_PROMPT.md`, ignored by its untracked .gitignore. Verified SHA-256 `154401544591cca4c850c522876687eef4d3a3e28999c8be61aee7563fb4f7e1`. The release summary below travels with the repository. |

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
| JavaScript | Node 26.14.0, npm 12.2.3, pnpm 10.28.0. Corepack, tsc, Vite and Playwright CLI absent from PATH. | Pin the installed pnpm version in the root manifest. Install build and test tools as workspace dependencies. |
| Browsers | Firefox 161.0.1 and Brave 139.1.81.135 on PATH. Playwright cache contains Chromium and headless shell revision 1259. Shell reports Chrome for Testing 160.0.8195.19. | Use an installed browser for the first visual check. For E2E, match the browser revision to the pinned Playwright runner and verify a launch. Only version probes ran here. |
| Native build | Rust/Cargo 1.97.1, installed Rust target x86_64-unknown-linux-gnu, GCC 16.2.1, Clang 23.1.5, CMake 4.5.1, Ninja 1.13.2, Make 4.4.1, Python 3.14.10. | Web and worker can be built independently of desktop packaging. |
| Linux desktop | GTK 3.24.52 and libsoup 3.8.1 visible to pkg-config. No webkit2gtk-4.1 or javascriptcoregtk-4.1 metadata, no cargo-tauri on PATH. | Recheck Linux Tauri 2 prerequisites at the desktop milestone. |

**First missing prerequisite.** The installed pnpm responds to a version probe. The project still needs manifests, dependency resolution and a lockfile before an install or build can be verified. No project scripts or runnable browser page exist yet.

## Shortest path to the visible run

| Order | Work and observable exit condition |
| --- | --- |
| 1 · Workspace and contracts | Use the installed pnpm. Create root scripts and workspaces, then define versioned config, commands, snapshots and events. Validate one reachable obstacle course with a fork, six preset characters, equal starting capabilities and an explicit seed. Gate on frozen install and green CI, including schema tests. |
| 2 · Headless obstacle run | Advance fixed ticks using limited observations, trait-weighted action choices, navigation and collision-safe movement. On the reference seed, all six reach the goal within the scenario tick limit. Run twice and compare ordered event digests and finish ticks. Exercise timeout separately and show unfinished participants as DNF. |
| 3 · Visible obstacle run | Quick Start loads that same config in a worker. Draw six named agents and obstacles in Phaser. Observe continuous movement, pause, single-step and resume to a results view derived from finish events. Verify the browser and headless runs agree on finish ticks, ties and DNF for identical inputs, also at a second speed. Capture the command, seed, result and browser evidence in the handoff. |

Phase 0 inspection is complete. Workspace install and CI are the first open gates. The six-agent run and all later gameplay gates are pending. The [handoff](HANDOFF.md) gives the exact resume commands.
