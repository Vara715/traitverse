# Workspace smoke checks

Use pnpm 10.28.0 and Node 22.15.0 to reproduce the GitHub Actions gate. From the repository root, run:

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

The unit suite checks the profile weights, the web app’s links to the four local packages, and dependency resolution from the Phaser and Zod owners. The shared packages expose their manifests at `@traitverse/<package>/package.json` and TypeScript source modules at `@traitverse/<package>/<module>` as owners add them under `src/`. The core project also compiles a guard that rejects browser and Node globals.

## Chromium smoke

On Ubuntu 24.04, install the browser and system libraries once, then run the smoke suite with port 4173 free.

```sh
pnpm exec playwright install --with-deps --only-shell chromium
pnpm test:e2e
```

The root command builds the production app before Playwright starts Vite preview. One test changes the six-agent lineup to both limits. The other checks the chart, selects the Focused profile, waits for the IndexedDB write, and reloads to verify the selection. CI runs these tests in the Playwright 1.56.1 Ubuntu 24.04 image, which includes the matching browser and system libraries. Update the image tag together with the runner pin.

## Initial gate on 2026-12-20

A clean workspace copy on Arch Linux x86_64 with Node 26.14.0 and pnpm 10.28.0 installed all six projects using the frozen lockfile and a populated package store. Lint, strict project typechecking, all nine unit tests and the production build passed.

Playwright discovered both E2E tests. The local sandbox denied Vite’s loopback listener with `listen EPERM 127.0.0.1:4173`. Browser setup also encountered `EAI_AGAIN` at the Playwright CDN. The host cache contains Chromium revision 1259 and the pinned runner requires 1194. The Node 26 `DEP0205` warning also appeared during the successful build. The hosted CI result is unverified.
