import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { SignJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../app.js';
import { config } from '../config.js';
import { oauthStore } from '../oauthState.js';
import { OAUTH_SCOPE, issueAccessToken } from '../tokens.js';

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('expected AddressInfo');
  baseUrl = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => { server.close((err) => (err ? reject(err) : resolve())); });
});

async function mcpStatus(token: string): Promise<{ status: number; challenge: string | null }> {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: '{}',
  });
  return { status: res.status, challenge: res.headers.get('www-authenticate') };
}

function signed(claims: Record<string, unknown>, opts: { aud?: string; iat?: number; exp?: number } = {}): Promise<string> {
  const iat = opts.iat ?? Math.floor(Date.now() / 1000);
  return new SignJWT({ scope: OAUTH_SCOPE, ...claims })
    .setProtectedHeader({ alg: 'HS256', typ: 'at+jwt' })
    .setIssuer(config.issuer)
    .setAudience(opts.aud ?? config.resource)
    .setSubject('test-client')
    .setJti(randomUUID())
    .setIssuedAt(iat)
    .setNotBefore(iat)
    .setExpirationTime(opts.exp ?? iat + 3600)
    .sign(config.signingSecret);
}

describe('access token checks on /mcp', () => {
  it('a current-generation client_credentials token passes auth', async () => {
    const token = await issueAccessToken('test-client');
    expect((await mcpStatus(token)).status).not.toBe(401);
  });

  it.each([
    ['no gen (issued before the upgrade)', () => signed({})],
    ['old gen', () => signed({ gen: oauthStore.state.generation - 1 })],
    ['future gen', () => signed({ gen: oauthStore.state.generation + 1 })],
    ['wrong aud', () => signed({ gen: oauthStore.state.generation }, { aud: 'https://other.test/mcp' })],
    ['expired', () => signed({ gen: oauthStore.state.generation }, { iat: 1_000_000, exp: 1_003_600 })],
    ['unknown fid', () => signed({ gen: oauthStore.state.generation, fid: 'A'.repeat(22) })],
    ['non-string fid', () => signed({ gen: oauthStore.state.generation, fid: 5 })],
  ])('%s -> 401 with the Bearer challenge', async (_label, make) => {
    const { status, challenge } = await mcpStatus(await make());
    expect(status).toBe(401);
    expect(challenge).toContain('resource_metadata=');
  });

  it('a generation bump cuts tokens issued before it', async () => {
    const token = await issueAccessToken('test-client');
    await oauthStore.mutate((draft) => { draft.generation += 1; });
    expect((await mcpStatus(token)).status).toBe(401);
    expect((await mcpStatus(await issueAccessToken('test-client'))).status).not.toBe(401);
  });
});
