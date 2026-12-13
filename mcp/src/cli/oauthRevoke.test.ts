import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OAuthStateStore, type Family } from '../auth/oauthState.js';
import { abandonLock, acquireLock } from '../auth/stateLock.js';
import { clientRefOf } from '../lib/clientRef.js';
import { run } from './oauthRevoke.js';

let dir: string;
let lines: string[];
const out = (line: string): void => { lines.push(line); };
const cli = (...argv: string[]): Promise<number> => run(argv, { MCP_STATE_DIR: dir }, out);
const read = (): OAuthStateStore => { const s = new OAuthStateStore(dir); s.load(); return s; };
// Valid family ids (22 base64url chars); F3 starts with `--` on purpose.
const F1 = 'f1'.padEnd(22, 'A');
const F2 = 'f2'.padEnd(22, 'A');
const F3 = '--all'.padEnd(22, '_');
const lockFile = (): string => join(dir, 'oauth-state.lock');
const markFile = (): string => join(dir, 'oauth-state.dirty');
const writeLock = (pid: number): void => writeFileSync(lockFile(), JSON.stringify({
  owner: 'server', id: '0123456789abcdef', pid, host: hostname(),
}));
const deadPid = (): number => spawnSync(process.execPath, ['-e', '']).pid as number;

function family(id: string): Family {
  const now = Date.now();
  return {
    id, clientId: 'c', scope: 'mcp:tools', resource: 'r', createdAt: now, lastUsedAt: now,
    expiresAt: now + 1e9, absoluteExpiresAt: now + 2e9, currentHash: 'a'.repeat(64), consumed: ['b'.repeat(64)],
  };
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'rfi-mcp-cli-'));
  lines = [];
  await new OAuthStateStore(dir).mutate((draft) => { draft.families = { [F1]: family(F1), [F2]: family(F2), [F3]: family(F3) }; });
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe('oauth:revoke', () => {
  it('lists families without hashes', async () => {
    expect(await cli()).toBe(0);
    const text = lines.join('\n');
    expect(text).toContain(F1);
    // The client column is the fingerprint the oauth_refresh_reuse / oauth_family_limit lines carry.
    expect(lines.find((line) => line.startsWith(F1))?.split('  ')[1]).toBe(clientRefOf('c'));
    expect(text).toContain('active');
    expect(text).not.toContain('a'.repeat(64));
    expect(text).not.toContain('b'.repeat(64));
  });

  it('dry-run writes nothing', async () => {
    const before = readFileSync(join(dir, 'oauth-state.json'), 'utf8');
    expect(await cli('--family', F1)).toBe(0);
    expect(await cli('--all')).toBe(0);
    expect(lines.join('\n')).toContain('dry-run');
    expect(readFileSync(join(dir, 'oauth-state.json'), 'utf8')).toBe(before);
  });

  it('--family --apply revokes only that family, and is idempotent', async () => {
    expect(await cli('--family', F1, '--apply')).toBe(0);
    const first = read().state;
    expect(first.families[F1].revokedAt).toBeTypeOf('number');
    expect(first.families[F1].revokeReason).toBe('cli');
    expect(first.families[F2].revokedAt).toBeUndefined();
    expect(first.generation).toBe(0);

    expect(await cli(`--family=${F1}`, '--apply')).toBe(0);
    expect(read().state).toEqual(first);
  });

  it('--all --apply revokes every family and bumps the generation', async () => {
    expect(await cli('--all', '--apply')).toBe(0);
    const state = read().state;
    expect(Object.values(state.families).every((f) => f.revokedAt !== undefined)).toBe(true);
    expect(state.generation).toBe(1);
  });

  it('refuses --apply while a live process holds the lock, naming it; takes over a dead holder', async () => {
    writeLock(process.ppid);
    expect(await cli('--all', '--apply')).toBe(1);
    expect(lines.join('\n')).toContain(`held by server (pid ${process.ppid}, host ${hostname()})`);
    expect(lines.join('\n')).toContain('delete');
    expect(read().state.generation).toBe(0);

    writeLock(deadPid());
    expect(await cli('--all', '--apply')).toBe(0);
    expect(read().state.generation).toBe(1);
    expect(existsSync(lockFile())).toBe(false);
  });

  it('the dirty mark (with a dead lock): listing and --family are refused; --all --apply recovers and clears it', async () => {
    writeFileSync(markFile(), '');
    writeLock(deadPid());
    expect(await cli()).toBe(1);
    expect(await cli('--family', F1, '--apply')).toBe(1);
    expect(lines.join('\n')).toContain('oauth:revoke -- --all --apply');
    expect(read().state.families[F1].revokedAt).toBeUndefined();

    expect(await cli('--all', '--apply')).toBe(0);
    expect(Object.values(read().state.families).every((f) => f.revokedAt !== undefined)).toBe(true);
    expect(existsSync(lockFile())).toBe(false);
    expect(existsSync(markFile())).toBe(false);
    expect(await cli()).toBe(0);
  });

  it('--all --apply whose write fails leaves the dirty mark and releases its lock', async () => {
    writeFileSync(markFile(), '');
    vi.spyOn(OAuthStateStore.prototype, 'mutate').mockRejectedValueOnce(Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }));
    await expect(cli('--all', '--apply')).rejects.toThrow('ENOSPC');
    expect(existsSync(markFile())).toBe(true);
    expect(existsSync(lockFile())).toBe(false);
    expect(read().state.generation).toBe(0);
    expect(await cli()).toBe(1);
  });

  it('--all --apply whose directory fsync fails after the write leaves the dirty mark, fails and releases its lock', async () => {
    writeFileSync(markFile(), '');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failingSync = (): Promise<void> => Promise.reject(Object.assign(new Error('EIO'), { code: 'EIO' }));
    // A rejected run() is exit 1 at the CLI's top-level await.
    await expect(run(['--all', '--apply'], { MCP_STATE_DIR: dir }, out, failingSync)).rejects.toThrow('EIO');
    expect(read().state.generation).toBe(1); // the rename landed
    expect(existsSync(markFile())).toBe(true);
    expect(existsSync(lockFile())).toBe(false);
    expect(lines.join('\n')).not.toContain('done:');
  });

  it('a CLI that takes over the lock and dies before writing leaves the dirty mark', async () => {
    writeFileSync(markFile(), '');
    writeLock(deadPid());
    abandonLock(acquireLock(dir, 'cli')); // took over, then died
    expect(existsSync(markFile())).toBe(true);
    expect(await cli('--family', F1, '--apply')).toBe(1);
    expect(lines.join('\n')).toContain('oauth:revoke -- --all --apply');
    expect(await cli('--all', '--apply')).toBe(0);
    expect(existsSync(markFile())).toBe(false);
  });

  it('two simultaneous revocations: one wins, the other is refused clearly, none is lost', async () => {
    const [a, b] = await Promise.all([cli('--family', F1, '--apply'), cli('--family', F2, '--apply')]);
    expect([a, b].sort()).toEqual([0, 1]);
    expect(lines.join('\n')).toContain('is held by cli');
    const loser = a === 0 ? F2 : F1;
    expect(read().state.families[a === 0 ? F1 : F2].revokedAt).toBeTypeOf('number');
    expect(read().state.families[loser].revokedAt).toBeUndefined();
    expect(existsSync(join(dir, 'oauth-state.lock'))).toBe(false);

    expect(await cli('--family', loser, '--apply')).toBe(0);
    const state = read().state;
    expect(state.families[F1].revokedAt).toBeTypeOf('number');
    expect(state.families[F2].revokedAt).toBeTypeOf('number');
  });

  it('takes the --family value literally, even when it starts with --', async () => {
    expect(await cli('--family', F3, '--apply')).toBe(0);
    const state = read().state;
    expect(state.families[F3].revokedAt).toBeTypeOf('number');
    expect(state.families[F1].revokedAt).toBeUndefined();
    expect(state.generation).toBe(0);
  });

  it('unknown family, bad arguments and a corrupt state are refused without writing', async () => {
    expect(await cli('--family', 'B'.repeat(22), '--apply')).toBe(1);
    expect(await cli('--family', 'nope', '--apply')).toBe(2);
    expect(await cli('--family=', '--apply')).toBe(2);
    expect(await cli('--family')).toBe(2);
    expect(await cli('--family', F1, '--family', F2)).toBe(2);
    expect(await cli('--all', '--family', F1)).toBe(2);
    expect(await cli('--bogus')).toBe(2);
    writeFileSync(join(dir, 'oauth-state.json'), '{broken');
    expect(await cli('--all', '--apply')).toBe(1);
    expect(readFileSync(join(dir, 'oauth-state.json'), 'utf8')).toBe('{broken');
  });
});
