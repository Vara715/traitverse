# Traitverse Gallery (Local-Only Fallback & Opt-In Service Adapter)

The Traitverse gallery lets players share validated **maps** (`Configuration`) and **custom traits** (`TraitDefinition`) with attribution, reporting, moderation, and deletion. It is **local-only by default**: leaving the service unconfigured or disabled sends zero network requests and preserves local creation, import, and play.

> **Write-scope integration note:** This deliverable lives strictly inside `apps/web/src/gallery/**`, `services/gallery/**`, and `docs/gallery.md`. Existing shell files (such as `apps/web/src/app/AppShell.tsx`) were intentionally left unmodified; see [Mounting the UI](#mounting-the-ui) below for the wiring snippet.

## Architecture overview

```mermaid
flowchart LR
  UI["GalleryView (apps/web/src/gallery)"]
  Ctrl["createResilientGalleryController"]
  Local["LocalGalleryAdapter (in-memory / TraitverseStorage settings store)"]
  HTTP["HttpGalleryAdapter (opt-in, bounded fetch, Zod validation)"]
  Svc["services/gallery (dependency-free Node HTTP server)"]
  SQL["PostgreSQL RLS assets (services/gallery/sql/*.sql)"]

  UI --> Ctrl
  Ctrl -->|"default / unconfigured / offline"| Local
  Ctrl -->|"explicit opt-in + valid URL"| HTTP
  HTTP --> Svc
  Svc -. "optional local DB setup" .-> SQL
```

| Layer | Location | Responsibility |
| --- | --- | --- |
| Client UI & adapters | `apps/web/src/gallery/**` | Browser UI, local-only fallback, curated offline seed, client-side validation, opt-in HTTP adapter |
| Reference local service | `services/gallery/src/**` | Dependency-free Node.js HTTP API, streaming payload bounds, server-side schema & cross-reference validation, HMAC token auth, row-level authorization, configurable rate limits, atomic `0600` JSON file persistence |
| Optional SQL / RLS assets | `services/gallery/sql/**` | PostgreSQL schema, least-privilege roles (`gallery_anon`, `gallery_user`, `gallery_moderator`), and `FORCE ROW LEVEL SECURITY` policies |
| Local setup assets | `services/gallery/config.example.json`, `env.example`, `compose.local.yaml`, `scripts/mint-dev-token.mjs` | Zero-cost local setup without provisioning paid cloud resources |

## Explicit publishing, validation, and payload bounds

Publishing **always requires an explicit user action**:

1. The user opens **Publish Map or Trait** and fills title, summary, tags, attribution name, license, optional attribution note, optional remix source ID, and payload JSON.
2. The user must explicitly check the sharing/license confirmation checkbox (unchecked by default and reset when switching item kind).
3. On the wire, `POST /v1/items` requires strict `"explicitConsent": true`. Missing or `false` returns HTTP `400`.
4. The server independently validates the entire JSON structure and rejects unexpected fields (including client-supplied `ownerId` or `status`), reserved keys (`__proto__`, `prototype`, `constructor`), non-finite numbers, circular/deep JSON, disallowed control/bidirectional formatting characters, broken cross-references, and oversized payloads during streaming read (HTTP `413`).
5. On download, `HttpGalleryAdapter` reads responses through a bounded byte reader (`1 MiB` cap) and re-validates returned map and trait payloads with `@traitverse/schema` before exposing them to the UI.

| Limit | Default | Purpose |
| --- | --- | --- |
| Map payload (`payload`) | `256 KiB` (262,144 B) | Matches `LIMITS.configBytes` in `packages/schema/src/shared.ts` |
| Trait payload (`payload`) | `8 KiB` (8,192 B) | Bounds custom trait definitions |
| Publish request body | `272 KiB` (278,528 B) | Payload + bounded metadata overhead |
| Report / moderation body | `4 KiB` (4,096 B) | Prevents abuse on small control endpoints |
| Client response body | `1 MiB` (1,048,576 B) | Protects browser memory from runaway responses |
| Title / summary / tags | `80` / `280` chars / `6` tags (`<= 24` chars) | Safe plain-text display bounds |
| Attribution author / note | `48` / `240` chars | Bounded credit and remix metadata |
| Report details / mod note | `500` / `500` chars | Bounded moderation context |
| Page size | default `20`, max `50` | Keeps list queries small and predictable |

## Attribution, reporting, moderation, and deletion

- **Attribution:** Every published item records `authorId` (derived strictly from the authenticated token `sub`, never trusted from request JSON), `authorName`, `license` (`MIT`, `CC-BY-4.0`, `CC-BY-SA-4.0`, `CC0-1.0`, or `All-Rights-Reserved`), optional `note`, optional `sourceItemId` (validated against readable items), byte length, and SHA-256 `contentHash`.
- **Reporting:** Authenticated users (or anonymous only when `GALLERY_ALLOW_ANON_REPORTS=true` is explicitly set) can report visible items with a reason (`spam`, `harassment`, `copyright`, `malicious-payload`, `other`) and bounded details. Duplicate open reports from the same reporter on the same item return HTTP `409`.
- **Auto-quarantine:** When unique open reports on a `published` item reach `autoQuarantineReports` (default `3`), the item automatically transitions to `hidden` and records a `system:auto-quarantine` audit event.
- **Moderation:** Default `initialStatus` is `pending` (pre-moderation review). Only `moderator` tokens can list reports, view the audit log, or apply status transitions (`approve`, `hide`, `remove`, `restore`). Every transition writes an append-only audit entry without duplicating uploaded payloads.
- **Deletion:** Authors can delete their own items and moderators can delete any item, after an explicit UI confirmation step (`DeleteConfirmDialog`). Deletion removes the stored payload immediately, closes open reports on that item, and appends a redacted audit entry. Built-in curated local items cannot be deleted.

## Row-level authorization, least privilege, and rate limits

### Service-side enforcement

- **Fail-closed authentication:** Signed bearer tokens (`tvg1.<payload>.<hmac>`) use HMAC-SHA256 verified with `crypto.timingSafeEqual`, requiring `iss`, `aud`, `sub`, `role` (`user` or `moderator`), `iat`, and `exp` (max 24 h). If `GALLERY_TOKEN_SECRET` is unset or shorter than 32 bytes, public reads of `published` items still succeed and all authenticated operations fail closed with HTTP `503`. Tokens are kept in memory only in the browser UI and never stored in `localStorage`, URLs, or logs.
- **Repository-layer RLS:** Every repository method checks `actor` directly:
  - Anonymous callers see only `published` items (without internal `openReportCount`).
  - Authors see `published` items plus their own non-`removed` submissions.
  - Hidden, pending, or missing items return HTTP `404` to non-owners/non-moderators to avoid existence oracles.
  - Moderators can inspect all items, open/resolved reports, and the append-only audit log.
  - Delete checks require `item.ownerId === actor.userId || actor.role === 'moderator'`.
- **HTTP hardening:** Exact-match CORS allowlist (`GALLERY_ALLOWED_ORIGINS`, never `*`), `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, `Cache-Control: no-store` on private/mutating responses, `Content-Type: application/json` enforcement, request/body timeouts, loopback-only default bind (`127.0.0.1`), and atomic `0600` persistence.

### PostgreSQL least-privilege roles & RLS

`services/gallery/sql/` ships ready-to-run local SQL scripts:
1. `schema.sql` — tables, `CHECK` constraints mirroring service byte/length limits, partial unique index preventing duplicate open reports per reporter, and append-only audit log schema.
2. `roles.sql` — creates `gallery_anon`, `gallery_user`, and `gallery_moderator` with `NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`, revokes `PUBLIC`, and grants minimal column-level permissions (`gallery_anon` cannot read `open_report_count`; `gallery_moderation_events` denies `UPDATE`/`DELETE`/`TRUNCATE`; `gallery_rate_buckets` denies all non-owner roles).
3. `rls.sql` — enables `ENABLE` and `FORCE ROW LEVEL SECURITY` on all tables using transaction-local `app.user_id`, `app.role`, and `app.initial_status` settings (missing values fail closed).

### Configurable rate limits

`GalleryRateLimiter` enforces bounded fixed-window buckets per hashed IP and per hashed actor ID, returning HTTP `429` with `Retry-After` and `X-RateLimit-*` headers. Bucket maps cap at `maxBuckets` (default `10,000`) and evict expired/oldest entries first.

| Route tier | Window | Default per IP | Default per actor | Env override |
| --- | --- | --- | --- | --- |
| `read` (`GET /v1/meta`, `/v1/items*`) | 60 s | 120 | 180 | `GALLERY_RATE_READ_PER_MIN` |
| `publish` (`POST /v1/items`) | 60 s | 5 | 5 | `GALLERY_RATE_PUBLISH_PER_MIN` |
| `report` (`POST /v1/items/:id/reports`) | 60 s | 10 | 10 | `GALLERY_RATE_REPORT_PER_MIN` |
| `moderate` (`/v1/moderation/*`) | 60 s | 60 | 60 | config object |
| `delete` (`DELETE /v1/items/:id`) | 60 s | 20 | 20 | config object |

`X-Forwarded-For` is ignored unless `GALLERY_TRUST_PROXY=true` is explicitly set behind a controlled reverse proxy.

## Free-tier assumptions and quotas

Defaults are sized conservatively to fit zero-cost / hobby tiers without automatic scaling or paid add-ons:

| Quota | Default | Rationale |
| --- | --- | --- |
| Max items per author | `25` | Prevents single-account saturation (`GALLERY_MAX_ITEMS_PER_USER`) |
| Max total active items | `500` | At worst-case 256 KiB maps, keeps payload corpus bounded below ~128 MiB; typical maps are 3–15 KiB (`GALLERY_MAX_TOTAL_ITEMS`) |
| Local JSON store file cap | `32 MiB` | Protects local disk/RAM; fails cleanly with HTTP `507` when exceeded |
| Max open reports per item / total | `50` / `2,000` | Bounds abuse queue growth |
| Audit log ring size | `5,000` events | Keeps metadata bounded without storing payloads |
| Client local gallery cap | `60` items / `4 MiB` | Fits comfortably inside browser IndexedDB quotas alongside existing settings/replays |

No paid cloud service, hosted database, CDN, object store, or external auth provider is provisioned by this repository.

## Offline and unconfigured behavior

- **Unconfigured (`VITE_GALLERY_SERVICE_URL` unset):** Runs strictly in `local-only` mode. Curated scenarios and built-in traits from `@traitverse/content` and `setupModel` are immediately browsable offline with MIT attribution. Local saves persist inside the existing `TraitverseStorage` `'settings'` store under key `gallery.local.v1` (requiring zero IndexedDB schema migrations and avoiding cross-tab upgrade blocks).
- **Configured but not opted in:** Remote calls remain blocked (`opt-in-disabled`) until the user explicitly enables the checkbox in **Service & Offline**.
- **HTTPS rule:** `normalizeGalleryServiceUrl` requires `https://` for remote origins, permits `http://` solely on loopback (`localhost`, `127.0.0.1`, `::1`), and rejects embedded credentials, query strings, and fragments.
- **Offline / unreachable:** If the browser reports `navigator.onLine === false` or a fetch fails/times out, the UI transitions to `offline`, keeps local browsing, creation, import, and play working, and **never silently queues or auto-publishes** user uploads when connectivity returns.

## Local setup (no paid resources)

```sh
# 1. Start the dependency-free local gallery service (127.0.0.1:8787)
export GALLERY_TOKEN_SECRET="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))")"
export GALLERY_INITIAL_STATUS=pending
export GALLERY_DATA_FILE=/tmp/traitverse-gallery-local.json
node services/gallery/src/main.mjs

# 2. Mint short-lived local test tokens (optional, never commit tokens)
node services/gallery/scripts/mint-dev-token.mjs author_ada user "Ada"
node services/gallery/scripts/mint-dev-token.mjs mod_lin moderator "Lin"

# 3. Verify the local service syntax and test suite
node --test services/gallery/test/*.test.mjs

# 4. Optional: test PostgreSQL schema + least-privilege roles + RLS locally
GALLERY_DB_PASSWORD="$(openssl rand -base64 24)" docker compose -f services/gallery/compose.local.yaml up -d
```

To point the web app at the local service during development, build/run with `VITE_GALLERY_SERVICE_URL=http://127.0.0.1:8787` (or enter `http://127.0.0.1:8787` under **Service & Offline**) and explicitly check **Enable opt-in remote gallery adapter**.

## Mounting the UI

Because `apps/web/src/app/AppShell.tsx` is outside this task's write scope, add a `'gallery'` tab in `AppShell.tsx` when integrating:

```tsx
import { GalleryView } from '../gallery/index'

// Inside AppShell view switch:
{view === 'gallery' && (
  <GalleryView
    onLaunchScenario={handleLaunchScenario}
    onEditScenario={handleEditScenario}
  />
)}
```

## Verification notes

- `services/gallery` syntax checks and Node `node --test` integration tests execute directly with Node 26 (zero external packages).
- `apps/web/src/gallery/gallery.test.ts` is configured for the repository's Vitest suite (`{apps,packages}/**/src/**/*.test.ts`). Because `node_modules` is absent in this headless worktree and package installation is reserved for the verifier, `pnpm lint`, `pnpm typecheck`, `pnpm build`, and `pnpm test` remain to be executed by the verifier after install.
