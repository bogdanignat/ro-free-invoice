import { createHash, randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';

import { createApp } from '../../app.js';
import { __failureThrottleSizeForTests } from '../routes/authorize.js';

const REDIRECT_URI = 'http://127.0.0.1:8765/callback';
const CONSENT_PASSWORD = 'test-consent-password';
const THROTTLE_MAX_ENTRIES = 1000;
const THROTTLE_MAX_FAILURES = 10;

let server: Server;
let baseUrl: string;

function sha256Base64Url(input: string): string {
  return createHash('sha256').update(input).digest('base64url');
}

interface RegisteredClient {
  client_id: string;
}

async function registerClient(): Promise<RegisteredClient> {
  const res = await fetch(`${baseUrl}/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'throttle-test-app',
      redirect_uris: [REDIRECT_URI],
      token_endpoint_auth_method: 'client_secret_post',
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

/** IPs in the 10.0.0.0/8 test-net range, guaranteed distinct for i in [0, 16_777_215]. */
function fakeIp(i: number): string {
  return `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`;
}

/** GET the consent page once and return everything needed to POST a (possibly failing) consent decision. */
async function getConsentForm(clientId: string, challenge: string): Promise<{ formToken: string; query: URLSearchParams }> {
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope: 'mcp:tools',
    state: 'throttle-test-state',
  });
  const getRes = await fetch(`${baseUrl}/authorize?${query.toString()}`);
  expect(getRes.status).toBe(200);
  const formToken = scrapeFormToken(await getRes.text());
  return { formToken, query };
}

function postConsent(query: URLSearchParams, formToken: string, ip: string, password: string): Promise<Response> {
  const body = new URLSearchParams(query);
  body.set('form_token', formToken);
  body.set('consent_password', password);
  return fetch(`${baseUrl}/authorize`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'X-Forwarded-For': ip,
    },
    body: body.toString(),
  });
}

beforeAll(async () => {
  const app = createApp();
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

describe('authorize failure throttle (bounded memory)', () => {
  it(
    'stays at or under the cap after more than THROTTLE_MAX_ENTRIES distinct-IP failures',
    async () => {
      const client = await registerClient();
      const verifier = randomBytes(32).toString('base64url');
      const challenge = sha256Base64Url(verifier);
      const { formToken, query } = await getConsentForm(client.client_id, challenge);

      const floodCount = THROTTLE_MAX_ENTRIES + 50;
      const responses = await Promise.all(
        Array.from({ length: floodCount }, (_, i) => postConsent(query, formToken, fakeIp(i), 'wrong-password')),
      );

      for (const res of responses) {
        expect(res.status).toBe(401);
      }

      expect(__failureThrottleSizeForTests()).toBeLessThanOrEqual(THROTTLE_MAX_ENTRIES);
    },
    30_000,
  );

  it('still throttles a single IP to 429 after THROTTLE_MAX_FAILURES wrong-password attempts', async () => {
    const client = await registerClient();
    const verifier = randomBytes(32).toString('base64url');
    const challenge = sha256Base64Url(verifier);
    const { formToken, query } = await getConsentForm(client.client_id, challenge);

    const ip = '203.0.113.42'; // TEST-NET-3, distinct from the flood range used above
    const statuses: number[] = [];
    for (let i = 0; i < THROTTLE_MAX_FAILURES + 1; i += 1) {
      // eslint-disable-next-line no-await-in-loop -- must be sequential: each request's throttle state depends on the previous one
      const res = await postConsent(query, formToken, ip, 'wrong-password');
      statuses.push(res.status);
    }

    for (let i = 0; i < THROTTLE_MAX_FAILURES; i += 1) {
      expect(statuses[i]).toBe(401);
    }
    expect(statuses[THROTTLE_MAX_FAILURES]).toBe(429);
  });
});
