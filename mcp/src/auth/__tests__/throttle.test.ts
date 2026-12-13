import { createHash, randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';

import { createApp } from '../../app.js';
import { __failureThrottleSizeForTests, __resetFailureThrottleForTests } from '../routes/authorize.js';

const REDIRECT_URI = 'http://127.0.0.1:8765/callback';
const CONSENT_PASSWORD = 'test-consent-password';
const THROTTLE_WINDOW_MS = 15 * 60 * 1000;
const THROTTLE_MAX_FAILURES = 10;
const THROTTLE_GLOBAL_MAX_FAILURES = 30;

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

async function newConsentForm(): Promise<{ formToken: string; query: URLSearchParams }> {
  const client = await registerClient();
  return getConsentForm(client.client_id, sha256Base64Url(randomBytes(32).toString('base64url')));
}

/** `count` wrong-password attempts in parallel; returns their statuses. */
async function failConsent(count: number, ipOf: (i: number) => string): Promise<number[]> {
  const { formToken, query } = await newConsentForm();
  const responses = await Promise.all(
    Array.from({ length: count }, (_, i) => postConsent(query, formToken, ipOf(i), 'wrong-password')),
  );
  return responses.map((res) => res.status);
}

const all401 = (count: number): number[] => Array.from({ length: count }, () => 401);

describe('authorize failure throttle', () => {
  beforeEach(() => { __resetFailureThrottleForTests(); });
  afterEach(() => { vi.useRealTimers(); });

  it('throttles one IP after THROTTLE_MAX_FAILURES failures, while another IP still gets 401', async () => {
    const ip = '203.0.113.42';
    expect(await failConsent(THROTTLE_MAX_FAILURES, () => ip)).toEqual(all401(THROTTLE_MAX_FAILURES));

    expect(await failConsent(1, () => ip)).toEqual([429]);
    expect(await failConsent(1, () => '203.0.113.43')).toEqual([401]);
  });

  it('throttles every IP after THROTTLE_GLOBAL_MAX_FAILURES failures from distinct IPs, even with the right password', async () => {
    expect(await failConsent(THROTTLE_GLOBAL_MAX_FAILURES, fakeIp)).toEqual(all401(THROTTLE_GLOBAL_MAX_FAILURES));

    expect(await failConsent(1, () => '203.0.113.42')).toEqual([429]);
    const { formToken, query } = await newConsentForm();
    expect((await postConsent(query, formToken, '203.0.113.43', CONSENT_PASSWORD)).status).toBe(429);
  });

  it('keeps the per-IP map bounded by the global cap under an IP flood', async () => {
    const statuses = await failConsent(THROTTLE_GLOBAL_MAX_FAILURES + 50, fakeIp);

    expect(statuses.filter((status) => status === 401)).toHaveLength(THROTTLE_GLOBAL_MAX_FAILURES);
    expect(statuses.filter((status) => status === 429)).toHaveLength(50);
    expect(__failureThrottleSizeForTests()).toBeLessThanOrEqual(THROTTLE_GLOBAL_MAX_FAILURES);
  });

  it('lifts both caps once the window expires and counts again from zero', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const ip = '203.0.113.42';
    await failConsent(THROTTLE_MAX_FAILURES, () => ip);
    await failConsent(THROTTLE_GLOBAL_MAX_FAILURES - THROTTLE_MAX_FAILURES, fakeIp);
    expect(await failConsent(1, () => ip)).toEqual([429]);

    vi.setSystemTime(Date.now() + THROTTLE_WINDOW_MS);
    expect(await failConsent(THROTTLE_MAX_FAILURES, () => ip)).toEqual(all401(THROTTLE_MAX_FAILURES));
    expect(await failConsent(1, () => ip)).toEqual([429]);
  });
});
