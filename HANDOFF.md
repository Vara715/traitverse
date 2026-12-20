# Handoff

## Checkout on 2026-12-20

Resume in `/data/traitverse/.hybriddev/worktrees/t_6dbef91a34` on `hybrid/t_6dbef91a34` at `c05244b5ba51e8e033a43b53b77b6402ce1747f9`. At entry, HEAD tracked the title-only README and the four project documents. The index, working tree and untracked-file list were clean. Preserve this inspection’s edits to DEVELOPMENT_STATE.md, HANDOFF.md and docs/ARCHITECTURE.md. The accepted ADR is already in HEAD.

The supplied six-path account belongs to the earlier inspection. Its [handoff at 7e2b46f](#inspection-history) records the former README edit and temporary prompt copy. Neither is pending here. The separate main checkout at `/data/traitverse` has an untracked .gitignore and the ignored original prompt. Preserve both there.

## Resume at the first open gate

Run these read-only checks before starting the next workspace implementation task.

```sh
cd /data/traitverse/.hybriddev/worktrees/t_6dbef91a34
git status --short --branch --untracked-files=all
git rev-parse HEAD
git diff
git diff --cached
cat DEVELOPMENT_STATE.md docs/ARCHITECTURE.md docs/adr/0001-authoritative-core.md
sha256sum /data/traitverse/DEVELOPMENT_PROMPT.md
cat /data/traitverse/DEVELOPMENT_PROMPT.md
pnpm --version
```

Compare the digest with [development state](DEVELOPMENT_STATE.md). The last command returned `10.28.0` on this checkout. No package-manager bootstrap is needed here.

1. **Workspace and content.** The integration owner starts with a private root package.json declaring `"packageManager": "pnpm@10.28.0"` and pnpm-workspace.yaml covering apps/* and packages/*. Add strict TypeScript, root scripts and CI. The content owner defines config, commands, events and snapshots, plus one reachable forked obstacle course, six named presets and a fixed seed. Run `pnpm install` to generate the lockfile. Verify `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build` in CI once the manifests and scripts exist.
2. **Headless finish.** Load the validated fixture into the synchronous core. Run it twice to the tick limit or completion. Require six finishes on the reference seed, identical ordered event digests and finish ticks. Exercise ties and timeout/DNF separately.
3. **Visible finish.** Wire Quick Start to that fixture through the worker. Use `pnpm dev` to observe six named agents navigating the course. Pause, advance one tick, resume and inspect final rankings. Add `pnpm test:e2e` for the same run at two speeds and compare the finish ticks and rankings with the headless fixture. Record seed, commands, digest, results and browser evidence.

These are future implementation gates. This inspection ran file, Git and tool-version checks only. No install, application tests, browser run or desktop build was possible from the project files. See the [tool inventory](DEVELOPMENT_STATE.md#installed-tools) for desktop prerequisites.

## Inspection history

Use `git show 7e2b46f:HANDOFF.md` for the full earlier inspection, retry commands and draft recovery paths. For the next handoff, record branch, HEAD, local changes to preserve, commands and observed results, failed or untested gates and the first unfinished step.
