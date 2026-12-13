import { closeSync, fsyncSync, openSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { logger } from './logger.js';

const ARMED_FILE = 'oauth-state.armed';
const DIRTY_FILE = 'oauth-state.dirty';

/**
 * The dirty mark: `oauth-state.dirty` exists while a reuse revocation may be missing from the state file.
 * It lives apart from the lock, so deleting a lock by hand never clears it; only `oauth:revoke --all --apply` does.
 */
export const dirtyMarkPath = (dir: string): string => join(dir, DIRTY_FILE);

function exists(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

function syncDirBestEffort(dir: string): void {
  try {
    const fd = openSync(dir, 'r');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch (err) {
    logger.error('oauth_dirty_dir_fsync_failed', { code: (err as NodeJS.ErrnoException).code });
  }
}

/** Refuses while the mark exists; an unreadable directory refuses too. */
export function assertNotDirty(dir: string): void {
  const path = dirtyMarkPath(dir);
  if (!exists(path)) return;
  throw new Error(
    `${path}: a reuse revocation was never persisted; refusing. Run \`npm run oauth:revoke -- --all --apply\` `
    + '(revokes everything and clears the mark), then start the server. Do not delete the mark by hand.',
  );
}

/** Pre-creates the empty file that `markDirty` renames, so marking needs no new disk space (works on ENOSPC). Throws on failure. */
export function armDirtyMark(dir: string): void {
  closeSync(openSync(join(dir, ARMED_FILE), 'a', 0o600));
}

/** Sets the mark by renaming the armed file (no allocation). False, logged, when it could not be set. */
export function markDirty(dir: string): boolean {
  try {
    if (!exists(dirtyMarkPath(dir))) renameSync(join(dir, ARMED_FILE), dirtyMarkPath(dir));
  } catch (err) {
    logger.error('oauth_dirty_mark_failed', { code: (err as NodeJS.ErrnoException).code });
    return false;
  }
  syncDirBestEffort(dir);
  return true;
}

/** Only for `oauth:revoke --all --apply`, after the state is durably on disk. */
export function clearDirtyMark(dir: string): void {
  rmSync(dirtyMarkPath(dir), { force: true });
  syncDirBestEffort(dir);
}
