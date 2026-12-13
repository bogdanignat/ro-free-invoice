# MCP server

The optional MCP server of RO Free Invoice: a remote server (Streamable HTTP, MCP TypeScript SDK v2)
that lets Claude, ChatGPT and other MCP clients work with one installation. It is a separate npm
package (Node 24, not part of the root pnpm workspace) with its own image,
`ghcr.io/bogdanignat/ro-free-invoice-mcp`.

Installing and running it: [`docs/MCP.md`](../docs/MCP.md). This page is the technical reference.

- It talks to the application only over HTTP, on `/api/*`, with the application's API token. It has
  no access to PostgreSQL or to the PDF files. The client's OAuth token never reaches the
  application, and the application's token never reaches the client.
- It is its own OAuth 2.1 authorization server: authorization code with PKCE (`S256` only), a
  consent page protected by a password, refresh token rotation, and Dynamic Client Registration
  (DCR, RFC 7591).
- It publishes the protected resource metadata (RFC 9728) and the authorization server metadata
  (RFC 8414) under `/.well-known/`, and binds tokens to one resource (RFC 8707).
- `POST /mcp` is stateless: it serves the `2026-07-28` protocol and answers older clients through a
  session-free fallback.

| Route | Purpose |
| --- | --- |
| `POST /mcp` | MCP requests; needs an OAuth access token |
| `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server` (both also with the `/mcp` suffix), `/.well-known/openid-configuration` | discovery; the last is an alias of the OAuth metadata, not OpenID Connect |
| `POST /register` | Dynamic Client Registration |
| `GET`, `POST /authorize` | consent page |
| `POST /token` | `authorization_code`, `refresh_token`, `client_credentials` |
| `GET /health` | liveness, `{"ok":true}`, no data |

## Environment variables

Read and validated once at startup (`src/auth/config.ts`); a missing or malformed value stops the
server.

Required:

| Variable | Meaning |
| --- | --- |
| `MCP_OAUTH_ISSUER` | the public origin of this server, e.g. `https://mcp.example.com`: no path, query or credentials. `http://` is accepted only on a loopback host. The OAuth resource is always `${MCP_OAUTH_ISSUER}/mcp`; there is no separate setting for it |
| `MCP_OAUTH_CLIENT_ID` | the id of the static OAuth client, printed by `gen-oauth-secrets.mjs`; not a secret |
| `APP_PUBLIC_ORIGIN` | the application's `PUBLIC_ORIGIN`. `Host`, `X-Forwarded-Host`, `X-Forwarded-Proto` and, on writes, `Origin` are sent from it, because the application refuses any other |

With a default:

| Variable | Default | Meaning |
| --- | --- | --- |
| `APP_API_URL` | `http://app:3000` | the application's internal address, an origin |
| `MCP_PORT` | `3110` | listening port |
| `MCP_STATE_DIR` | `/data` | directory of the OAuth state; it must exist and be writable |
| `MCP_OAUTH_TOKEN_TTL` | `3600` | access token lifetime, seconds |
| `MCP_OAUTH_REFRESH_TTL` | `2592000` | refresh token lifetime, seconds, renewed at each rotation (30 days; 90 days after the authorization at the latest) |
| `MCP_OAUTH_CODE_TTL` | `60` | authorization code lifetime, seconds |
| `MCP_OAUTH_CLIENT_EPOCH` | `1` | a different value invalidates every client registered through DCR |
| `MCP_OAUTH_ALLOW_DCR` | `true` | `false` refuses new registrations; the registered clients keep working |
| `MCP_OAUTH_EXTRA_REDIRECT_URIS` | empty | redirect URIs allowed for DCR clients in addition to the built-in ones |
| `MCP_OAUTH_STATIC_REDIRECT_URIS` | the built-in list | replaces the redirect URIs of the static client |
| `MCP_ALLOWED_ORIGINS` | `https://claude.ai`, `https://claude.com`, `https://chatgpt.com`, `https://vertexaisearch.cloud.google.com` | replaces the browser origins accepted on `/mcp`; a request without `Origin` is not affected |

The lists are comma-separated. The built-in redirect URIs are the callbacks of Claude, ChatGPT and
Vertex AI Search (`src/auth/redirectPolicy.ts`); DCR clients may also use a loopback redirect URI.
The numbers are positive integers, and an empty value is an error, not "unset".

`compose.mcp.yaml` sets `APP_PUBLIC_ORIGIN` from `PUBLIC_ORIGIN`, fixes `APP_API_URL` and
`MCP_STATE_DIR`, leaves `MCP_PORT` at the image's value and passes the optional ones through only
when they are set in `.env`.

## Secret files

