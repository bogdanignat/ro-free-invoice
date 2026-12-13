import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { RequestHandler } from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createApp } from './app.js';
import type { AuthedRequest } from './auth/requireAuth.js';
import { FakeAppApi } from './test-support/fakeAppApi.js';
import { inputs } from './test-support/writeFixtures.js';
import { allTools } from './tools.js';

const servers: Array<ReturnType<ReturnType<typeof createApp>['listen']>> = [];
const MODERN_PROTOCOL_VERSION = '2026-07-28' as const;
const MODERN_META = {
  'io.modelcontextprotocol/protocolVersion': MODERN_PROTOCOL_VERSION,
  'io.modelcontextprotocol/clientInfo': { name: 'wire-test', version: '1.0.0' },
  'io.modelcontextprotocol/clientCapabilities': {},
};

function modernRequest(id: number, method: string, params: Record<string, unknown> = {}) {
  return {
    jsonrpc: '2.0',
    id,
    method,
    params: { ...params, _meta: MODERN_META },
  };
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

async function request(app: ReturnType<typeof createApp>, method: string, init: RequestInit = {}) {
  const server = app.listen(0);
  servers.push(server);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const port = (server.address() as AddressInfo).port;
  return fetch(`http://127.0.0.1:${port}/mcp`, { method, ...init });
}

// SDK v2 answers every request on the legacy (2025-era) leg as a Streamable
// HTTP SSE stream — the spec-faithful format real MCP clients accept — so the
// tests decode the JSON-RPC payload out of the `data:` frames instead of
// calling response.json() on a bare JSON body.
async function mcpJson(response: Response): Promise<any> {
  const text = await response.text();
  if ((response.headers.get('content-type') ?? '').includes('text/event-stream')) {
    const frames = text
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => JSON.parse(line.slice('data: '.length)));
    return frames.length === 1 ? frames[0] : frames;
  }
  return JSON.parse(text);
}

