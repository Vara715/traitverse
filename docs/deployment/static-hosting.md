# Static Hosting and Deployment Guide

Traitverse builds into a pure static web bundle (`apps/web/dist/`) with no required server runtime, account system, database, or external API. All simulation executes locally in browser ES module Web Workers and offline caching runs through a scoped service worker (`sw.js`).

> [!IMPORTANT]
> **Local artifact preparation only.** Build and verify artifacts locally. Pushing to a remote repository, creating a public release tag, uploading to a CDN/static host, or exposing a public URL requires **explicit project authorization** (see [External publication checklist](#external-publication-authorization-checklist)).

## Hosting base path configuration

`apps/web/vite.config.ts` reads `VITE_BASE_PATH` at build time and normalizes it with `normalizeHostingBasePath` (`apps/web/src/offline/basePath.ts`). It also sets `worker: { format: 'es' }` so simulation and batch workers are emitted as ES modules matching `{ type: 'module' }`.

| `VITE_BASE_PATH` input | Normalized Vite `base` | Worker / HTML asset prefix | Default SW `scriptUrl` & `scope` |
| --- | --- | --- | --- |
| unset, `""`, or `"/"` | `"/"` | `/assets/...` | `/sw.js` · `/` |
| `"/traitverse"`, `"traitverse"`, or `"/traitverse/"` | `"/traitverse/"` | `/traitverse/assets/...` | `/traitverse/sw.js` · `/traitverse/` |
| `"/org/traitverse"` | `"/org/traitverse/"` | `/org/traitverse/assets/...` | `/org/traitverse/sw.js` · `/org/traitverse/` |
| `"."` or `"./"` | `"./"` | `./assets/...` | `./sw.js` · `./` |
| `"https://app.example.org/traitverse"` (same origin) | `"https://app.example.org/traitverse/"` | `https://app.example.org/traitverse/assets/...` | `https://app.example.org/traitverse/sw.js` · `https://app.example.org/traitverse/` |
| `"https://cdn.example.org/traitverse"` (cross-origin) | `"https://cdn.example.org/traitverse/"` | `https://cdn.example.org/traitverse/assets/...` | `./sw.js` · `./` (same-origin fallback) |

Rejected inputs (fail the build loudly):

- Protocol-relative URLs (`//example.org/...`)
- Parent-directory traversal (`..`)
- Query strings (`?`) or hash fragments (`#`)
- Backslashes (`\`)
- Embedded URL credentials (userinfo before `@` in an `http://` or `https://` URL)
- Unsupported URL schemes (anything other than `http://` / `https://`)
- Ambiguous relative subpaths such as `./traitverse/` (use `/traitverse/` or `./`)

> **Never place secrets in `VITE_*` variables.** Vite inlines `VITE_*` values into client assets, and `tests/acceptance/bundle.ts` scans all built assets for credential literals and sensitive `VITE_*` variable names.

## How worker and offline URLs resolve

1. **HTML shell & CSS**: Vite rewrites `<script type="module" src="...">` and `<link rel="stylesheet" href="...">` in `apps/web/dist/index.html` using `base`.
2. **ES module workers**:
   - `apps/web/src/simulation-client/browser.ts` & `apps/web/src/worker/telemetry.ts`: `new Worker(new URL('./simulation.worker.ts', import.meta.url), { type: 'module' })`
   - `apps/web/src/batch-worker/pool.ts`: `new Worker(new URL('./experiment.worker.ts', import.meta.url), { type: 'module' })`
   Vite rewrites both URLs against `base` and emits `assets/simulation.worker-<hash>.js` and `assets/experiment.worker-<hash>.js`.
3. **Service worker registration** (`apps/web/src/offline/register.ts`): `registerOfflineServiceWorker()` reads `import.meta.env.BASE_URL` and calls `resolveServiceWorkerUrls(basePath, location.origin)`, registering `<base>sw.js` with scope `<base>`. On split-origin CDN deployments where asset origin differs from page origin, it falls back to `./sw.js` and `./` because browsers restrict service workers to same-origin scripts.
4. **Asset discovery & warmup** (`apps/web/src/offline/discovery.ts`): parses HTML assets, `new URL(..., import.meta.url)` worker URLs, dynamic `import()` chunks, and base-prefixed `assets/...` references while enforcing same-origin and scope-pathname prefix boundaries. After registration, `refreshCache()` sends already-loaded same-origin resources within scope to the SW via `CACHE_URLS`.

## Local artifact preparation and verification

Run from the repository root with Node `v26.14.0` (supported: `^22.12.0 || ^24.0.0 || ^26.0.0`) and `pnpm@10.28.0`.

### 1. Default root artifact (`/`)

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm build
pnpm test
node --input-type=module -e "import {checkBundle} from './tests/acceptance/bundle.ts'; console.info('Production assets checked', checkBundle('apps/web/dist'))"
pnpm test:e2e
```

Expected output layout in `apps/web/dist/` (six files):

- `index.html`
- `sw.js`
- `assets/index-<hash>.js`
- `assets/index-<hash>.css`
- `assets/simulation.worker-<hash>.js`
- `assets/experiment.worker-<hash>.js`

### 2. Subpath artifact verification (for example `/traitverse/`)

Build at the target subpath, inspect the generated URLs and run the bundle credential scanner, then preview locally:

```sh
VITE_BASE_PATH=/traitverse/ pnpm build
node --input-type=module -e "import {checkBundle} from './tests/acceptance/bundle.ts'; console.info('Production assets checked', checkBundle('apps/web/dist'))"
grep -o '/traitverse/assets/[^"'\'']*' apps/web/dist/index.html apps/web/dist/assets/index-*.js | sort -u
VITE_BASE_PATH=/traitverse/ pnpm preview --host 127.0.0.1 --port 4173 --strictPort
```

Confirm in the `grep` output (and in browser DevTools Network/Application tabs) that:

- `index.html` references `/traitverse/assets/index-*.js` and `/traitverse/assets/index-*.css`.
- `index-*.js` references `/traitverse/assets/simulation.worker-*.js` and `/traitverse/assets/experiment.worker-*.js`.
- Service worker registers at `http://127.0.0.1:4173/traitverse/sw.js` with scope `http://127.0.0.1:4173/traitverse/`.
- Disabling networking and reloading `http://127.0.0.1:4173/traitverse/` serves the cached shell and launches both workers offline.

> **Restore root build before running tests:** `apps/web/src/offline/offline.test.ts` and `tests/smoke/offline.ts` expect `apps/web/dist/` built at `/`. Run `pnpm build` (without `VITE_BASE_PATH`) afterward before rerunning `pnpm test` or `pnpm test:e2e`.

## Static server requirements

- **HTTPS required in production** (service workers require HTTPS, except on `http://localhost` and `http://127.0.0.1`).
- **Trailing slash on subpath entry**: serve or redirect `/traitverse` -> `/traitverse/` so relative `./` lookups (including `sw.js` internals) resolve inside the subpath directory.
- **Correct MIME types**:
  - `.html`: `text/html; charset=utf-8`
  - `.js`, `.mjs`: `application/javascript; charset=utf-8` (required for ES module workers and `sw.js`)
  - `.css`: `text/css; charset=utf-8`
- **Cache headers**:
  - `sw.js`: `Cache-Control: no-cache` (so browsers detect updates and clean up stale `traitverse-app-*` caches on activation)
  - `index.html`: `Cache-Control: no-cache`
  - `assets/*` (content-hashed): `Cache-Control: public, max-age=31536000, immutable`
- **Missing asset handling**: return real HTTP `404` for missing `/assets/*.js` files. **Do not** rewrite missing `.js`/`.css`/worker paths to `index.html` (the offline smoke suite verifies a missing JS probe returns `404`/`503` and not `text/html`). Because Traitverse uses hash-based scenario links (`#scenario=v1...`) and client-side state tabs rather than History API subroutes, SPA fallback rewrites are not required.
- **Recommended security headers** (adjust if embedding):
  - `X-Content-Type-Options: nosniff`
  - `Referrer-Policy: no-referrer`
  - `Cross-Origin-Opener-Policy: same-origin` (optional; note Traitverse does not require `SharedArrayBuffer` / COEP)
- **GitHub Pages note**: add a `.nojekyll` file in the published root if deploying raw artifacts to GitHub Pages, and set `VITE_BASE_PATH=/<repository-name>/` for project sites (or `/` for custom domains / user sites).

## Known service-worker and offline limitations

`apps/web/public/sw.js` was outside the write scope of this base-path pass; account for these documented limits when deploying:

1. **2,048-character URL cap on offline reload**: `sw.js` `normalizeSameOrigin` rejects raw URLs longer than `2,048` characters, so reloading a generated `#scenario=v1.` share URL (observed `2,795` chars) while offline fails with `net::ERR_FAILED`. See [docs/acceptance/mvp.md](../acceptance/mvp.md).
2. **Subpath `mapDeps` static array regex**: `sw.js`'s `extractBundleAssets` regex matches `(?:\/|\.\.?\/)?assets/...` only and does not match `/<base>/assets/...` literals in static Vite `mapDeps` arrays. Dynamic `import()` and `new URL(..., import.meta.url)` worker URLs are discovered, and `registerOfflineServiceWorker()` also warms loaded same-origin resources via `CACHE_URLS` using the updated scope-aware `discovery.ts`.
3. **Scope enforcement in `sw.js`**: `sw.js` checks same-origin on `fetch` rather than subpath prefix; browser service-worker registration `scope` limits which navigations/requests are controlled on shared-origin hosts.
4. **Cold first visit offline**: offline launch requires one prior online visit (or pre-populated cache) so `sw.js` can precache the shell and workers.
5. **Split-origin CDN deployment**: if `VITE_BASE_PATH` points to a separate CDN origin (`https://cdn.example.org/traitverse/`), host a same-origin `sw.js` at the HTML page origin (and note `sw.js` only caches same-origin basic responses, so cross-origin CDN assets will not be precached by `sw.js`).
6. **Cache versioning**: bump `CACHE_NAME` in both `apps/web/public/sw.js` and `apps/web/src/offline/constants.ts` together when forcing cache invalidation for non-hashed changes.

## Troubleshooting deployment issues

- **Workers fail to load or console shows `Failed to register a ServiceWorker` with MIME error**: verify `.js` files (including `sw.js` and `assets/*.worker-*.js`) return `application/javascript` and are not rewritten to `index.html`.
- **Blank page with `404` on `/assets/index-*.js` when hosted at `/repo/`**: the artifact was built with the default `base: '/'`. Rebuild with `VITE_BASE_PATH=/repo/ pnpm build`.
- **Stale UI after redeploy**: confirm `sw.js` and `index.html` are served with `Cache-Control: no-cache`, close existing tabs (or click `Clear cache` in the offline badge / DevTools Application → Storage), and reload.
- **Credentials flagged by `checkBundle('apps/web/dist')`**: inspect flagged file names and detector categories only (the scanner intentionally redacts matched values) and remove any secrets, dotfiles, symlinks, or `.pem`/`.key`/`.p12`/`.pfx` files before packaging.

## External publication authorization checklist

Before any external push, release upload, or public deployment:

- [ ] Explicit owner/user authorization recorded for target host, domain, base path, and release tag.
- [ ] All blocking MVP gates resolved or formally waived by release owner (see [docs/releases/mvp-notes.md](../releases/mvp-notes.md) and [docs/acceptance/mvp.md](../acceptance/mvp.md)): IndexedDB v1→v2 upgrade blocker, long share-URL offline reload, ten-agent 60 FPS target, team scoring adapter, and end-to-end elimination.
- [ ] Subpath build verified locally at the exact target `VITE_BASE_PATH` with offline reload and worker launch confirmed.
- [ ] `checkBundle('apps/web/dist')` passed on the exact artifact to be published (no dotfiles, symlinks, or credential findings).
- [ ] Full transitive license audit archived from `pnpm licenses list --json` and `pnpm licenses list --prod`, with Apache-2.0 notices preserved alongside [LICENSE](../../LICENSE) and [THIRD_PARTY_LICENSES.md](../../THIRD_PARTY_LICENSES.md).
- [ ] Artifact SHA-256 checksums recorded locally for rollback and provenance.