The values never sit in an environment variable: each `*_FILE` variable names a file (a Docker
secret). A file that is missing, unreadable, too short or malformed stops the server.

| Variable | Content |
| --- | --- |
| `MCP_OAUTH_SIGNING_SECRET_FILE` | base64 of at least 32 random bytes |
| `MCP_OAUTH_CLIENT_SECRET_HASH_FILE` | SHA-256 of the static client's secret, 64 hex characters |
| `MCP_CONSENT_PASSWORD_HASH_FILE` | SHA-256 of the consent password, 64 hex characters |
| `APP_API_TOKEN_FILE` | the application's API token (the file of its `AUTH_TOKEN_FILE`), at least 32 characters |

`scripts/gen-oauth-secrets.mjs` asks for a consent password (at least 16 characters) and prints the
client id, the content of the first three files and the raw client secret. It writes nothing to disk.
The stored hash is a plain SHA-256, so use a long random password.

`scripts/oauth-smoke.mjs --base-url <url>` runs the whole OAuth and MCP flow against a running
server, with the consent password in `MCP_SMOKE_CONSENT_PASSWORD`. It needs DCR on, and the
application reachable for its one tool call (`issuer_get`, read-only). Both scripts are in the image
and use only Node built-ins; the commands are in [`docs/MCP.md`](../docs/MCP.md).

The raw client secret is needed only for the `client_credentials` grant. Whoever holds it gets
access tokens without the consent page; DCR clients are refused that grant.

## OAuth state, lock and revocation

One process, one replica. `MCP_STATE_DIR` holds:

| File | Meaning |
| --- | --- |
| `oauth-state.json` | the global revocation generation and the refresh token families, mode 0600. Only SHA-256 hashes of refresh secrets: no raw token, key or password. Replaced atomically. Missing means empty; corrupt, of an unknown version or of an invalid schema stops the startup and the file is left untouched |
| `oauth-state.lock` | held by the running server, or by `oauth:revoke --apply`: owner, pid and host |
| `oauth-state.armed` | empty file made at startup, so the mark below can be set by a rename even on a full disk |
| `oauth-state.dirty` | a revocation may be missing from `oauth-state.json`; the server refuses to start |

### Tokens

- A family is one authorization. Its refresh token expires after `MCP_OAUTH_REFRESH_TTL` without a
  rotation and 90 days after the authorization at the latest. At most 100 families are active; the
  next authorization is answered `503 temporarily_unavailable`.
- **Rotation and reuse detection:** every refresh returns a new refresh token. A token that was
  already used revokes the whole family, its access tokens included, at once. This is strict on
  purpose: two concurrent refreshes with one token also end in a revoked family, and the client has
  to authorize again.
- An access token carries the generation and its family, and both are checked on every request.
- Registered clients are not stored: a DCR `client_id` is signed with a key derived from the signing
  secret. One client cannot be deleted on its own, but it is worthless without the consent password.

### Consent password throttle

Ten wrong passwords per IP address or thirty in total, in a 15-minute window, answer
`429 too_many_requests` until the window ends; the correct password is refused too. The counters are
in memory. The address is the last one in `X-Forwarded-For` (`trust proxy` is 1), hence the
requirement of exactly one proxy that sets it.

### Revocation

There is no revocation endpoint, only the `oauth:revoke` CLI (`dist/cli/oauthRevoke.js`), on the same
`MCP_STATE_DIR`. Without `--apply` it writes nothing. `--apply` takes the lock, so it needs the
server stopped, and the server does not start while the CLI holds it.

```bash
npm run oauth:revoke                              # list the families and the generation
npm run oauth:revoke -- --family <id> [--apply]   # one authorization
npm run oauth:revoke -- --all [--apply]           # all of them, and a new generation
```

