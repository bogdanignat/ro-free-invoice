# MCP server: connect Claude or ChatGPT to your installation

Optional. The MCP server lets an AI assistant read your invoices, customers and reports, prepare
drafts and, when you confirm, issue proformas and invoices. This page is the operator's guide; you
need Docker, not Node. Variables, tools and internals are in [`mcp/README.md`](../mcp/README.md).

1. [What it is and security notes](#what-it-is-and-security-notes)
2. [Install and first start](#install-and-first-start)
3. [Exposing HTTPS](#exposing-https)
4. [Connecting Claude and ChatGPT](#connecting-claude-and-chatgpt)
5. [Revocation and lock recovery](#revocation-and-lock-recovery)
6. [Secret rotation](#secret-rotation)
7. [Upgrading and rollback](#upgrading-and-rollback)

The commands run from the directory of `.env`, with `COMPOSE_FILE` set there as below, so no `-f` is
needed. `https://mcp.example.com` stands for your MCP address.

## What it is and security notes

A separate image, `ghcr.io/bogdanignat/ro-free-invoice-mcp`, added to the production stack by
`compose.mcp.yaml` as the service `mcp`. It needs a public HTTPS hostname of its own. It calls `app`
inside the Compose network, over the same API as the UI.

- **The Bearer API goes on.** The overlay sets `RFI_BEARER_API=on` for `app`. The application has one
  listener, so its public address then accepts the API token too, with the login throttle in front
  (README, [Security model](../README.md#security-model)).
- **`mcp` holds the application's API token** (`api_token`, the file at `AUTH_TOKEN_PATH`), which has
  owner rights. It has no PostgreSQL credentials and mounts neither the PDF volume nor the database;
  it runs read-only, as a non-root user and without capabilities.
- **The consent password is the key to it all.** Anyone with it can connect a client that reads your
  data and issues invoices. Use a long random one and keep it in a password manager; the server has
  only its hash.
- **Your data reaches the AI provider.** What a tool returns (customers, fiscal identifiers, amounts)
  goes to Claude or ChatGPT, under your agreement with that provider.
- **Exactly one reverse proxy or tunnel in front**, which overwrites `X-Forwarded-For` with the
  visitor's address. The server trusts one hop (`trust proxy` 1) and limits wrong consent passwords by
  that address. Never publish the port to the internet directly.
- **The state volume is not in the backup.** `ro-free-invoice-mcp-state` holds the authorizations, no
  fiscal data, and `backup.sh` and `restore.sh` do not touch it. `docker compose down -v` deletes it,
  together with the database. Without it, every client authorizes again.
- **Protect the three `.local/mcp-*` secret files separately**, like `.env` and the other secrets; they
  are not in the backup either.

## Install and first start

The installation must already run ([`docs/RELEASE.md`](./RELEASE.md) or the README's
[Quick start](../README.md#quick-start-self-host)) on a version that ships `compose.mcp.yaml`. From a
release bundle, copy `compose.mcp.yaml` and `compose.mcp-loopback.yaml` next to `compose.prod.yaml`.

### 1. The image

Either build it from the checkout:

```bash
image=ro-free-invoice-mcp:local
docker build -t "$image" mcp
```

or pull the release, with the version and the digest of the `-mcp` line in `image-digests.txt`:

```bash
image=ghcr.io/bogdanignat/ro-free-invoice-mcp:<version>@sha256:<digest>
docker pull "$image"
```

The commands below use `$image`, so stay in the same shell.

### 2. The secrets

Generate the values. The script asks for the consent password (hidden, at least 16 characters) and
prints to the screen only; do not redirect the output into a file:

```bash
docker run --rm -it --network none --entrypoint node "$image" scripts/gen-oauth-secrets.mjs
```

Save the consent password in your password manager. The raw `MCP_OAUTH_CLIENT_SECRET` is needed only
by a client that uses the `client_credentials` grant, and it gives access without the consent
password: keep it in the password manager too, or discard it.

Write the three `_FILE content` values to their files (bash). Each is pasted at a hidden prompt, so it
stays out of the shell history; `set -C` refuses to overwrite an existing file:

```bash
mkdir -p -m 700 .local
( umask 077; set -C; printf 'Signing secret: ';        IFS= read -rs v; echo; printf '%s' "$v" > .local/mcp-oauth-signing-secret )
( umask 077; set -C; printf 'Client secret hash: ';    IFS= read -rs v; echo; printf '%s' "$v" > .local/mcp-oauth-client-secret-hash )
( umask 077; set -C; printf 'Consent password hash: '; IFS= read -rs v; echo; printf '%s' "$v" > .local/mcp-consent-password-hash )
clear
```

The files are 0600 and the container reads them as UID 1000. If `id -u` prints another number:

```bash
sudo chown 1000:1000 .local/mcp-oauth-signing-secret .local/mcp-oauth-client-secret-hash .local/mcp-consent-password-hash
```

The API token needs nothing: `mcp` uses the application's file.

### 3. `.env`

Append `:compose.mcp.yaml` to your `COMPOSE_FILE`, whatever it already lists, and
`:compose.mcp-loopback.yaml` after it when the proxy or the tunnel runs on this host outside Docker:

```bash
# the bundled Caddy (with COMPOSE_PROFILES=proxy)
COMPOSE_FILE=compose.prod.yaml:compose.mcp.yaml
# or your own proxy or tunnel on this host
COMPOSE_FILE=compose.prod.yaml:compose.loopback.yaml:compose.mcp.yaml:compose.mcp-loopback.yaml
```

Then add:

```bash
RFI_MCP_IMAGE=ro-free-invoice-mcp
MCP_IMAGE_TAG=local
MCP_OAUTH_ISSUER=https://mcp.example.com
MCP_OAUTH_CLIENT_ID=<client id printed in step 2>
MCP_OAUTH_SIGNING_SECRET_PATH=./.local/mcp-oauth-signing-secret
MCP_OAUTH_CLIENT_SECRET_HASH_PATH=./.local/mcp-oauth-client-secret-hash
MCP_CONSENT_PASSWORD_HASH_PATH=./.local/mcp-consent-password-hash
```

For a release image: `RFI_MCP_IMAGE=ghcr.io/bogdanignat/ro-free-invoice-mcp` and
`MCP_IMAGE_TAG=<version>@sha256:<digest>`. `MCP_OAUTH_ISSUER` is the public origin, without a path or a
trailing slash, also when the proxy reaches the server on loopback. `MCP_LOOPBACK_PORT` changes the
host port, `3110` by default. Check the result; it prints nothing when it is valid:

```bash
docker compose config --quiet
```

### 4. Start

On a running stack:

```bash
docker compose up -d --no-deps app mcp
```

This recreates `app` once, with `RFI_BEARER_API=on` (a short interruption), and starts `mcp`.
`--no-deps` matters: without it Compose also starts `migrate` again, which refuses while `app` runs.

On a stopped stack or a new installation, start everything:

```bash
docker compose up -d
```

`mcp` must become `healthy` (its check is `/health` on port 3110):

```bash
docker compose ps mcp
docker compose logs --tail=50 mcp
```

### 5. Smoke test

After the hostname works ([Exposing HTTPS](#exposing-https)), run the OAuth and MCP flow from the
image:

```bash
printf 'Consent password: '; IFS= read -rs MCP_SMOKE_CONSENT_PASSWORD; echo; export MCP_SMOKE_CONSENT_PASSWORD
docker run --rm -e MCP_SMOKE_CONSENT_PASSWORD --entrypoint node "$image" scripts/oauth-smoke.mjs --base-url https://mcp.example.com
unset MCP_SMOKE_CONSENT_PASSWORD
```

Every line must be `PASS`. To test before the hostname exists, with `compose.mcp-loopback.yaml`, add
`--network host` to `docker run` and use `--base-url http://127.0.0.1:3110`.

**Clean up after it.** The test creates one authorization (a "family") and ends by revoking it, so
after a full `PASS` the list shows it as `revoked(reuse)`:

```bash
docker compose exec mcp node dist/cli/oauthRevoke.js
```

A run that failed midway can leave it `active`: revoke that one family, created at the time of the
test, as in [Revocation](#revocation-and-lock-recovery).

## Exposing HTTPS

The MCP server needs a hostname of its own, on HTTPS, reachable from the internet: Claude and ChatGPT
connect from their own servers, not from your computer. Choose one way.

**The bundled Caddy.** Add a site to `Caddyfile`; Caddy gets the certificate and overwrites
`X-Forwarded-For` by itself:

```caddy
mcp.example.com {
  reverse_proxy mcp:3110
}
```

```bash
docker compose up -d --no-deps --force-recreate caddy
```

**Your own proxy on this host**, with `compose.mcp-loopback.yaml`. Caddy:

```caddy
mcp.example.com {
  reverse_proxy 127.0.0.1:3110
}
```

nginx:

```nginx
server {
  listen 443 ssl;
  http2 on;
  server_name mcp.example.com;
  ssl_certificate     /etc/ssl/mcp.example.com/fullchain.pem;
  ssl_certificate_key /etc/ssl/mcp.example.com/privkey.pem;

  location / {
    proxy_pass http://127.0.0.1:3110;
    proxy_http_version 1.1;
    proxy_buffering off;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $remote_addr;
  }
}
```

Traefik overwrites `X-Forwarded-For` by default; one that runs in Docker cannot reach the host's
loopback and needs `mcp` attached to its network, with your own override file.

**Cloudflare Tunnel.** Run `cloudflared` on the host, with `compose.mcp-loopback.yaml`, and point the
public hostname at `http://127.0.0.1:3110`. This is the recommended way: in Docker, on the project's
network, it would reach the service as `http://mcp:3110`, but also `app` and `db`.

On Cloudflare, for the MCP hostname:

- **No Cloudflare Access, nor any other login proxy.** Claude and ChatGPT cannot pass it. The
  authentication is the MCP server's own OAuth. The application's hostname can keep its protection.
- **Skip the bot and WAF challenges.** Add a custom WAF rule with the action Skip on
  `http.host eq "mcp.example.com"`, before the others, and exclude the hostname from the blocking of AI
  bots. Bot Fight Mode applies to the whole zone and such a rule does not skip it: if it blocks the
  connector, turning it off is the only way.
- The security events of the hostname must show no challenge or block on `/.well-known/*`,
  `/register`, `/authorize`, `/token` and `/mcp`.

Whichever you choose, keep a single hop: with a second proxy in front of the first, the password limit
counts the address of that proxy, shared by everyone behind it.

## Connecting Claude and ChatGPT

The address is the same for every client: `https://mcp.example.com/mcp`.

- **Claude:** Settings → Connectors → Add custom connector. Enter the address and leave the OAuth
  client fields empty.
- **ChatGPT:** add a custom connector (on some plans this needs the developer mode), with the address
  above and OAuth as the authentication.

Menu names and the plans that allow custom connectors change; follow the client's own help.

The client registers itself (Dynamic Client Registration) and opens the server's consent page in your
browser. Check the name and the address it returns to, enter the **consent password** and approve. You
enter it once per connection: the client renews its access by itself, for at most 90 days, then asks
again.

When no other client has to connect, you can set `MCP_OAUTH_ALLOW_DCR=false` in `.env` and run
`docker compose up -d --no-deps mcp`; the registered ones keep working.

Issuing an invoice is final and takes a number from the series. The assistant is told to ask for your
confirmation: read what it is about to issue, and keep the client's own approval of write tools on. An
issued invoice is not submitted to e-Factura; you do that in the application.

## Revocation and lock recovery

Removing the connector in Claude or ChatGPT does not revoke it here. Stop the server, revoke, start:

```bash
docker compose stop mcp
docker compose run --rm --no-deps mcp node dist/cli/oauthRevoke.js                         # list
docker compose run --rm --no-deps mcp node dist/cli/oauthRevoke.js --family <id>           # dry-run
docker compose run --rm --no-deps mcp node dist/cli/oauthRevoke.js --family <id> --apply   # revoke one
docker compose run --rm --no-deps mcp node dist/cli/oauthRevoke.js --all --apply           # or revoke all
docker compose up -d --no-deps mcp
```

A revoked client has to pass the consent page again. If the consent password itself leaked, change it
too ([Secret rotation](#secret-rotation)), before starting again.

**`oauth-state.lock` is held.** The lock keeps a second process off the state. After a crash the same
container takes its own old lock over, but a recreated one, or the `run` above, refuses and names the
owner. Stop the server, check that nothing else uses the volume, then delete the lock:

```bash
docker compose stop mcp
docker ps --filter volume=ro-free-invoice-mcp-state        # must list no container
docker compose run --rm --no-deps --entrypoint rm mcp /data/oauth-state.lock
docker compose up -d --no-deps mcp
```

If the message names `oauth-state.lock.takeover`, delete that file the same way.

**`oauth-state.dirty` exists.** A revocation could not be written (a full disk, for example), so the
server refuses to start. Make room on the disk, then revoke everything, which also clears the mark.
Never delete it by hand:

```bash
docker compose stop mcp
docker compose run --rm --no-deps mcp node dist/cli/oauthRevoke.js --all --apply
docker compose up -d --no-deps mcp
```

Do the same before the next start if `docker compose logs mcp` shows `oauth_dirty_mark_failed`, and
after putting back an old copy of the state volume, which would revive the families revoked since.
The details are in [`mcp/README.md`](../mcp/README.md#oauth-state-lock-and-revocation).

## Secret rotation

The secrets are read at startup. For new values run `gen-oauth-secrets.mjs` again (step 2 above) and
use **only** the line of the secret you rotate; `MCP_OAUTH_CLIENT_ID` stays. Delete the old file
(`rm -f`), then write the new one with the command of step 2, `chown` included. `--force-recreate` is
required: a plain `up -d` does not notice new file content, and a restart keeps the old file mounted.

| Secret | Steps | What stops working |
| --- | --- | --- |
| Signing secret (`mcp-oauth-signing-secret`) | 1. `docker compose stop mcp`<br>2. write the file<br>3. `docker compose run --rm --no-deps mcp node dist/cli/oauthRevoke.js --all --apply`<br>4. `docker compose up -d --no-deps --force-recreate mcp` | every connection; the clients register and authorize again. Step 3 is required: the new secret alone does not cut the refresh tokens |
| Consent password hash (`mcp-consent-password-hash`) | write the file, then `docker compose up -d --no-deps --force-recreate mcp` | the old password, for new authorizations. The existing connections stay: revoke them too if the password leaked |
| Client secret hash (`mcp-oauth-client-secret-hash`) | write the file, then `docker compose up -d --no-deps --force-recreate mcp` | the old raw secret of the static client. Its access tokens live on for up to an hour, unless you also run `--all --apply` with the server stopped |
| API token (`AUTH_TOKEN_PATH`) | write the file (below), then `docker compose up -d --no-deps --force-recreate app mcp` | the old token and every browser session, which unlocks again with the new one. The MCP connections stay |

The API token is shared, so `app` and `mcp` are recreated together. Generate it straight into its file,
where `<path>` is the value of `AUTH_TOKEN_PATH`:

```bash
( umask 077; rm -f <path>; openssl rand -hex 32 > <path> )
sudo chown 1000:1000 <path>      # only if your UID is not 1000
```

## Upgrading and rollback

While `app` is stopped, for an upgrade, a backup or a restore, `mcp` stays up and its tools answer with
an error. Both images come from the same commit: move them together.

**From a git checkout:** `scripts/production/deploy.sh`, as before. It sees `compose.mcp.yaml` in
`COMPOSE_FILE` and then:

- refuses before changing anything unless `mcp` is healthy on the image `.env` names and `app` runs
  with `RFI_BEARER_API=on`, so the first start is always by hand (above);
- builds both images on the same commit, then writes `IMAGE_TAG` and `MCP_IMAGE_TAG` together;
- starts `mcp` last, after `app` is ready. If only `mcp` fails, only `mcp` goes back to its previous
  image: `app` stays up on the new version, no database restore is needed, the exit is non-zero and the
  next run retries `mcp` alone.

**From a release bundle:** follow [Upgrade](./RELEASE.md#upgrade), the manual procedure with its backup
first, and where it changes `IMAGE_TAG` set `MCP_IMAGE_TAG` too, both from the new `image-digests.txt`,
before `pull` and `up -d`. Copy the new `compose.mcp.yaml` and `compose.mcp-loopback.yaml` as well.

**Only the MCP server**, forward or back to a previous image: set `MCP_IMAGE_TAG` in `.env`, then

```bash
docker compose pull mcp            # a registry image only; a local tag must already exist
docker compose up -d --no-deps mcp
```

`app` and the database are not touched, and the authorizations stay.

**Stop it for a while:** `docker compose stop mcp`.

**Turn it off for good:**

1. While `.env` still names the overlay, remove the container: `docker compose rm --stop --force mcp`.
2. Remove `:compose.mcp.yaml` and `:compose.mcp-loopback.yaml` from `COMPOSE_FILE`.
3. Recreate the application: `docker compose up -d --no-deps app`. `RFI_BEARER_API` is `off` again,
   unless `.env` sets it.
4. Remove the hostname from the proxy or the tunnel.

The volume stays, so turning the server on again finds the authorizations. To delete them, which cannot
be undone: `docker volume rm ro-free-invoice-mcp-state`.
