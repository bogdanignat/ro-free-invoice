import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { OAuthStateStore, type Family } from '../oauthState.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'rfi-mcp-state-')); });
afterEach(() => { chmodSync(dir, 0o700); rmSync(dir, { recursive: true, force: true }); });

const file = (): string => join(dir, 'oauth-state.json');
const validFamily: Family = {
  id: 'b', clientId: 'c', scope: 'mcp:tools', resource: 'r', createdAt: 1, lastUsedAt: 1, expiresAt: 2,
  absoluteExpiresAt: 3, currentHash: 'a'.repeat(64), consumed: [],
};

describe('OAuthStateStore.load', () => {
  it('missing file = empty state (first start), nothing written yet', () => {
    const store = new OAuthStateStore(dir);
    store.load();
    expect(store.state).toEqual({ version: 1, generation: 0, families: {} });
    expect(existsSync(file())).toBe(false);
  });

  it.each([
    ['corrupt JSON', '{not json'],
    ['unknown version', JSON.stringify({ version: 2, generation: 0, families: {} })],
    ['invalid schema', JSON.stringify({ version: 1, generation: 'x', families: {} })],
    ['extra keys', JSON.stringify({ version: 1, generation: 0, families: {}, extra: true })],
    ['family key != id', JSON.stringify({ version: 1, generation: 0, families: { a: validFamily } })],
  ])('refuses startup on %s and leaves the file untouched', (_label, content) => {
    writeFileSync(file(), content);
    expect(() => new OAuthStateStore(dir).load()).toThrow(/refusing to start/);
    expect(readFileSync(file(), 'utf8')).toBe(content);
  });

  it('refuses a missing or non-directory state dir', () => {
    expect(() => new OAuthStateStore(join(dir, 'nope')).load()).toThrow('MCP_STATE_DIR');
    writeFileSync(join(dir, 'plain'), '');
    expect(() => new OAuthStateStore(join(dir, 'plain')).load()).toThrow('MCP_STATE_DIR');
  });

  it.skipIf(process.getuid?.() === 0)('refuses a read-only state dir', () => {
    chmodSync(dir, 0o500);
    expect(() => new OAuthStateStore(dir).load()).toThrow('MCP_STATE_DIR');
  });
});

describe('OAuthStateStore.mutate', () => {
  it('persists atomically with mode 0600, no temp file left, and reloads identically', async () => {
    const store = new OAuthStateStore(dir);
    await store.mutate((draft) => { draft.generation = 3; });

    expect(statSync(file()).mode & 0o777).toBe(0o600);
    expect(readFileSync(file(), 'utf8').endsWith('\n')).toBe(true);
    const reloaded = new OAuthStateStore(dir);
    reloaded.load();
    expect(reloaded.state.generation).toBe(3);
    expect(readdirSync(dir)).toEqual(['oauth-state.json']);
  });

  it('does not write when nothing changed', async () => {
    const store = new OAuthStateStore(dir);
    await store.mutate(() => 'noop');
    expect(existsSync(file())).toBe(false);
  });

  it('a failed write (rename onto a directory) rejects, keeps memory, and leaves no temp file', async () => {
    const store = new OAuthStateStore(dir);
    await store.mutate((draft) => { draft.generation = 1; });
    rmSync(file());
    mkdirSync(file());

    await expect(store.mutate((draft) => { draft.generation = 2; })).rejects.toThrow();
    expect(store.state.generation).toBe(1);
    expect(readdirSync(dir)).toEqual(['oauth-state.json']);
  });

  it('a failed directory fsync after rename keeps the new state in memory, equal to the file', async () => {
    const store = new OAuthStateStore(dir, () => Promise.reject(Object.assign(new Error('EIO'), { code: 'EIO' })));
    await expect(store.mutate((draft) => { draft.generation = 5; return 'ok'; })).resolves.toBe('ok');
    expect(store.state.generation).toBe(5);
    expect(readFileSync(file(), 'utf8')).toBe(`${JSON.stringify(store.state)}\n`);
  });

  it('keepOnFailure keeps the change in memory when the write fails; the next write persists it', async () => {
    const store = new OAuthStateStore(dir);
    await store.mutate((draft) => { draft.generation = 1; });
    rmSync(file());
    mkdirSync(file());
    const changes: boolean[] = [];
    store.onDirtyChange = (dirty) => changes.push(dirty);
    await expect(store.mutate((draft) => { draft.generation = 2; return 'keep'; }, (v) => v === 'keep')).rejects.toThrow();
    expect(store.state.generation).toBe(2);
    expect(store.dirty).toBe(true);
    expect(await store.settle()).toBe(false); // the retry fails too

    rmSync(file(), { recursive: true });
    expect(await store.settle()).toBe(true);
    expect(changes).toEqual([true, false]);
    const reloaded = new OAuthStateStore(dir);
    reloaded.load();
    expect(reloaded.state.generation).toBe(2);
  });

  it('serializes concurrent mutations (no lost update)', async () => {
    const store = new OAuthStateStore(dir);
    await Promise.all(Array.from({ length: 20 }, () => store.mutate((draft) => { draft.generation += 1; })));
    expect(store.state.generation).toBe(20);
  });
});

describe('family key check', () => {
  it('the same family under its own key loads, so the key != id case fails only on that check', () => {
    writeFileSync(file(), JSON.stringify({ version: 1, generation: 0, families: { b: validFamily } }));
    expect(() => new OAuthStateStore(dir).load()).not.toThrow();
  });
});
