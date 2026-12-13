import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { config } from '../config.js';
import { oauthStore } from '../oauthState.js';
import { MAX_ACTIVE_FAMILIES, createFamily, isSessionFamilyActive, rotateRefreshToken } from '../refreshTokens.js';

const RESOURCE = 'https://mcp.test/mcp';
const SCOPE = 'mcp:tools';
const DAY_MS = 86_400_000;

async function newFamily(clientId = 'client-a'): Promise<{ familyId: string; token: string }> {
  const family = await createFamily(clientId, SCOPE, RESOURCE);
  if (!family) throw new Error('family limit reached');
  return family;
}

beforeEach(async () => {
  await oauthStore.mutate((draft) => { draft.families = {}; });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('refreshTokens', () => {
  it('issues an opaque <familyId>.<secret> token and stores only the sha256 of the secret', async () => {
    const { familyId, token } = await newFamily();
    const [id, secret] = token.split('.');
    expect(id).toBe(familyId);
    expect(id).toHaveLength(22);
    expect(secret).toHaveLength(43);

    const family = oauthStore.state.families[familyId];
    expect(family.currentHash).toBe(createHash('sha256').update(secret).digest('hex'));
    expect(JSON.stringify(oauthStore.state)).not.toContain(secret);
    expect(family.absoluteExpiresAt - family.createdAt).toBe(90 * DAY_MS);
    expect(family.expiresAt - family.createdAt).toBe(config.refreshTtlSec * 1000);
  });

  it('rotates: new token, old hash moves to consumed', async () => {
    const { familyId, token } = await newFamily();
    const result = await rotateRefreshToken(token, 'client-a');

    expect(result.kind).toBe('rotated');
    if (result.kind !== 'rotated') return;
    expect(result.token).not.toBe(token);
    expect(result.familyId).toBe(familyId);
    expect(result.scope).toBe(SCOPE);
    expect(oauthStore.state.families[familyId].consumed).toHaveLength(1);
    expect((await rotateRefreshToken(result.token, 'client-a')).kind).toBe('rotated');
  });

  it('reuse of a consumed token revokes the family, including the newest token', async () => {
    const { familyId, token } = await newFamily();
    const first = await rotateRefreshToken(token, 'client-a');
    if (first.kind !== 'rotated') throw new Error('expected rotation');

    expect(await rotateRefreshToken(token, 'client-a')).toEqual({ kind: 'reuse', familyId });
    const family = oauthStore.state.families[familyId];
    expect(family.revokeReason).toBe('reuse');
    expect(family.revokedAt).toBeTypeOf('number');
    expect(isSessionFamilyActive(familyId)).toBe(false);
    expect((await rotateRefreshToken(first.token, 'client-a')).kind).toBe('invalid');
  });

  it('two simultaneous refreshes with one token: exactly one rotates, the family ends revoked', async () => {
    const { familyId, token } = await newFamily();
    const results = await Promise.all([rotateRefreshToken(token, 'client-a'), rotateRefreshToken(token, 'client-a')]);

    expect(results.map((r) => r.kind).sort()).toEqual(['reuse', 'rotated']);
    expect(oauthStore.state.families[familyId].revokedAt).toBeTypeOf('number');
  });

  it.each([
    ['another client', 'client-other'],
  ])('rejects %s without side effects', async (_label, clientId) => {
    const { familyId, token } = await newFamily();
    const before = JSON.stringify(oauthStore.state);

    expect(await rotateRefreshToken(token, clientId)).toEqual({ kind: 'invalid' });
    expect(JSON.stringify(oauthStore.state)).toBe(before);
    expect(isSessionFamilyActive(familyId)).toBe(true);
  });

  it('rejects malformed tokens, unknown families and unknown secrets', async () => {
    const { familyId } = await newFamily();
    const unknownSecret = `${familyId}.${'A'.repeat(43)}`;

    for (const bad of ['', 'abc', 'a.b', `${'A'.repeat(22)}.${'A'.repeat(43)}`, unknownSecret, `${familyId}.${'A'.repeat(43)}.x`]) {
      expect((await rotateRefreshToken(bad, 'client-a')).kind).toBe('invalid');
    }
    expect(isSessionFamilyActive(familyId)).toBe(true);
  });

  it('expires after the sliding TTL, which each rotation renews, but never past the absolute 90 days', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = Date.now();
    const { familyId, token } = await newFamily();

    vi.setSystemTime(start + 20 * DAY_MS);
    const second = await rotateRefreshToken(token, 'client-a');
    if (second.kind !== 'rotated') throw new Error('expected rotation');
    expect(oauthStore.state.families[familyId].expiresAt).toBe(start + 20 * DAY_MS + config.refreshTtlSec * 1000);

    let current = second.token;
    for (let day = 40; day <= 80; day += 20) {
      vi.setSystemTime(start + day * DAY_MS);
      const next = await rotateRefreshToken(current, 'client-a');
      if (next.kind !== 'rotated') throw new Error(`expected rotation at day ${day}`);
      current = next.token;
    }
    // Sliding window would allow day 110, the absolute cap (90) does not.
    expect(oauthStore.state.families[familyId].expiresAt).toBe(start + 90 * DAY_MS);
    vi.setSystemTime(start + 91 * DAY_MS);
    expect((await rotateRefreshToken(current, 'client-a')).kind).toBe('invalid');
    expect(isSessionFamilyActive(familyId)).toBe(false);
  });

  it('keeps only the newest 200 consumed hashes', async () => {
    const { familyId, token } = await newFamily();
    let current = token;
    for (let i = 0; i < 205; i += 1) {
      const next = await rotateRefreshToken(current, 'client-a');
      if (next.kind !== 'rotated') throw new Error('expected rotation');
      current = next.token;
    }
    expect(oauthStore.state.families[familyId].consumed).toHaveLength(200);
  });

  it(`refuses the family number ${MAX_ACTIVE_FAMILIES + 1}, after pruning expired and long-revoked ones`, async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = Date.now();
    const ids: string[] = [];
    for (let i = 0; i < MAX_ACTIVE_FAMILIES; i += 1) ids.push((await newFamily()).familyId);

    const before = JSON.stringify(oauthStore.state);
    expect(await createFamily('client-a', SCOPE, RESOURCE)).toBeNull();
    expect(JSON.stringify(oauthStore.state)).toBe(before);

    // A revoked family frees its slot at once (only active ones count) but stays on disk for 30 days.
    await oauthStore.mutate((draft) => { draft.families[ids[0]].revokedAt = start; draft.families[ids[0]].revokeReason = 'cli'; });
    expect(await createFamily('client-a', SCOPE, RESOURCE)).not.toBeNull();
    expect(oauthStore.state.families[ids[0]]).toBeDefined();

    vi.setSystemTime(start + 31 * DAY_MS);
    expect(await createFamily('client-a', SCOPE, RESOURCE)).not.toBeNull();
    expect(oauthStore.state.families[ids[0]]).toBeUndefined();
  });
});

