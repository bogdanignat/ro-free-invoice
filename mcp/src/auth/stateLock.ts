import { randomBytes } from 'node:crypto';
import { linkSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';

import { logger } from './logger.js';

const LOCK_FILE = 'oauth-state.lock';

const lockSchema = z.object({
  owner: z.enum(['server', 'cli']),
  id: z.string().regex(/^[0-9a-f]{16}$/),
  pid: z.number().int().positive(),
  host: z.string().min(1),
}).strict();

export type LockOwner = 'server' | 'cli';
export type LockInfo = z.infer<typeof lockSchema>;

/** Ids of the locks this process holds: our pid with an unknown id is a lock left by an earlier run (pid 1 in a container). */
const held = new Set<string>();

export const lockPath = (dir: string): string => join(dir, LOCK_FILE);

const who = (lock: LockInfo): string => `${lock.owner} (pid ${lock.pid}, host ${lock.host})`;
const manualStep = (path: string): string =>
  `If that process no longer exists (another host/container), check that no server and no oauth:revoke runs, then delete ${path} manually.`;

/** Complete file first, then `link`: the lock is never empty or partial, and EEXIST keeps the existing one. */
function createExclusive(path: string, lock: LockInfo): boolean {
  const tmp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(lock)}\n`, { mode: 0o600, flag: 'wx' });
  try {
    linkSync(tmp, path);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw err;
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** undefined = no lock. Content that is not a valid lock is refused, never taken over. */
export function readLock(path: string): LockInfo | undefined {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    json = undefined;
  }
  const parsed = lockSchema.safeParse(json);
  if (!parsed.success) throw new Error(`${path} has unrecognized content; refusing. ${manualStep(path)}`);
  return parsed.data;
}

/** Dead only when verifiable: same host and the pid is gone (ESRCH) or is ours without holding that lock. */
function isDead(lock: LockInfo): boolean {
  if (lock.host !== hostname()) return false;
  if (lock.pid === process.pid) return !held.has(lock.id);
  try {
    process.kill(lock.pid, 0);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

/** Takes the lock or throws why not (holder and recovery step). A lock whose owner is certainly dead is taken over. */
export function acquireLock(dir: string, owner: LockOwner): LockInfo {
  const path = lockPath(dir);
  const mine: LockInfo = { owner, id: randomBytes(8).toString('hex'), pid: process.pid, host: hostname() };
  if (!createExclusive(path, mine)) {
    const holder = readLock(path);
    if (holder) takeOverLock(dir, mine, holder);
    else if (!createExclusive(path, mine)) throw new Error(`${path} changed while acquiring; refusing, retry`);
  }
  held.add(mine.id);
  return mine;
}

/**
 * Replaces `holder` (as read from the lock) with `mine` when it is dead. Two recoverers are serialized by
 * `<lock>.takeover` (created the same way); under it the lock must still be `holder`, else refusal.
 * An existing takeover lock is always refused: taking it over would need the same guard again.
 * Exported so tests can interleave two recoverers.
 */
export function takeOverLock(dir: string, mine: LockInfo, holder: LockInfo): void {
  const path = lockPath(dir);
  if (!isDead(holder)) throw new Error(`${path} is held by ${who(holder)}; refusing. ${manualStep(path)}`);

  const guard = `${path}.takeover`;
  if (!createExclusive(guard, mine)) {
    const other = readLock(guard);
    const by = other ? ` by ${who(other)}` : '';
    throw new Error(`${guard} is held${by}: another takeover runs or crashed; refusing. ${manualStep(guard)}`);
  }
  try {
    if (readLock(path)?.id !== holder.id) throw new Error(`${path} changed during takeover; refusing, retry`);
    rmSync(path);
    if (!createExclusive(path, mine)) throw new Error(`${path} was taken by another process during takeover; refusing`);
  } finally {
    removeIfOwn(guard, mine.id);
  }
  logger.warn('oauth_stale_lock_taken_over', { owner: holder.owner });
}

function removeIfOwn(path: string, id: string): void {
  try {
    if (readLock(path)?.id === id) rmSync(path);
  } catch {
    // gone or not ours: leave it
  }
}

export function releaseLock(dir: string, lock: LockInfo): void {
  held.delete(lock.id);
  removeIfOwn(lockPath(dir), lock.id);
}

/** Leaves the lock on disk for recovery; this process stops counting as its owner. */
export function abandonLock(lock: LockInfo): void {
  held.delete(lock.id);
}
