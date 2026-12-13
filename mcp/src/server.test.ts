import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { oauthStore } from './auth/oauthState.js';
import { run } from './cli/oauthRevoke.js';
import { startServer, type RunningServer } from './server.js';

const REDIRECT_URI = 'http://127.0.0.1:8765/callback';
const lockFile = join(oauthStore.dir, 'oauth-state.lock');
const stateFile = join(oauthStore.dir, 'oauth-state.json');
const markFile = join(oauthStore.dir, 'oauth-state.dirty');

let running: RunningServer | undefined;
let baseUrl = '';
afterEach(async () => {
  await running?.stop();
  running = undefined;
  vi.restoreAllMocks();
});

const lockOf = (owner: string, pid: number): string => JSON.stringify({ owner, id: 'c'.repeat(16), pid, host: hostname() });
const deadPid = (): number => spawnSync(process.execPath, ['-e', '']).pid as number;
const revoke = (...argv: string[]): Promise<number> => run(argv, { MCP_STATE_DIR: oauthStore.dir }, () => undefined);
const refresh = (s: { clientId: string; clientSecret: string }, token: string) => postJson('/token', {
  grant_type: 'refresh_token', client_id: s.clientId, client_secret: s.clientSecret, refresh_token: token,
});

async function start(): Promise<void> {
  running = await startServer({ MCP_PORT: '0' });
  baseUrl = `http://127.0.0.1:${running.port}`;
}

async function postJson(path: string, body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** register -> consent -> code -> tokens */
async function session(): Promise<{ clientId: string; clientSecret: string; refresh: string }> {
  const reg = await postJson('/register', {
    client_name: 'startup-test', redirect_uris: [REDIRECT_URI], token_endpoint_auth_method: 'client_secret_post',
  });
  const clientId = reg.body.client_id as string;
  const clientSecret = reg.body.client_secret as string;
  const verifier = randomBytes(32).toString('base64url');
  const params = {
    client_id: clientId, redirect_uri: REDIRECT_URI, response_type: 'code', scope: 'mcp:tools', state: 's',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  };
  const html = await (await fetch(`${baseUrl}/authorize?${new URLSearchParams(params).toString()}`)).text();
  const formToken = /name="form_token" value="([^"]+)"/.exec(html)?.[1] ?? '';
  const consent = await fetch(`${baseUrl}/authorize`, {
    method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...params, form_token: formToken, consent_password: 'test-consent-password' }).toString(),
  });
  const code = new URL(consent.headers.get('location') ?? '').searchParams.get('code') ?? '';
  const tokens = await postJson('/token', {
    grant_type: 'authorization_code', client_id: clientId, client_secret: clientSecret,
    code, code_verifier: verifier, redirect_uri: REDIRECT_URI,
  });
  expect(tokens.status).toBe(200);
  return { clientId, clientSecret, refresh: tokens.body.refresh_token as string };
}