describe('refreshTokens with a failing disk', () => {
  const stateFile = (): string => join(oauthStore.dir, 'oauth-state.json');

  it('a failed directory fsync after rename still issues the token; memory equals the file and survives a reload', async () => {
    const { token } = await newFamily();
    vi.spyOn(oauthStore, 'syncDir').mockRejectedValueOnce(Object.assign(new Error('EIO'), { code: 'EIO' }));

    const rotated = await rotateRefreshToken(token, 'client-a');
    expect(rotated.kind).toBe('rotated');
    if (rotated.kind !== 'rotated') return;
    expect(readFileSync(stateFile(), 'utf8')).toBe(`${JSON.stringify(oauthStore.state)}\n`);

    oauthStore.load();
    expect((await rotateRefreshToken(rotated.token, 'client-a')).kind).toBe('rotated');
    expect((await rotateRefreshToken(token, 'client-a')).kind).toBe('reuse');
  });

  it('a reuse whose write fails still revokes the family in memory; the next successful write persists it', async () => {
    const { familyId, token } = await newFamily();
    const first = await rotateRefreshToken(token, 'client-a');
    if (first.kind !== 'rotated') throw new Error('expected rotation');
    const saved = readFileSync(stateFile(), 'utf8');
    rmSync(stateFile());
    mkdirSync(stateFile()); // rename onto a directory fails

    await expect(rotateRefreshToken(token, 'client-a')).rejects.toThrow();
    expect(oauthStore.state.families[familyId].revokeReason).toBe('reuse');
    expect(isSessionFamilyActive(familyId)).toBe(false);
    await expect(rotateRefreshToken(first.token, 'client-a')).rejects.toThrow(); // still no token

    rmSync(stateFile(), { recursive: true });
    writeFileSync(stateFile(), saved);
    await oauthStore.mutate(() => undefined);
    oauthStore.load();
    expect(oauthStore.state.families[familyId].revokeReason).toBe('reuse');
    expect((await rotateRefreshToken(first.token, 'client-a')).kind).toBe('invalid');
  });
});