`--all` is the only one that also cuts `client_credentials` access tokens. In Docker, use the
commands in [`docs/MCP.md`](../docs/MCP.md#revocation-and-lock-recovery).

### The lock

On SIGTERM or SIGINT the server stops accepting, waits for the active requests and the queued writes
(10 seconds, then it cuts the connections and waits 10 more), removes the lock and exits 0. It exits
1 and leaves the lock and the dirty mark when the state could not be written.

A lock left by a crash is taken over only when its owner is certainly dead: same host (in Docker, the
same container) and a pid that no longer exists, or is the current process's own. Anything else is
refused, with the owner named. After checking that no server and no `oauth:revoke` runs, delete
`oauth-state.lock`, and `oauth-state.lock.takeover` if the message names it. The lock is made with a
hard link, so the directory must be on a file system that supports them.

### The dirty mark

A detected reuse takes effect in memory even when the disk refuses the write. The server then sets
`oauth-state.dirty` and never clears it, not even after a later successful write. While it exists the
server does not start and the CLI refuses everything but `--all`:

1. Make `MCP_STATE_DIR` writable again (free space, mount).
2. With the server stopped, run `oauth:revoke --all --apply`. It removes the mark only once the
   revocation is safely on disk.
3. Start the server. Every client authorizes again.

Do not delete the mark by hand. If the log shows `oauth_dirty_mark_failed`, the mark itself could not
be set: do the same three steps before the next start.

### Rotating the signing secret

A new signing secret invalidates the access tokens and the DCR clients, but **not** the stored refresh
token families. Rotate it with the server stopped and run `oauth:revoke --all --apply` before
starting again. To make only the DCR clients register again, change `MCP_OAUTH_CLIENT_EPOCH`.

## Tools

The tool titles, descriptions and messages are in Romanian. A tool whose plugin is off in
`RFI_PLUGINS` answers that the module is not active. A result over 150,000 characters is shortened
and says so (`truncated: true`).

**Read-only** (`readOnlyHint: true`):

| Area | Tools |
| --- | --- |
| Issuer, customers | `issuer_get`, `customers_list`, `customers_get` |
| Catalog | `catalog_document_series`, `catalog_units`, `catalog_vat_regimes`, `catalog_reference_data`, `catalog_product_presets` |
| Drafts, proformas | `drafts_list`, `drafts_get`, `drafts_totals_preview`, `proformas_list`, `proformas_get` |
| Invoices | `invoices_list`, `invoices_get`, `invoices_register`, `invoices_corrections`, `invoices_payments`, `corrections_get` |
| Reports | `reports_revenue`, `reports_collections` |
| e-Factura | `efactura_connection`, `efactura_invoice_submissions`, `efactura_correction_submissions`, `efactura_candidates`, `efactura_received_list`, `efactura_received_get`, `efactura_received_status` |
| Company lookup | `lookup_availability`, `company_lookup`, `company_search` |

Received invoices come without the supplier's payment accounts, and IBANs and card numbers in their
text are masked.

**Write:**

| Area | Tools |
| --- | --- |
| Customers, presets | `customers_create`, `product_presets_create`, `product_presets_update` |
| Drafts | `drafts_create`\*, `drafts_update`, `drafts_delete`, `drafts_line_add`, `drafts_line_update`, `drafts_line_delete` |
| Proformas | `drafts_issue_proforma`\*, `proformas_issue`\*, `proformas_create_draft_invoice`\* |
| Invoices | `drafts_issue_invoice`\*, `proformas_issue_invoice`\* |

\* `idempotencyKey` is required: repeating the request with the same key creates nothing twice.

- **Issuing an invoice is final.** It takes a number from the series and the invoice can no longer be
  edited or deleted; the correction is a storno, made in the application. The tool descriptions ask
  the model to read the document first and to get the user's explicit confirmation, but that is an
  instruction to the model, not a check of the server.
- **Issuing does not submit to e-Factura.** The invoice stays `not_sent` until a person submits it in
  the application.
- Nothing is retried automatically. After a network error, a timeout or a 5xx, the message says that
  the operation may already be done and how to check.

**Without a tool, on purpose:** issuing an invoice directly, without a draft or a proforma
(`POST /api/invoices`), submitting to e-Factura and reconciling, recording payments, storno, the
settings, editing or deleting customers, deleting product presets, and file downloads (PDF, XML, ZIP).
The drift test refuses any other write route.

**Audit:** every write logs JSON lines on stdout with `event: "audit"`: `attempt`, then `success`,
`failure` or `uncertain`, with the same `correlationId`, the tool, the resource ids, the status and
`clientRef` (a short hash of the OAuth client id). No bodies, names, fiscal identifiers, keys or
tokens.

## Tests & OpenAPI drift

From the repository root, in the verifier container, as `.github/workflows/verify.yaml` does:

```bash
scripts/verify-docker.sh run "cd mcp && npm ci && npm run typecheck && npm test && npm run build"
```

The tests reach no real service: the application is simulated in the process.

`openapi/rfi-openapi.json` is the snapshot of the application's API. `src/catalog.drift.test.ts`
compares it with the tools (method, path, parameters, types): a new `GET` route needs a tool or an
entry with its reason in `src/test-support/openapiExclusions.ts`. After a change of the API,
regenerate it with `node mcp/scripts/export-openapi.ts` (it needs the root dependencies) and commit it:

```bash
scripts/verify-docker.sh run "node mcp/scripts/export-openapi.ts"
```

A new domain is `src/domains/<name>/index.ts`, exporting a `ToolDef[]` made with `readTool` or
`writeTool`, added to `src/tools.ts`.