describe('startServer', () => {
  it('state survives stop + start: the new refresh works, the consumed one is reuse', async () => {
    await start();
    expect(existsSync(lockFile)).toBe(true);
    const s = await session();
    const rotated = await refresh(s, s.refresh);
    expect(rotated.status).toBe(200);

    expect(await running!.stop()).toEqual({ clean: true });
    running = undefined;
    expect(existsSync(lockFile)).toBe(false);
    await start();

    expect((await refresh(s, rotated.body.refresh_token as string)).status).toBe(200);
    const reuse = await refresh(s, s.refresh);
    expect(reuse.body.error).toBe('invalid_grant');
    const familyId = s.refresh.split('.')[0];
    expect(oauthStore.state.families[familyId].revokeReason).toBe('reuse');
  });

  it('a corrupt state refuses startup before listen, leaving the file identical and no lock', async () => {
    writeFileSync(stateFile, '{broken');
    await expect(startServer({ MCP_PORT: '0' })).rejects.toThrow(/refusing to start/);
    expect(readFileSync(stateFile, 'utf8')).toBe('{broken');
    expect(existsSync(lockFile)).toBe(false);
    rmSync(stateFile);
  });

  it('refuses to start while a live oauth:revoke holds the lock; takes over a lock whose server died', async () => {
    writeFileSync(lockFile, lockOf('cli', process.ppid));
    await expect(startServer({ MCP_PORT: '0' })).rejects.toThrow(`held by cli (pid ${process.ppid}`);
    expect(readFileSync(lockFile, 'utf8')).toBe(lockOf('cli', process.ppid));

    writeFileSync(lockFile, lockOf('server', deadPid()));
    await start();
    expect(JSON.parse(readFileSync(lockFile, 'utf8')).id).not.toBe('c'.repeat(16));
    expect(await running!.stop()).toEqual({ clean: true });
    running = undefined;
    expect(existsSync(lockFile)).toBe(false);
  });

  it('a second start on the same dir is refused; the first lock stays and oauth:revoke --apply is refused meanwhile', async () => {
    await start();
    const held = readFileSync(lockFile, 'utf8');
    await expect(startServer({ MCP_PORT: '0' })).rejects.toThrow(`held by server (pid ${process.pid}`);
    expect(readFileSync(lockFile, 'utf8')).toBe(held);
    const generation = oauthStore.state.generation;
    expect(await revoke('--all', '--apply')).toBe(1);
    expect(readFileSync(lockFile, 'utf8')).toBe(held);
    expect(oauthStore.state.generation).toBe(generation);
  });

  it('a failed listen (port taken) throws, releases its own lock and touches nothing else', async () => {
    const blocker = createServer().listen(0);
    await once(blocker, 'listening');
    const before = readdirSync(oauthStore.dir).map((f) => [f, readFileSync(join(oauthStore.dir, f), 'utf8')]);
    await expect(startServer({ MCP_PORT: String((blocker.address() as AddressInfo).port) })).rejects.toThrow(/EADDRINUSE/);
    expect(readdirSync(oauthStore.dir).map((f) => [f, readFileSync(join(oauthStore.dir, f), 'utf8')])).toEqual(before);
    expect(existsSync(lockFile)).toBe(false);
    blocker.close();
  });

  it('stop() waits for an in-flight refresh: the rotation is on disk before the lock goes', async () => {
    await start();
    const s = await session();
    let entered!: () => void;
    let release!: () => void;
    const inside = new Promise<void>((resolve) => { entered = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    vi.spyOn(oauthStore, 'syncDir').mockImplementationOnce(() => { entered(); return gate; });

    const inflight = refresh(s, s.refresh);
    await inside;
    const stopping = running!.stop();
    running = undefined;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(existsSync(lockFile)).toBe(true);

    release();
    expect(await stopping).toEqual({ clean: true });
    expect(existsSync(lockFile)).toBe(false);
    expect((await inflight).status).toBe(200);
    const onDisk = JSON.parse(readFileSync(stateFile, 'utf8'));
    expect(onDisk.families[s.refresh.split('.')[0]].consumed).toHaveLength(1);
  });

  it('a reuse that cannot be persisted: stop is not clean, the dirty mark blocks startup until oauth:revoke --all --apply', async () => {
    await start();
    const s = await session();
    const familyId = s.refresh.split('.')[0];
    const rotated = await refresh(s, s.refresh);
    expect(rotated.status).toBe(200);
    const saved = readFileSync(stateFile, 'utf8');
    rmSync(stateFile);
    mkdirSync(stateFile); // rename onto a directory fails

    expect((await refresh(s, s.refresh)).status).toBe(500);
    expect(existsSync(markFile)).toBe(true);
    expect(await running!.stop()).toEqual({ clean: false });
    running = undefined;
    expect(existsSync(markFile)).toBe(true);
    rmSync(lockFile); // deleting the lock by hand leaves the mark

    rmSync(stateFile, { recursive: true });
    writeFileSync(stateFile, saved); // the disk is back, without the revocation
    await expect(startServer({ MCP_PORT: '0' })).rejects.toThrow('oauth:revoke -- --all --apply');
    expect(existsSync(lockFile)).toBe(false);
    expect(await revoke('--family', familyId, '--apply')).toBe(1);
    expect(await revoke('--all', '--apply')).toBe(0);
    expect(existsSync(lockFile)).toBe(false);
    expect(existsSync(markFile)).toBe(false);

    await start();
    expect(oauthStore.state.families[familyId].revokedAt).toBeTypeOf('number');
    expect((await refresh(s, rotated.body.refresh_token as string)).body.error).toBe('invalid_grant');
  });
});