describe('/mcp stateless HTTP', () => {
  it('authenticates every request before returning 405 for GET and DELETE', async () => {
    const authCalls = vi.fn();
    const auth: RequestHandler = (_req, _res, next) => { authCalls(); next(); };
    const app = createApp({ requireAuth: auth, createClient: () => new FakeAppApi() });
    for (const method of ['GET', 'DELETE']) {
      const response = await request(app, method);
      expect(response.status).toBe(405);
      expect(response.headers.get('allow')).toBe('POST');
    }
    expect(authCalls).toHaveBeenCalledTimes(2);
  });

  it('answers allowed browser preflight before auth with the MCP CORS contract', async () => {
    const authCalls = vi.fn();
    const auth: RequestHandler = (_req, _res, next) => { authCalls(); next(); };
    const app = createApp({
      requireAuth: auth,
      createClient: () => new FakeAppApi(),
      allowedOrigins: ['https://claude.ai'],
    });

    const response = await request(app, 'OPTIONS', {
      headers: {
        origin: 'https://claude.ai',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization,content-type,mcp-protocol-version,mcp-method,mcp-name',
      },
    });

    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe('https://claude.ai');
    expect(response.headers.get('access-control-allow-methods')).toContain('POST');
    expect(response.headers.get('access-control-allow-headers')).toContain('MCP-Protocol-Version');
    expect(response.headers.get('access-control-allow-headers')).toContain('Mcp-Method');
    expect(response.headers.get('access-control-allow-headers')).toContain('Mcp-Name');
    expect(response.headers.get('vary')).toContain('Origin');
    expect(authCalls).not.toHaveBeenCalled();
  });

  it('rejects a disallowed Origin before auth on every MCP method', async () => {
    const authCalls = vi.fn();
    const auth: RequestHandler = (_req, _res, next) => { authCalls(); next(); };
    const app = createApp({
      requireAuth: auth,
      createClient: () => new FakeAppApi(),
      allowedOrigins: ['https://claude.ai'],
    });

    for (const method of ['OPTIONS', 'POST']) {
      const response = await request(app, method, {
        headers: {
          origin: 'https://evil.example',
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: method === 'POST'
          ? JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
          : undefined,
      });
      expect(response.status).toBe(403);
    }
    expect(authCalls).not.toHaveBeenCalled();
  });

  it('validates modern request metadata headers before dispatch', async () => {
    const auth: RequestHandler = (_req, _res, next) => next();
    const app = createApp({ requireAuth: auth, createClient: () => new FakeAppApi() });
    const baseHeaders = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': MODERN_PROTOCOL_VERSION,
    };

    const missingMeta = await request(app, 'POST', {
      headers: { ...baseHeaders, 'mcp-method': 'tools/list' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list', params: {} }),
    });
    expect(missingMeta.status).toBe(400);
    expect(await mcpJson(missingMeta)).toMatchObject({ error: { code: -32602 } });

    const unsupportedVersion = '2099-01-01';
    const unsupported = await request(app, 'POST', {
      headers: { 'content-type': 'application/json', accept: baseHeaders.accept, 'mcp-protocol-version': unsupportedVersion, 'mcp-method': 'tools/list' },
      body: JSON.stringify({
        ...modernRequest(10, 'tools/list'),
        params: {
          _meta: { ...MODERN_META, 'io.modelcontextprotocol/protocolVersion': unsupportedVersion },
        },
      }),
    });
    expect(unsupported.status).toBe(400);
    expect(await mcpJson(unsupported)).toMatchObject({
      error: {
        code: -32022,
        data: { requested: unsupportedVersion, supported: [MODERN_PROTOCOL_VERSION] },
      },
    });

    const missingMethod = await request(app, 'POST', {
      headers: baseHeaders,
      body: JSON.stringify(modernRequest(11, 'tools/list')),
    });
    expect(missingMethod.status).toBe(400);
    expect(await mcpJson(missingMethod)).toMatchObject({ error: { code: expect.any(Number) } });

    const mismatchedName = await request(app, 'POST', {
      headers: { ...baseHeaders, 'mcp-method': 'tools/call', 'mcp-name': 'issuer_x' },
      body: JSON.stringify(modernRequest(12, 'tools/call', { name: 'issuer_get', arguments: {} })),
    });
    expect(mismatchedName.status).toBe(400);
    expect(await mcpJson(mismatchedName)).toMatchObject({ error: { code: expect.any(Number) } });

    const unknownMethod = await request(app, 'POST', {
      headers: { ...baseHeaders, 'mcp-method': 'unknown/method' },
      body: JSON.stringify(modernRequest(13, 'unknown/method')),
    });
    expect(unknownMethod.status).toBe(404);
    expect(await mcpJson(unknownMethod)).toMatchObject({ error: { code: -32601 } });

    const staleLegacySession = await request(app, 'POST', {
      headers: {
        ...baseHeaders,
        'mcp-method': 'server/discover',
        'mcp-session-id': 'stale-legacy-session',
      },
      body: JSON.stringify(modernRequest(14, 'server/discover')),
    });
    expect(staleLegacySession.status).toBe(200);
    expect(staleLegacySession.headers.get('mcp-session-id')).toBeNull();
    expect(await mcpJson(staleLegacySession)).toMatchObject({
      result: { supportedVersions: [MODERN_PROTOCOL_VERSION] },
    });
  });

  it('runs auth per POST and emits no session id in stateless mode', async () => {
    const authCalls = vi.fn();
    const auth: RequestHandler = (_req, _res, next) => { authCalls(); next(); };
    const app = createApp({ requireAuth: auth, createClient: () => new FakeAppApi() });
    const initialize = {
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
    };
    const response = await request(app, 'POST', {
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify(initialize),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('mcp-session-id')).toBeNull();
    expect(authCalls).toHaveBeenCalledTimes(1);
  });

  it('lists and calls tools on independent POSTs, even with a stale session header', async () => {
    const authCalls = vi.fn();
    const clientCreations = vi.fn();
    const auth: RequestHandler = (_req, _res, next) => { authCalls(); next(); };
    const app = createApp({
      requireAuth: auth,
      createClient: () => {
        clientCreations();
        return new FakeAppApi({ '/api/issuer': { name: 'issuer-x' } });
      },
    });
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-03-26',
      'mcp-session-id': 'ignored-legacy-session',
    };

    const listResponse = await request(app, 'POST', {
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    });
    const callResponse = await request(app, 'POST', {
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'issuer_get', arguments: {} },
      }),
    });
    const listBody = await mcpJson(listResponse);
    const callBody = await mcpJson(callResponse);

    expect(listResponse.status).toBe(200);
    expect(listBody.result.tools).toHaveLength(allTools.length);
    expect(new Set(listBody.result.tools.map((tool: { name: string }) => tool.name)).size).toBe(allTools.length);
    expect(callResponse.status).toBe(200);
    expect(callBody.result).not.toHaveProperty('isError');
    expect(JSON.stringify(callBody)).toContain('issuer-x');
    expect(authCalls).toHaveBeenCalledTimes(2);
    expect(clientCreations).toHaveBeenCalledTimes(2);
  });

  it('serves modern 2026-07-28 clients without initialize or sessions', async () => {
    const authCalls = vi.fn();
    const requests: Array<{
      bodyMethod?: string;
      bodyVersion?: string;
      protocolVersion?: string;
      mcpMethod?: string;
      mcpName?: string;
      sessionId?: string;
    }> = [];
    const clientCreations = vi.fn();
    let label = 0;
    const auth: RequestHandler = (req, _res, next) => {
      authCalls();
      const body = req.body as { method?: string; params?: { _meta?: Record<string, unknown> } };
      requests.push({
        bodyMethod: body?.method,
        bodyVersion: body?.params?._meta?.['io.modelcontextprotocol/protocolVersion'] as string | undefined,
        protocolVersion: req.headers['mcp-protocol-version'] as string | undefined,
        mcpMethod: req.headers['mcp-method'] as string | undefined,
        mcpName: req.headers['mcp-name'] as string | undefined,
        sessionId: req.headers['mcp-session-id'] as string | undefined,
      });
      next();
    };
    const app = createApp({
      requireAuth: auth,
      createClient: () => {
        clientCreations();
        label += 1;
        return new FakeAppApi({ '/api/issuer': { name: `modern-issuer-${label}` } });
      },
    });
    const httpServer = app.listen(0);
    servers.push(httpServer);
    await new Promise<void>((resolve) => httpServer.once('listening', resolve));
    const port = (httpServer.address() as AddressInfo).port;
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));
    const client = new Client(
      { name: 'modern-http-test', version: '1.0.0' },
      { versionNegotiation: { mode: 'auto' } },
    );

    try {
      await client.connect(transport);
      expect(client.getProtocolEra()).toBe('modern');
      expect(client.getDiscoverResult()).toMatchObject({
        supportedVersions: [MODERN_PROTOCOL_VERSION],
        ttlMs: 300_000,
        cacheScope: 'private',
      });
      const creationsAfterConnect = clientCreations.mock.calls.length;

      const listed = await client.listTools();
      expect(listed).toMatchObject({ ttlMs: 300_000, cacheScope: 'private' });
      expect(listed.tools).toHaveLength(allTools.length);
      expect(clientCreations).toHaveBeenCalledTimes(creationsAfterConnect + 1);

      const called = await client.callTool({ name: 'issuer_get', arguments: {} });
      expect(JSON.stringify(called)).toContain(`modern-issuer-${label}`);
      expect(clientCreations).toHaveBeenCalledTimes(creationsAfterConnect + 2);

      const invalid = await client.callTool({ name: 'issuer_get', arguments: { extra: 'not-allowed' } });
      expect(invalid).toMatchObject({ isError: true });
      expect(clientCreations).toHaveBeenCalledTimes(creationsAfterConnect + 3);

      expect(authCalls).toHaveBeenCalled();
      expect(requests.map((entry) => entry.bodyMethod)).toContain('server/discover');
      expect(requests.map((entry) => entry.bodyMethod)).not.toContain('initialize');
      expect(requests.map((entry) => entry.bodyMethod)).not.toContain('notifications/initialized');
      expect(requests.every((entry) => entry.bodyVersion === MODERN_PROTOCOL_VERSION)).toBe(true);
      expect(requests.every((entry) => entry.protocolVersion === MODERN_PROTOCOL_VERSION)).toBe(true);
      expect(requests.every((entry) => entry.mcpMethod === entry.bodyMethod)).toBe(true);
      expect(requests.every((entry) => entry.sessionId === undefined)).toBe(true);
      expect(requests.find((entry) => entry.bodyMethod === 'tools/call' && entry.mcpName === 'issuer_get')).toBeDefined();
    } finally {
      await client.close();
    }
  });

  it('isolates concurrent HTTP requests with a fresh client per request', async () => {
    const auth: RequestHandler = (_req, _res, next) => next();
    let label = 0;
    const app = createApp({
      requireAuth: auth,
      createClient: () => {
        label += 1;
        return new FakeAppApi({ '/api/issuer': { name: `issuer-${label}` } });
      },
    });
    const init: RequestInit = {
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-03-26',
      },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 4, method: 'tools/call',
        params: { name: 'issuer_get', arguments: {} },
      }),
    };

    const [one, two] = await Promise.all([
      request(app, 'POST', init).then(mcpJson),
      request(app, 'POST', init).then(mcpJson),
    ]);

    const results = [JSON.stringify(one), JSON.stringify(two)].sort();
    expect(results.some((result) => result.includes('issuer-1'))).toBe(true);
    expect(results.some((result) => result.includes('issuer-2'))).toBe(true);
  });

  it('puts a fingerprint of the OAuth client in the audit of a write, on both eras, and never the Bearer token', async () => {
    const token = 'bearer-token-of-the-request-0123456789';
    const clientId = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from('{"nm":"Client Tert"}').toString('base64url')}.sig`;
    const seen: AuthedRequest[] = [];
    const auth: RequestHandler = (req, _res, next) => {
      (req as AuthedRequest).clientId = clientId;
      seen.push(req as AuthedRequest);
      next();
    };
    const app = createApp({ requireAuth: auth, createClient: () => new FakeAppApi({ '/api/customers': { id: 'c9' } }) });
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
    const call = { name: 'customers_create', arguments: inputs.customers_create };
    const base = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` };
    try {
      const legacy = await request(app, 'POST', {
        headers: { ...base, 'mcp-protocol-version': '2025-03-26' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 20, method: 'tools/call', params: call }),
      });
      const modern = await request(app, 'POST', {
        headers: { ...base, 'mcp-protocol-version': MODERN_PROTOCOL_VERSION, 'mcp-method': 'tools/call', 'mcp-name': 'customers_create' },
        body: JSON.stringify(modernRequest(21, 'tools/call', call)),
      });
      for (const response of [legacy, modern]) expect((await mcpJson(response)).result).not.toHaveProperty('isError');
    } finally {
      vi.restoreAllMocks();
    }
    const audit = lines.map((line) => JSON.parse(line) as Record<string, unknown>).filter((entry) => entry.event === 'audit');
    const clientRef = createHash('sha256').update(clientId).digest('hex').slice(0, 16);
    expect(audit.map((entry) => [entry.outcome, entry.clientRef, entry.customerId])).toEqual([
      ['attempt', clientRef, undefined], ['success', clientRef, 'c9'], ['attempt', clientRef, undefined], ['success', clientRef, 'c9'],
    ]);
    expect(lines.join('\n')).not.toContain(token);
    expect(lines.join('\n')).not.toContain(clientId);
    // `req.auth` is what the SDK hands to the server factory as `authInfo`.
    expect(seen.map((req) => (req as AuthedRequest & { auth?: unknown }).auth)).toEqual([
      { token: '', clientId, scopes: [] }, { token: '', clientId, scopes: [] },
    ]);
  });
});
