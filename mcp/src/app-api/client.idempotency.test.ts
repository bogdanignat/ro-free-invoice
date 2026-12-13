import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { AppApiClient } from './client.js';

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()); })));
});

async function start(): Promise<{ client: AppApiClient; seen: IncomingHttpHeaders[] }> {
  const seen: IncomingHttpHeaders[] = [];
  const server = createServer((req, res) => {
    seen.push(req.headers);
    req.resume();
    res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { client: new AppApiClient({ baseUrl, publicOrigin: 'https://invoice.example.com', token: 'app-token-0123456789abcdef0123456789abcdef' }), seen };
}

describe('AppApiClient Idempotency-Key', () => {
  it('sends the key on POST, next to the Bearer token', async () => {
    const { client, seen } = await start();
    await client.post('/api/drafts', { series: 'FCT' }, { 'Idempotency-Key': 'key-12345678' });
    expect(seen[0]['idempotency-key']).toBe('key-12345678');
    expect(seen[0].authorization).toMatch(/^Bearer /);
    await client.post('/api/drafts', {});
    expect(seen[1]['idempotency-key']).toBeUndefined();
  });

  it('refuses any other header and a key that is not printable ASCII, before the request', async () => {
    const { client, seen } = await start();
    for (const headers of [{ Authorization: 'Bearer x' }, { 'X-Other': '1' }, { 'Idempotency-Key': 'a\r\nX: 1' }, { 'Idempotency-Key': '' }, { 'Idempotency-Key': 'k'.repeat(256) }]) {
      await expect(client.post('/api/drafts', {}, headers as never)).rejects.toThrow('Header invalid');
    }
    expect(seen).toEqual([]);
  });
});
