import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from './app.js';
import { AppApiClient } from './app-api/client.js';
import { allTools } from './tools.js';

const REDIRECT_URI = 'http://127.0.0.1:8765/callback';
const APP_TOKEN = 'app-token-0123456789abcdef0123456789abcdef';
const PUBLIC_ORIGIN = 'https://invoice.example.com';
const ISSUER_BODY = { name: 'Firma Test SRL', cui: 'RO123' };

let mcpServer: Server;
let fakeApp: Server;
let mcp: string;
const appRequests: Array<{ url?: string; headers: IncomingHttpHeaders }> = [];

const listen = (server: Server) => new Promise<string>((resolve) => {
  server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
});

beforeAll(async () => {
  fakeApp = createServer((req, res) => {
    appRequests.push({ url: req.url, headers: req.headers });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(ISSUER_BODY));
  });
  const appUrl = await listen(fakeApp);
  // The real config and requireAuth; only the app behind the client is fake.
  mcpServer = createApp({
    createClient: () => new AppApiClient({ baseUrl: appUrl, publicOrigin: PUBLIC_ORIGIN, token: APP_TOKEN }),
  }).listen(0, '127.0.0.1');
  await new Promise<void>((r) => mcpServer.once('listening', r));
  mcp = `http://127.0.0.1:${(mcpServer.address() as AddressInfo).port}`;
});

afterAll(async () => {
  for (const s of [mcpServer, fakeApp]) await new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()); });
});

const rpc = async (token: string | undefined, method: string, params: Record<string, unknown> = {}) => {
  const res = await fetch(`${mcp}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-03-26',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const text = await res.text();
  const data = text.split('\n').find((l) => l.startsWith('data: '));
  return { res, body: data ? JSON.parse(data.slice(6)) : text };
};

async function oauthAccessToken(): Promise<string> {
  const reg = await fetch(`${mcp}/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'it', redirect_uris: [REDIRECT_URI], token_endpoint_auth_method: 'client_secret_post' }),
  });
  expect(reg.status).toBe(201);
  const client = (await reg.json()) as { client_id: string; client_secret: string };

  const verifier = randomBytes(32).toString('base64url');
  const params = {
    client_id: client.client_id, redirect_uri: REDIRECT_URI, response_type: 'code',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256', scope: 'mcp:tools', state: 's',
  };
  const page = await fetch(`${mcp}/authorize?${new URLSearchParams(params)}`);
  expect(page.status).toBe(200);
  const formToken = (await page.text()).match(/name="form_token" value="([^"]+)"/)?.[1];
  expect(formToken).toBeTruthy();

  const consent = await fetch(`${mcp}/authorize`, {
    method: 'POST', redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...params, form_token: formToken!, consent_password: 'test-consent-password' }).toString(),
  });
  expect(consent.status).toBe(302);
  const code = new URL(consent.headers.get('location')!).searchParams.get('code')!;

  const token = await fetch(`${mcp}/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'authorization_code', client_id: client.client_id, client_secret: client.client_secret,
      code, code_verifier: verifier, redirect_uri: REDIRECT_URI,
    }),
  });
  expect(token.status).toBe(200);
  return ((await token.json()) as { access_token: string }).access_token;
}

describe('MCP end to end (in-process)', () => {
  it('answers 401 with WWW-Authenticate pointing at the discovery document', async () => {
    const { res } = await rpc(undefined, 'tools/list');
    expect(res.status).toBe(401);
    const challenge = res.headers.get('www-authenticate') ?? '';
    expect(challenge).toContain('Bearer');
    expect(challenge).toContain('/.well-known/oauth-protected-resource/mcp');

    const meta = await fetch(`${mcp}/.well-known/oauth-protected-resource/mcp`);
    expect(meta.status).toBe(200);
    expect(await meta.json()).toMatchObject({
      resource: 'https://mcp.example.com/mcp',
      authorization_servers: ['https://mcp.example.com'],
    });
  });

  it('runs the OAuth flow, lists issuer_get and calls it against the app with the app token only', async () => {
    const accessToken = await oauthAccessToken();

    const listed = await rpc(accessToken, 'tools/list');
    expect(listed.res.status).toBe(200);
    expect(listed.body.result.tools).toHaveLength(allTools.length);
    expect(listed.body.result.tools.find((tool: { name: string }) => tool.name === 'issuer_get')).toMatchObject({
      name: 'issuer_get',
      title: 'Date emitent',
      annotations: { readOnlyHint: true },
    });

    const called = await rpc(accessToken, 'tools/call', { name: 'issuer_get', arguments: {} });
    expect(called.body.result).not.toHaveProperty('isError');
    expect(JSON.stringify(called.body)).toContain('Firma Test SRL');

    const seen = appRequests.at(-1)!;
    expect(seen.url).toBe('/api/issuer');
    expect(seen.headers.authorization).toBe(`Bearer ${APP_TOKEN}`);
    expect(JSON.stringify(seen.headers)).not.toContain(accessToken);
    expect(seen.headers.cookie).toBeUndefined();
    expect(seen.headers.host).toBe('invoice.example.com');
  });

  it('rejects an invalid access token', async () => {
    const { res } = await rpc('not-a-jwt', 'tools/list');
    expect(res.status).toBe(401);
  });
});
