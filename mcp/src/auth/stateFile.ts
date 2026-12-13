import { randomBytes } from 'node:crypto';
import { open, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

export const STATE_FILE = 'oauth-state.json';

/** tmp file + fsync + rename: a reader never sees a half-written state. Throws with nothing replaced on failure. */
export async function replaceFile(dir: string, data: string): Promise<void> {
  const tmp = join(dir, `.${STATE_FILE}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    const file = await open(tmp, 'w', 0o600);
    try {
      await file.writeFile(data);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(tmp, join(dir, STATE_FILE));
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

/** Makes the rename durable. */
export async function syncDirectory(dir: string): Promise<void> {
  const handle = await open(dir, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
