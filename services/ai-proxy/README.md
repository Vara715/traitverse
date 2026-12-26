# Traitverse AI proxy

Run `node services/ai-proxy/src/server.mjs` from the workspace using Node 22.12 or later. The service uses Node built-ins and the shared browser-safe checks in `packages/ai-providers/src/wire.mjs`. Include that module when packaging the proxy separately.

The default listener is loopback only. It exposes `GET /health` and `POST /v1/generate`. No upstream is enabled by default. Set the following values through the server process or deployment secret manager. Never add them to the client build or commit a credential file.

| Variable | Default | Purpose |
| --- | --- | --- |
| `AI_PROXY_HOST` | `127.0.0.1` | Listener interface |
| `AI_PROXY_PORT` | `8787` | TCP port |
| `AI_PROXY_PUBLIC_URL` | Loopback URL at the bound port with path `/v1/generate` | Exact public destination shown for consent |
| `AI_PROXY_ALLOWED_ORIGINS` | Empty | Comma-separated browser origins. Requests with unlisted origins are rejected |
| `AI_PROXY_PROVIDER_ID` | `ai-proxy` | Identifier selected by the browser |
| `AI_PROXY_UPSTREAM_URL` | Empty | Fixed HTTPS endpoint without user information, query or fragment |
| `AI_PROXY_ALLOWED_UPSTREAM_HOSTS` | Empty | Comma-separated exact hostnames. The configured upstream must match |
| `AI_PROXY_SECRETS_JSON` | Empty | Server-only JSON mapping each provider ID to a map of opaque reference IDs and credential values. The default reference is `default` |
| `AI_PROXY_ALLOW_PUBLIC_BIND` | `false` | Enable only behind TLS, authentication and network access controls |

The generic upstream receives the task, model, prompt, input and output byte limit as JSON. It must understand the [artifact formats](../../docs/ai-providers.md) and return an artifact directly. For a different protocol, use `createHttpJsonProvider` with server-side `buildHeaders`, `buildBody` and `extractText` functions and pass the handler in the `providers` map to `createProxyServer`. Upstream redirects are rejected.

The handler checks the receipt, schema, byte limits and rate limit before dispatch. It cancels work on disconnect and enforces the timeout even for handlers that ignore the signal. It blocks recognized credentials and configured values in responses. Logs contain only task, provider ID, event and status. The receipt checksum and origin policy do not authenticate callers. Restrict access to trusted clients.

Run `node --test services/ai-proxy/test/*.test.mjs` for the handler and HTTP suites.
