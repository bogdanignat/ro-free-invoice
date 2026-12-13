import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';

import { createApp } from '../../app.js';
import { clientRefOf } from '../../lib/clientRef.js';
import { FakeAppApi } from '../../test-support/fakeAppApi.js';
import { inputs } from '../../test-support/writeFixtures.js';
import { createFamily } from '../refreshTokens.js';
import { oauthStore } from '../oauthState.js';

const REDIRECT_URI = 'http://127.0.0.1:8765/callback';
const CONSENT_PASSWORD = 'test-consent-password';
const STATIC_CLIENT_SECRET = 'test-secret';

let server: Server;
let baseUrl: string;

function sha256Base64Url(input: string): string {
  return createHash('sha256').update(input).digest('base64url');
}

interface RegisteredClient {
  client_id: string;
  client_secret?: string;
}

async function registerClient(overrides: Record<string, unknown> = {}): Promise<RegisteredClient> {
  const res = await fetch(`${baseUrl}/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'test-app',
      redirect_uris: [REDIRECT_URI],
      token_endpoint_auth_method: 'client_secret_post',
      ...overrides,
    }),
  });
  expect(res.status).toBe(201);
  return res.json() as Promise<RegisteredClient>;
}

function scrapeFormToken(html: string): string {
  const match = html.match(/name="form_token" value="([^"]+)"/);
  if (!match) throw new Error(`no form_token found in: ${html.slice(0, 300)}`);
  return match[1];
}

async function postToken(body: Record<string, string>): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** Runs the full authorize dance (GET consent page -> POST consent) and returns the issued code. */
async function obtainCode(
  clientId: string,
  challenge: string,
  redirectUri: string = REDIRECT_URI,
  extra: Record<string, string> = {},
): Promise<{ code: string; location: URL }> {
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope: 'mcp:tools',
    state: 'test-state',
    ...extra,
  });
  const getRes = await fetch(`${baseUrl}/authorize?${query.toString()}`);
  expect(getRes.status).toBe(200);
  const html = await getRes.text();
  const formToken = scrapeFormToken(html);

  const postBody = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope: 'mcp:tools',
    state: 'test-state',
    ...extra,
    form_token: formToken,
    consent_password: CONSENT_PASSWORD,
  });
  const postRes = await fetch(`${baseUrl}/authorize`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: postBody.toString(),
  });
  expect(postRes.status).toBe(302);
  const location = new URL(postRes.headers.get('location') ?? '');
  const code = location.searchParams.get('code');
  if (!code) throw new Error(`no code in redirect: ${location.toString()}`);
  return { code, location };
}

beforeAll(async () => {
  const app = createApp({ createClient: () => new FakeAppApi({ '/api/customers': { id: 'c9' } }) });
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('expected AddressInfo');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
});

describe('oauthFlow (HTTP)', () => {
  it('full flow: register -> authorize GET -> consent POST -> code -> token -> 200 with both tokens', async () => {
    const client = await registerClient();
    const verifier = randomBytes(32).toString('base64url');
    const challenge = sha256Base64Url(verifier);

    const { code } = await obtainCode(client.client_id, challenge);

    const { status, body } = await postToken({
      grant_type: 'authorization_code',
      client_id: client.client_id,
      client_secret: client.client_secret!,
      code,
      code_verifier: verifier,
      redirect_uri: REDIRECT_URI,
    });

    expect(status).toBe(200);
    expect(typeof body.access_token).toBe('string');
    expect(typeof body.refresh_token).toBe('string');
  });

  it('client_credentials with a DCR client -> unauthorized_client (regression guard: /register must never bypass consent)', async () => {
    const client = await registerClient();

    const { status, body } = await postToken({
      grant_type: 'client_credentials',
      client_id: client.client_id,
      client_secret: client.client_secret!,
    });

    expect(status).toBe(400);
    expect(body.error).toBe('unauthorized_client');
  });

  it('client_credentials with the static client -> 200 (Pi and the model APIs depend on this)', async () => {
    const { status, body } = await postToken({
      grant_type: 'client_credentials',
      client_id: 'test-client',
      client_secret: STATIC_CLIENT_SECRET,
    });

    expect(status).toBe(200);
    expect(typeof body.access_token).toBe('string');
  });

  it('redirect_uri differing between /authorize and /token -> invalid_grant', async () => {
    const client = await registerClient();
    const verifier = randomBytes(32).toString('base64url');
    const challenge = sha256Base64Url(verifier);

    const { code } = await obtainCode(client.client_id, challenge);

    const { status, body } = await postToken({
      grant_type: 'authorization_code',
      client_id: client.client_id,
      client_secret: client.client_secret!,
      code,
      code_verifier: verifier,
      redirect_uri: `${REDIRECT_URI}/`,
    });

    expect(status).toBe(400);
    expect(body.error).toBe('invalid_grant');
  });

  it('code_challenge_method=plain -> 302 error redirect', async () => {
    const client = await registerClient();
    const verifier = randomBytes(32).toString('base64url');

    const query = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      code_challenge: verifier,
      code_challenge_method: 'plain',
      scope: 'mcp:tools',
      state: 'test-state',
    });
    const res = await fetch(`${baseUrl}/authorize?${query.toString()}`, { redirect: 'manual' });

    expect(res.status).toBe(302);
    const location = new URL(res.headers.get('location') ?? '');
    expect(location.searchParams.get('error')).toBe('invalid_request');
  });

  it('missing code_challenge -> 302 error redirect', async () => {
    const client = await registerClient();

    const query = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      code_challenge_method: 'S256',
      scope: 'mcp:tools',
      state: 'test-state',
    });
    const res = await fetch(`${baseUrl}/authorize?${query.toString()}`, { redirect: 'manual' });

    expect(res.status).toBe(302);
    const location = new URL(res.headers.get('location') ?? '');
    expect(location.searchParams.get('error')).toBe('invalid_request');
  });

  it('wrong consent password -> 401 and no Location header', async () => {
    const client = await registerClient();
    const verifier = randomBytes(32).toString('base64url');
    const challenge = sha256Base64Url(verifier);

    const query = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      scope: 'mcp:tools',
      state: 'test-state',
    });
    const getRes = await fetch(`${baseUrl}/authorize?${query.toString()}`);
    const formToken = scrapeFormToken(await getRes.text());

    const postBody = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      scope: 'mcp:tools',
      state: 'test-state',
      form_token: formToken,
      consent_password: `wrong-${CONSENT_PASSWORD}`,
    });
    const postRes = await fetch(`${baseUrl}/authorize`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: postBody.toString(),
    });

    expect(postRes.status).toBe(401);
    expect(postRes.headers.get('location')).toBeNull();
  });

  it('tampered form_token -> 400', async () => {
    const client = await registerClient();
    const verifier = randomBytes(32).toString('base64url');
    const challenge = sha256Base64Url(verifier);

    const query = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      scope: 'mcp:tools',
      state: 'test-state',
    });
    const getRes = await fetch(`${baseUrl}/authorize?${query.toString()}`);
    const formToken = scrapeFormToken(await getRes.text());
    const tamperedFormToken = `${formToken.slice(0, -1)}x`;

    const postBody = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      scope: 'mcp:tools',
      state: 'test-state',
      form_token: tamperedFormToken,
      consent_password: CONSENT_PASSWORD,
    });
    const postRes = await fetch(`${baseUrl}/authorize`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: postBody.toString(),
    });

    expect(postRes.status).toBe(400);
  });

  it('unknown client_id at /authorize -> 400 invalid_client, direct JSON not a redirect', async () => {
    const query = new URLSearchParams({
      client_id: 'this-client-id-was-never-issued',
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      code_challenge: 'whatever-challenge',
      code_challenge_method: 'S256',
      scope: 'mcp:tools',
    });
    const res = await fetch(`${baseUrl}/authorize?${query.toString()}`, { redirect: 'manual' });

    expect(res.status).toBe(400);
    expect(res.headers.get('location')).toBeNull();
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.error).toBe('invalid_client');
  });

  it('POST /register with a policy-violating redirect URI -> 400', async () => {
    const res = await fetch(`${baseUrl}/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'evil-app',
        redirect_uris: ['https://evil.test/callback'],
      }),
    });

    expect(res.status).toBe(400);
  });

  it('consent page CSP: claude.ai client -> form-action carries the origin, not the callback path', async () => {
    const claudeRedirectUri = 'https://claude.ai/api/mcp/auth_callback';
    const client = await registerClient({ redirect_uris: [claudeRedirectUri] });

    const query = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: claudeRedirectUri,
      response_type: 'code',
      code_challenge: 'whatever-challenge',
      code_challenge_method: 'S256',
      scope: 'mcp:tools',
      state: 'test-state',
    });
    const res = await fetch(`${baseUrl}/authorize?${query.toString()}`);

    expect(res.status).toBe(200);
    const csp = res.headers.get('content-security-policy');
    expect(csp).toContain("form-action 'self' https://claude.ai");
    expect(csp).not.toContain('/api/mcp/auth_callback');
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('consent page CSP: loopback client -> form-action carries scheme+host+ephemeral port', async () => {
    const client = await registerClient({ redirect_uris: [REDIRECT_URI] });

    const query = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      code_challenge: 'whatever-challenge',
      code_challenge_method: 'S256',
      scope: 'mcp:tools',
      state: 'test-state',
    });
    const res = await fetch(`${baseUrl}/authorize?${query.toString()}`);

    expect(res.status).toBe(200);
    const csp = res.headers.get('content-security-policy');
    expect(csp).toContain("form-action 'self' http://127.0.0.1:8765");
    expect(csp).not.toContain('/callback');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('CR/LF injection in a redirect_uri never reaches the CSP header: rejected at /register (policy) before it can', async () => {
    const res = await fetch(`${baseUrl}/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'crlf-attempt',
        redirect_uris: ['https://claude.ai/api/mcp/auth_callback\r\nX-Injected: evil'],
      }),
    });

    // isPolicyAllowed strips no CR/LF itself, but the mutated string no
    // longer exact-matches the vendor allowlist entry, so registration
    // fails outright -- the value can never become a registered
    // redirect_uri, let alone reach resolveClientAndRedirect/CSP.
    expect(res.status).toBe(400);
  });

  it('CR/LF injection in a requested redirect_uri never reaches the CSP header: rejected at phase-1 match', async () => {
    const client = await registerClient({ redirect_uris: [REDIRECT_URI] });

    const query = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: `${REDIRECT_URI}\r\nX-Injected: evil`,
      response_type: 'code',
      code_challenge: 'whatever-challenge',
      code_challenge_method: 'S256',
      scope: 'mcp:tools',
      state: 'test-state',
    });
    const res = await fetch(`${baseUrl}/authorize?${query.toString()}`, { redirect: 'manual' });

    // Not a registered URI for this client (redirectUriMatches fails), so
    // phase 1 rejects it directly -- no consent page is rendered at all.
    expect(res.status).toBe(400);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.error).toBe('invalid_request');
  });

  it('all three .well-known paths return the AS document with code_challenge_methods_supported: ["S256"]', async () => {
    const paths = [
      '/.well-known/oauth-authorization-server',
      '/.well-known/oauth-authorization-server/mcp',
      '/.well-known/openid-configuration',
    ];

    for (const path of paths) {
      const res = await fetch(`${baseUrl}${path}`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.code_challenge_methods_supported).toEqual(['S256']);
    }
  });
});

interface Session {
  client: RegisteredClient;
  access: string;
  refresh: string;
}

async function startSession(): Promise<Session> {
  const client = await registerClient();
  const verifier = randomBytes(32).toString('base64url');
  const { code } = await obtainCode(client.client_id, sha256Base64Url(verifier));
  const { status, body } = await postToken({
    grant_type: 'authorization_code',
    client_id: client.client_id,
    client_secret: client.client_secret!,
    code,
    code_verifier: verifier,
    redirect_uri: REDIRECT_URI,
  });
  expect(status).toBe(200);
  return { client, access: body.access_token as string, refresh: body.refresh_token as string };
}

const refresh = (s: Session, token: string = s.refresh) =>
  postToken({ grant_type: 'refresh_token', client_id: s.client.client_id, client_secret: s.client.client_secret!, refresh_token: token });

async function mcpAuthStatus(access: string): Promise<number> {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: '{}',
  });
  return res.status;
}

const stateFile = (): string => join(oauthStore.dir, 'oauth-state.json');

describe('refresh families (HTTP)', () => {
  beforeEach(async () => {
    await oauthStore.mutate((draft) => { draft.families = {}; });
  });

  it('rotates; reusing the old refresh revokes the family and cuts its access tokens at once', async () => {
    const s = await startSession();
    expect(await mcpAuthStatus(s.access)).not.toBe(401);

    const rotated = await refresh(s);
    expect(rotated.status).toBe(200);
    const newRefresh = rotated.body.refresh_token as string;
    const newAccess = rotated.body.access_token as string;
    expect(newRefresh).not.toBe(s.refresh);
    expect(await mcpAuthStatus(newAccess)).not.toBe(401);

    const reuse = await refresh(s);
    expect(reuse.status).toBe(400);
    expect(reuse.body.error).toBe('invalid_grant');
    expect((await refresh(s, newRefresh)).body.error).toBe('invalid_grant');
    expect(await mcpAuthStatus(s.access)).toBe(401);
    expect(await mcpAuthStatus(newAccess)).toBe(401);
  });

  it('two simultaneous refreshes with one token: exactly one succeeds, the family ends revoked (strict)', async () => {
    const s = await startSession();
    const [a, b] = await Promise.all([refresh(s), refresh(s)]);

    expect([a.status, b.status].sort()).toEqual([200, 400]);
    const winner = a.status === 200 ? a : b;
    expect((await refresh(s, winner.body.refresh_token as string)).body.error).toBe('invalid_grant');
    expect(await mcpAuthStatus(winner.body.access_token as string)).toBe(401);
  });

  it('survives a restart: consumed refresh is still reuse, revoked family stays revoked', async () => {
    const s = await startSession();
    const rotated = await refresh(s);
    const current = rotated.body.refresh_token as string;

    oauthStore.load(); // restart: state comes back from the file only
    expect(await mcpAuthStatus(rotated.body.access_token as string)).not.toBe(401);
    expect((await refresh(s)).body.error).toBe('invalid_grant');

    oauthStore.load();
    expect(await mcpAuthStatus(rotated.body.access_token as string)).toBe(401);
    expect((await refresh(s, current)).body.error).toBe('invalid_grant');
  });

  it('another client, a malformed token or an unknown family -> invalid_grant, family untouched', async () => {
    const s = await startSession();
    const other = await registerClient();

    const stolen = await postToken({
      grant_type: 'refresh_token', client_id: other.client_id, client_secret: other.client_secret!, refresh_token: s.refresh,
    });
    expect(stolen.body.error).toBe('invalid_grant');
    expect((await refresh(s, 'garbage')).body.error).toBe('invalid_grant');
    expect((await refresh(s, `${'A'.repeat(22)}.${'A'.repeat(43)}`)).body.error).toBe('invalid_grant');
    expect((await refresh(s)).status).toBe(200);
  });

  it('the state file holds no raw token or secret', async () => {
    const s = await startSession();
    const rotated = await refresh(s);
    const content = readFileSync(stateFile(), 'utf8');

    for (const token of [s.refresh, rotated.body.refresh_token as string, s.access, rotated.body.access_token as string]) {
      expect(content).not.toContain(token);
      expect(content).not.toContain(token.split('.')[1] ?? token);
    }
  });

  it('a failed write answers 500, issues nothing and leaves memory (and the old token) intact', async () => {
    const s = await startSession();
    const before = JSON.stringify(oauthStore.state);
    const saved = readFileSync(stateFile(), 'utf8');
    rmSync(stateFile());
    mkdirSync(stateFile()); // rename onto a directory fails

    const failed = await refresh(s);
    expect(failed.status).toBe(500);
    expect(failed.body).toEqual({ error: 'server_error' });
    expect(JSON.stringify(oauthStore.state)).toBe(before);

    const verifier = randomBytes(32).toString('base64url');
    const { code } = await obtainCode(s.client.client_id, sha256Base64Url(verifier));
    const exchange = await postToken({
      grant_type: 'authorization_code', client_id: s.client.client_id, client_secret: s.client.client_secret!,
      code, code_verifier: verifier, redirect_uri: REDIRECT_URI,
    });
    expect(exchange.status).toBe(500);
    expect(exchange.body).toEqual({ error: 'server_error' });
    expect(JSON.stringify(oauthStore.state)).toBe(before);

    rmSync(stateFile(), { recursive: true });
    writeFileSync(stateFile(), saved);
    expect((await refresh(s)).status).toBe(200);
  });

  it('the 101st active family -> 503 temporarily_unavailable', async () => {
    for (let i = 0; i < 100; i += 1) await createFamily('filler', 'mcp:tools', 'https://r.test');
    const client = await registerClient();
    const verifier = randomBytes(32).toString('base64url');
    const { code } = await obtainCode(client.client_id, sha256Base64Url(verifier));

    const { status, body } = await postToken({
      grant_type: 'authorization_code', client_id: client.client_id, client_secret: client.client_secret!,
      code, code_verifier: verifier, redirect_uri: REDIRECT_URI,
    });
    expect(status).toBe(503);
    expect(body).toEqual({ error: 'temporarily_unavailable' });
  });

  it('a reused authorization code is refused', async () => {
    const client = await registerClient();
    const verifier = randomBytes(32).toString('base64url');
    const { code } = await obtainCode(client.client_id, sha256Base64Url(verifier));
    const body = {
      grant_type: 'authorization_code', client_id: client.client_id, client_secret: client.client_secret!,
      code, code_verifier: verifier, redirect_uri: REDIRECT_URI,
    };

    expect((await postToken(body)).status).toBe(200);
    expect((await postToken(body)).body.error).toBe('invalid_grant');
  });

  it('wrong PKCE verifier and wrong resource are refused', async () => {
    const client = await registerClient();
    const verifier = randomBytes(32).toString('base64url');
    const { code } = await obtainCode(client.client_id, sha256Base64Url(verifier));
    const wrong = await postToken({
      grant_type: 'authorization_code', client_id: client.client_id, client_secret: client.client_secret!,
      code, code_verifier: randomBytes(32).toString('base64url'), redirect_uri: REDIRECT_URI,
    });
    expect(wrong.body.error).toBe('invalid_grant');

    const resource = await postToken({
      grant_type: 'client_credentials', client_id: 'test-client', client_secret: STATIC_CLIENT_SECRET, resource: 'https://other.test/mcp',
    });
    expect(resource.body.error).toBe('invalid_target');
  });
});

describe('OAuth logs', () => {
  const lines: string[] = [];
  beforeEach(() => {
    lines.length = 0;
    for (const method of ['log', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation((line: string) => { lines.push(line); });
    }
  });
  afterEach(() => vi.restoreAllMocks());

  const entry = (message: string): Record<string, unknown> => {
    const found = lines.map((line) => JSON.parse(line) as Record<string, unknown>).find((e) => e.message === message);
    if (!found) throw new Error(`no log ${message}`);
    return found;
  };

  it('register -> authorize -> token -> refresh -> reuse never logs the DCR client_id or client_name; clientRef matches the audit fingerprint', async () => {
    const name = 'LOG-SECRET-NAME';
    const client = await registerClient({ client_name: name });
    const verifier = randomBytes(32).toString('base64url');
    const { code } = await obtainCode(client.client_id, sha256Base64Url(verifier));
    const first = await postToken({
      grant_type: 'authorization_code', client_id: client.client_id, client_secret: client.client_secret!,
      code, code_verifier: verifier, redirect_uri: REDIRECT_URI,
    });
    const s: Session = { client, access: first.body.access_token as string, refresh: first.body.refresh_token as string };
    const write = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${s.access}`, 'content-type': 'application/json',
        accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-03-26',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'customers_create', arguments: inputs.customers_create } }),
    });
    expect(write.status).toBe(200);
    expect(await write.text()).not.toContain('"isError":true');
    await refresh(s);
    await refresh(s);

    const out = lines.join('\n');
    expect(out).not.toContain(client.client_id);
    expect(out).not.toContain(name);
    expect(out).not.toContain(REDIRECT_URI);
    const audit = lines.map((line) => JSON.parse(line) as Record<string, unknown>).filter((e) => e.event === 'audit');
    expect(audit.map((e) => e.outcome)).toEqual(['attempt', 'success']);
    const ref = entry('token_issued').clientRef;
    expect(audit.map((e) => e.clientRef)).toEqual([ref, ref]);
    expect(ref).toBe(clientRefOf(client.client_id));
    for (const message of ['client_registered', 'authorize_granted', 'oauth_refresh_reuse']) {
      expect(entry(message).clientRef).toBe(ref);
    }
    expect(entry('client_registered')).toMatchObject({ redirectUriCount: 1, redirectOrigins: ['http://127.0.0.1:8765'] });
  });

  it('a 8 KB resource or scope is capped in the log, the answer is unchanged', async () => {
    const big = 'x'.repeat(8000);
    const base = { grant_type: 'client_credentials', client_id: 'test-client', client_secret: STATIC_CLIENT_SECRET };
    expect((await postToken({ ...base, resource: big })).body.error).toBe('invalid_target');
    expect((await postToken({ ...base, scope: big })).body.error).toBe('invalid_scope');
    expect((entry('token_request_invalid_target').requestedResource as string).length).toBeLessThanOrEqual(201);
    expect((entry('token_request_invalid_scope').requestedScope as string).length).toBeLessThanOrEqual(201);
    expect(lines.join('\n')).not.toContain(big);
  });
});
