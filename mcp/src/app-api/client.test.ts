import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';

import { AppApiClient, AppApiError } from './client.js';
import { apiPath } from './path.js';

const TOKEN = 'app-token-0123456789abcdef0123456789abcdef';
const ORIGIN = 'https://invoice.example.com';

interface Seen { method?: string; url?: string; headers: IncomingHttpHeaders; body: string }

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()); })));
});

async function fakeApp(handler: (seen: Seen, res: import('node:http').ServerResponse) => void): Promise<{ url: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const entry = { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() };
      seen.push(entry);
      handler(entry, res);
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

const json = (res: import('node:http').ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

const client = (baseUrl: string, extra: Partial<ConstructorParameters<typeof AppApiClient>[0]> = {}) =>
  new AppApiClient({ baseUrl, publicOrigin: ORIGIN, token: TOKEN, ...extra });

describe('AppApiClient headers', () => {
  it('sends Bearer, pinned Host/forwarded headers and no Origin on GET', async () => {
    const app = await fakeApp((_s, res) => json(res, 200, { ok: true }));
    await expect(client(app.url).get('/api/issuer')).resolves.toEqual({ ok: true });
    const { headers } = app.seen[0];
    expect(headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(headers.host).toBe('invoice.example.com');
    expect(headers['x-forwarded-host']).toBe('invoice.example.com');
    expect(headers['x-forwarded-proto']).toBe('https');
    expect(headers.origin).toBeUndefined();
    expect(headers.cookie).toBeUndefined();
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'] as const)('sends Origin on %s', async (method) => {
    const app = await fakeApp((_s, res) => json(res, 200, {}));
    const c = client(app.url);
    if (method === 'DELETE') await c.delete('/api/customers/1');
    else await c[method.toLowerCase() as 'post' | 'put' | 'patch']('/api/customers/1', { a: 1 });
    expect(app.seen[0].method).toBe(method);
    expect(app.seen[0].headers.origin).toBe(ORIGIN);
    expect(app.seen[0].headers['content-type']).toBe(method === 'DELETE' ? undefined : 'application/json');
  });

  it('builds the query from validated values only', async () => {
    const app = await fakeApp((_s, res) => json(res, 200, {}));
    await client(app.url).get('/api/customers', { q: 'a&b=c', page: 2, skip: undefined });
    expect(app.seen[0].url).toBe('/api/customers?q=a%26b%3Dc&page=2');
    await expect(client(app.url).get('/api/customers', { page: Number.NaN })).rejects.toThrow();
  });
});

describe('AppApiClient refusals', () => {
  it('refuses a redirect and does not follow it', async () => {
    const target = await fakeApp((_s, res) => json(res, 200, {}));
    const app = await fakeApp((_s, res) => { res.writeHead(302, { location: `${target.url}/api/issuer` }); res.end(); });
    await expect(client(app.url).get('/api/issuer')).rejects.toMatchObject({ status: 302, code: 'redirect_refused' });
    expect(target.seen).toHaveLength(0);
  });

  it.each(['', '.', '..', 'a/b', 'a\\b', 'x..y', 'a\nb'])('refuses dangerous path parameter %j', (value) => {
    expect(() => apiPath`/api/customers/${value}`).toThrow('Parametru de cale invalid');
  });

  it('encodes safe path parameters', () => {
    expect(apiPath`/api/customers/${'a b?c#d%'}`).toBe('/api/customers/a%20b%3Fc%23d%25');
  });

  it.each(['/other', 'api/x', '//evil.test/api/x', '/api/../x', '/api/x?y=1', '/api/x#h'])('refuses raw path %j', async (path) => {
    const app = await fakeApp((_s, res) => json(res, 200, {}));
    await expect(client(app.url).get(path)).rejects.toThrow('Cale API invalidă');
    expect(app.seen).toHaveLength(0);
  });

  it('refuses a response over the limit (content-length and streamed)', async () => {
    const big = await fakeApp((_s, res) => json(res, 200, { data: 'x'.repeat(5000) }));
    await expect(client(big.url, { maxResponseBytes: 1000 }).get('/api/issuer')).rejects.toMatchObject({ code: 'response_too_large' });
    const chunked = await fakeApp((_s, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"data":"' + 'x'.repeat(600));
      setTimeout(() => res.end('x'.repeat(600) + '"}'), 20);
    });
    await expect(client(chunked.url, { maxResponseBytes: 1000 }).get('/api/issuer')).rejects.toMatchObject({ code: 'response_too_large' });
  });

  it('refuses a request body over the limit before sending', async () => {
    const app = await fakeApp((_s, res) => json(res, 200, {}));
    await expect(client(app.url, { maxBodyBytes: 10 }).post('/api/customers', { name: 'x'.repeat(50) })).rejects.toThrow('Cererea depășește');
    expect(app.seen).toHaveLength(0);
  });

  it('times out', async () => {
    const app = await fakeApp(() => { /* never answers */ });
    await expect(client(app.url, { timeoutMs: 50 }).get('/api/issuer')).rejects.toMatchObject({ status: 504, code: 'timeout' });
  });
});

describe('AppApiClient errors', () => {
  it('sanitizes: status and short code only, no token, headers or raw body', async () => {
    const app = await fakeApp((_s, res) => {
      res.setHeader('x-secret', 'header-secret');
      json(res, 403, { error: 'origin_not_allowed', detail: `echo ${TOKEN}`, stack: 'at secret.ts:1' });
    });
    const error = await client(app.url).post('/api/customers', {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppApiError);
    const message = (error as AppApiError).message;
    expect(message).toBe('Aplicația a refuzat cererea: 403 origin_not_allowed');
    expect(message).not.toContain(TOKEN);
    expect(message).not.toContain('header-secret');
    expect(message).not.toContain('secret.ts');
  });

  it('drops a code that is not a short identifier, and a non-JSON body', async () => {
    const odd = await fakeApp((_s, res) => json(res, 500, { error: `bad ${TOKEN}` }));
    await expect(client(odd.url).get('/api/issuer')).rejects.toThrow('Aplicația a refuzat cererea: 500');
    const html = await fakeApp((_s, res) => { res.writeHead(502); res.end(`<html>${TOKEN}</html>`); });
    const error = await client(html.url).get('/api/issuer').catch((e: unknown) => e as AppApiError);
    expect((error as AppApiError).message).toBe('Aplicația a refuzat cererea: 502');
  });

  it('maps a connection failure to a generic error without the URL', async () => {
    const error = await client('http://127.0.0.1:1').get('/api/issuer').catch((e: unknown) => e as AppApiError);
    expect((error as AppApiError).message).toBe('Aplicația a refuzat cererea: 0 request_failed');
  });
});
