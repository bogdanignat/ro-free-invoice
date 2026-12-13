import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { acquireLock, readLock, releaseLock, takeOverLock, type LockInfo } from '../stateLock.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'rfi-mcp-lock-')); });
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const lockFile = (): string => join(dir, 'oauth-state.lock');
const guardFile = (): string => `${lockFile()}.takeover`;
/** pid of a child that has already exited (and been reaped) */
const deadPid = (): number => spawnSync(process.execPath, ['-e', '']).pid as number;
const lockOf = (pid: number, extra: Partial<LockInfo> = {}): LockInfo => ({
  owner: 'server', id: '0123456789abcdef', pid, host: hostname(), ...extra,
});
const write = (path: string, lock: LockInfo): void => writeFileSync(path, `${JSON.stringify(lock)}\n`);

describe('acquireLock', () => {
  it('creates a complete JSON lock exclusively; the holder is refused; release removes only its own', () => {
    const lock = acquireLock(dir, 'server');
    expect(readLock(lockFile())).toEqual({ owner: 'server', id: lock.id, pid: process.pid, host: hostname() });
    expect(readdirSync(dir)).toEqual(['oauth-state.lock']);
    expect(() => acquireLock(dir, 'cli')).toThrow(`held by server (pid ${process.pid}, host ${hostname()})`);

    releaseLock(dir, { ...lock, id: 'ffffffffffffffff' });
    expect(existsSync(lockFile())).toBe(true);
    releaseLock(dir, lock);
    expect(existsSync(lockFile())).toBe(false);
  });

  it('takes over a lock whose pid has exited, and one with our pid that this process does not hold', () => {
    for (const pid of [deadPid(), process.pid]) {
      write(lockFile(), lockOf(pid, { owner: 'cli' }));
      const lock = acquireLock(dir, 'server');
      expect(readLock(lockFile())?.id).toBe(lock.id);
      releaseLock(dir, lock);
    }
    expect(readdirSync(dir)).toEqual([]);
  });

  it.each([
    ['a live pid', JSON.stringify(lockOf(process.ppid))],
    ['another host', JSON.stringify(lockOf(1, { host: 'other-container' }))],
    ['empty content', ''],
    ['invalid JSON', '{"owner":'],
    ['an unknown shape', JSON.stringify({ ...lockOf(1), extra: true })],
  ])('refuses %s and leaves the lock untouched', (_label, content) => {
    writeFileSync(lockFile(), content);
    expect(() => acquireLock(dir, 'cli')).toThrow(/refusing\. .*delete .*oauth-state\.lock manually/);
    expect(readFileSync(lockFile(), 'utf8')).toBe(content);
  });

  it('a pid whose liveness cannot be checked (EPERM) is refused, never taken over', () => {
    const other = lockOf(deadPid());
    write(lockFile(), other);
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
    });
    expect(() => acquireLock(dir, 'cli')).toThrow(`held by server (pid ${other.pid}`);
    expect(readLock(lockFile())).toEqual(other);
  });
});

describe('takeOverLock: two recoverers of the same dead lock', () => {
  const recoverer = (id: string): LockInfo => lockOf(process.pid, { owner: 'cli', id });

  it('both saw it dead; the second runs after the first: exactly one wins', () => {
    const dead = lockOf(deadPid());
    write(lockFile(), dead);
    const a = recoverer('aaaaaaaaaaaaaaaa');
    const b = recoverer('bbbbbbbbbbbbbbbb');

    takeOverLock(dir, a, dead);
    expect(() => takeOverLock(dir, b, dead)).toThrow('changed during takeover');
    expect(readLock(lockFile())).toEqual(a);
    expect(readdirSync(dir)).toEqual(['oauth-state.lock']);
  });

  it('while one holds the takeover lock, the other is refused and nothing changes', () => {
    const dead = lockOf(deadPid());
    write(lockFile(), dead);
    write(guardFile(), lockOf(process.ppid, { id: 'aaaaaaaaaaaaaaaa' }));

    expect(() => takeOverLock(dir, recoverer('bbbbbbbbbbbbbbbb'), dead)).toThrow(/takeover is held by server/);
    expect(readLock(lockFile())).toEqual(dead);
    expect(readLock(guardFile())?.id).toBe('aaaaaaaaaaaaaaaa');
  });

  it('a takeover lock left by a dead process is refused too, with the manual step', () => {
    const dead = lockOf(deadPid());
    write(lockFile(), dead);
    write(guardFile(), lockOf(dead.pid));
    expect(() => acquireLock(dir, 'server')).toThrow(/takeover.*delete .*oauth-state\.lock\.takeover manually/);
    expect(readLock(lockFile())).toEqual(dead);
  });
});
