# Traitverse Local Gallery Service

Optional, dependency-free Node.js reference service for the opt-in Traitverse gallery. Runs entirely on loopback (`127.0.0.1`) with zero external dependencies and zero paid cloud resources.

See [docs/gallery.md](../../docs/gallery.md) for full architecture, free-tier quotas, offline behavior, security model, and RLS documentation.

## Quick start (local only)

1. Generate an ephemeral local signing secret (32+ bytes) in your shell:

```sh
export GALLERY_TOKEN_SECRET="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))")"
export GALLERY_INITIAL_STATUS=pending
export GALLERY_DATA_FILE=/tmp/traitverse-gallery-local.json
```

2. Start the local service (listens strictly on `127.0.0.1:8787`):

```sh
node services/gallery/src/main.mjs
```

3. Optionally mint short-lived local test tokens (never commit tokens):

```sh
# Regular author token
node services/gallery/scripts/mint-dev-token.mjs author_ada user "Ada"

# Moderator token
node services/gallery/scripts/mint-dev-token.mjs mod_lin moderator "Lin"
```

4. Run the service test suite and syntax checks:

```sh
node services/gallery/src/main.mjs # manual start
node --test services/gallery/test/*.test.mjs
```

## Optional local PostgreSQL RLS verification

To test the SQL schema, least-privilege roles, and row-level security policies locally:

```sh
GALLERY_DB_PASSWORD="$(openssl rand -base64 24)" docker compose -f services/gallery/compose.local.yaml up -d
```

SQL scripts load in order: `01-schema.sql`, `02-roles.sql`, `03-rls.sql`.
