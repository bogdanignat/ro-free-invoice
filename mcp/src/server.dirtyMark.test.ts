import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { oauthStore } from './auth/oauthState.js';
import { startServer, type RunningServer } from './server.js';

const lockFile = join(oauthStore.dir, 'oauth-state.lock');
const stateFile = join(oauthStore.dir, 'oauth-state.json');
const markFile = join(oauthStore.dir, 'oauth-state.dirty');
const armedFile = join(oauthStore.dir, 'oauth-state.armed');
const MARK_REFUSAL = 'oauth:revoke -- --all --apply';

let running: RunningServer | undefined;
afterEach(async () => {
  await running?.stop();
  running = undefined;
  vi.restoreAllMocks();
  for (const path of [lockFile, markFile, stateFile]) rmSync(path, { recursive: true, force: true });
});

describe('the dirty mark', () => {
  it('the second drain timeout (write blocked) keeps the lock, sets the mark and is not clean', async () => {
    running = await startServer({ MCP_PORT: '0' }, { drainTimeoutMs: 20 });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    vi.spyOn(oauthStore, 'syncDir').mockImplementationOnce(() => gate);
    const pending = oauthStore.mutate((draft) => { draft.generation += 1; });

    expect(await running.stop()).toEqual({ clean: false });
    running = undefined;
    expect(existsSync(lockFile)).toBe(true);
    expect(existsSync(markFile)).toBe(true);
    release();
    await pending;
    rmSync(lockFile); // this process still counts as its holder
    await expect(startServer({ MCP_PORT: '0' })).rejects.toThrow(MARK_REFUSAL);
  });

  it('a mark that cannot be set (rename fails) is logged and stop() is not clean', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    running = await startServer({ MCP_PORT: '0' });
    rmSync(armedFile); // the rename has nothing to rename
    mkdirSync(stateFile); // and the state write fails, as on a full disk
    await expect(oauthStore.mutate((draft) => { draft.generation += 1; }, () => true)).rejects.toThrow();

    expect(errors.mock.calls.flat().some((line) => String(line).includes('"oauth_dirty_mark_failed"'))).toBe(true);
    expect(await running.stop()).toEqual({ clean: false });
    running = undefined;
    expect(existsSync(markFile)).toBe(false);
  });

  it('a failed mark is retried on the next unpersisted reuse, and then set', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    running = await startServer({ MCP_PORT: '0' });
    rmSync(armedFile); // the first mark fails
    mkdirSync(stateFile); // every state write fails
    const unpersistedReuse = (): Promise<void> => oauthStore.mutate((draft) => { draft.generation += 1; }, () => true);
    await expect(unpersistedReuse()).rejects.toThrow();
    expect(existsSync(markFile)).toBe(false);

    writeFileSync(armedFile, '');
    await expect(unpersistedReuse()).rejects.toThrow();
    expect(existsSync(markFile)).toBe(true);
    expect(await running.stop()).toEqual({ clean: false });
    running = undefined;
  });

  it('a reuse persisted later: stop() is clean, the mark stays and startup is refused', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    running = await startServer({ MCP_PORT: '0' });
    mkdirSync(stateFile);
    await expect(oauthStore.mutate((draft) => { draft.generation += 1; }, () => true)).rejects.toThrow();
    expect(existsSync(markFile)).toBe(true);

    rmSync(stateFile, { recursive: true }); // the disk is back
    await oauthStore.mutate((draft) => { draft.generation += 1; });
    expect(oauthStore.dirty).toBe(false);
    expect(await running.stop()).toEqual({ clean: true });
    running = undefined;
    expect(existsSync(lockFile)).toBe(false);
    expect(existsSync(markFile)).toBe(true);
    await expect(startServer({ MCP_PORT: '0' })).rejects.toThrow(MARK_REFUSAL);
  });

  it('when the armed file cannot be pre-created, startup is refused and the lock released', async () => {
    rmSync(armedFile, { force: true });
    mkdirSync(armedFile);
    await expect(startServer({ MCP_PORT: '0' })).rejects.toThrow(/EISDIR/);
    expect(existsSync(lockFile)).toBe(false);
    rmSync(armedFile, { recursive: true });
  });

  it('a lock from another host deleted by hand: the mark still refuses startup', async () => {
    const otherHost = { owner: 'server', id: 'd'.repeat(16), pid: 1, host: 'old-container' };
    writeFileSync(lockFile, JSON.stringify(otherHost));
    writeFileSync(markFile, '');
    await expect(startServer({ MCP_PORT: '0' })).rejects.toThrow('held by server (pid 1, host old-container)');

    rmSync(lockFile);
    await expect(startServer({ MCP_PORT: '0' })).rejects.toThrow(MARK_REFUSAL);
    expect(existsSync(markFile)).toBe(true);
    expect(existsSync(lockFile)).toBe(false);
  });
});
