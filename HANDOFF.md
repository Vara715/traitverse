# Handoff

## Checkout on 2026-12-20

Resume in `/data/traitverse/.hybriddev/worktrees/t_38ce9dfd6e` on `hybrid/t_38ce9dfd6e` at `1f6a3b997dc45bc8b6f3be1f16dc03b7ae16e39b`. At retry entry and handoff, `git status` lists three unstaged paths: DEVELOPMENT_STATE.md, HANDOFF.md and docs/ARCHITECTURE.md. The index is clean and the untracked-file list is empty. HEAD tracks those documents, the accepted ADR and the title-only README.

Two sibling worktrees hold implementation files outside their commits. Checking out either branch by name alone will omit those files.

| Worktree under `/data/traitverse/.hybriddev/worktrees/` | Local changes to preserve |
| --- | --- |
| `t_a9d30152ac` · `hybrid/t_a9d30152ac` · `31eb40f` | Modified state and handoff. Untracked workspace manifests, lockfile, tool configs, CI, web profile selector, IndexedDB adapter and smoke tests. Its ignored bootstrap directory contains local dependencies and build tooling. |
| `t_096a6e941b` · `hybrid/t_096a6e941b` · `7e2b46f` | Modified README, state and handoff. Untracked lineup selector, package stubs, alternative workspace manifests, lockfile, configs and CI. |
| Main checkout at `/data/traitverse` · `main` | Untracked .gitignore and the ignored original DEVELOPMENT_PROMPT.md. The verified prompt digest is in [development state](DEVELOPMENT_STATE.md). |

## Resume at workspace integration

Run these read-only commands from the task checkout. The two status listings include the untracked files that a branch diff misses.

```sh
cd /data/traitverse/.hybriddev/worktrees/t_38ce9dfd6e
git status --short --branch --untracked-files=all
git rev-parse HEAD
git diff
git diff --cached
git worktree list
cat DEVELOPMENT_STATE.md HANDOFF.md docs/ARCHITECTURE.md docs/adr/0001-authoritative-core.md
sha256sum /data/traitverse/DEVELOPMENT_PROMPT.md
cat /data/traitverse/DEVELOPMENT_PROMPT.md
git -C ../t_a9d30152ac status --short --branch --untracked-files=all
git -C ../t_096a6e941b status --short --branch --untracked-files=all
cat ../t_a9d30152ac/{package.json,pnpm-workspace.yaml,HANDOFF.md}
cat ../t_096a6e941b/{package.json,apps/web/src/App.tsx}
git diff --no-index ../t_a9d30152ac/apps/web/src/App.tsx ../t_096a6e941b/apps/web/src/App.tsx
node --version
pnpm --version
```

For the next implementation task, use the `t_a9d30152ac` workspace as the integration base because its lockfile, smoke tests and CI cover the profile-to-storage path. Bring its reviewed source, manifests, lockfile and workflow together into the integration checkout. Review the older lineup component alongside it and retain the 2–10 selector with its six-agent default. The two scaffolds use different Vite major versions (7 and 8). Keep the newer worktree’s Vite 7 dependency set together when incorporating the lineup behavior. Leave sibling worktrees and their local notes in place. The integration owner maintains the shared state documents and assigns separate worktrees for concurrent package tasks. [Package ownership](docs/ARCHITECTURE.md)

Once the workspace files are integrated, run the following **from the integrated workspace root** with Linux x86_64, Node 26.14.0 and pnpm 10.28.0. The full frozen install is the first unverified command. Its last attempt in the sibling worktree needed registry access for four uncached dependencies. The local Chromium shell is revision 1259. The pinned Playwright runner requests 1194. The smoke test starts a production preview on port 4173.

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm exec playwright install --with-deps --only-shell chromium
pnpm test:e2e
```

The existing browser smoke in `tests/smoke/entry.spec.ts` selects Focused and checks persistence after reload. Keep that check when adding the obstacle run. Hosted CI needs the workspace files and workflow in the tested revision. Record clean-install, CI and browser results before marking workspace verification complete. The [tool inventory](DEVELOPMENT_STATE.md#installed-tools) records the missing Linux desktop prerequisites for the later Tauri milestone.

## Checks reproduced on this retry

From the task checkout, these read-only checks use the sibling’s source and cached tools. All exited 0. The Node output was `Balanced 6 12 2` and `Focused 6 12 4` (profile, distinct traits, total points, Discipline weight).

```sh
cd ../t_a9d30152ac
node --input-type=module -e "import {profileNames,traitMix} from './apps/web/src/profiles.ts'; for (const p of profileNames) { const rows=traitMix(p); console.log(p, new Set(rows.map(r=>r.trait)).size, rows.reduce((n,r)=>n+r.weight,0), rows.find(r=>r.trait==='Discipline').weight) }"
apps/web/.bootstrap/verify/node_modules/.bin/oxlint --deny-warnings apps/web/src apps/web/vite.config.ts packages tests *.config.ts
apps/web/.bootstrap/verify/node_modules/.bin/tsc -p packages/core --noEmit --incremental false
```

## First playable milestone

1. **Fixture.** Define the validated forked obstacle course, fixed seed, tick limit and six named templates with equal starting capabilities. Make this fixture selectable through browser Quick Start and load the same config in a headless test.
2. **Headless finish.** Run two fresh simulations to completion. Require six goal crossings on the reference seed, identical ordered event digests and matching finish ticks. Cover same-tick ties and timeout/DNF with separate fixtures.
3. **Browser finish.** Start with `pnpm dev`, choose Quick Start, watch six named agents navigate the obstacles, pause, step once, resume and inspect the final rankings. Extend `pnpm test:e2e` to repeat this at two speeds. Compare worker finish events, ticks and rankings with the headless run. Record the scenario, seed, tick limit, commands, results and browser trace in the next handoff.

Workspace installation, the full application test suite, browser gameplay and desktop packaging remain unverified on this branch. All three playable gates are open. Read the on-disk sibling handoffs for bootstrap results. Their committed handoffs at `31eb40f` and `7e2b46f` describe earlier inspections.
