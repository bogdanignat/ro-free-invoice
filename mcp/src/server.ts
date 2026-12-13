import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { createApp } from './app.js';
import { config as authConfig } from './auth/config.js';
import { armDirtyMark, assertNotDirty, markDirty } from './auth/dirtyMark.js';
import { logger } from './auth/logger.js';
import { oauthStore } from './auth/oauthState.js';
import { abandonLock, acquireLock, releaseLock } from './auth/stateLock.js';
import { allTools } from './tools.js';

const DRAIN_TIMEOUT_MS = 10_000;

export interface RunningServer {
  port: number;
  /**
   * Stops accepting, drains requests and state writes (10 s, then connections are cut and it waits 10 s more).
   * Releases the lock and reports `clean` only when everything in memory is on disk; otherwise the lock stays
   * and the dirty mark is set.
   */
  stop(): Promise<{ clean: boolean }>;
}

/** Resolves to undefined when `promise` has not settled within `ms`. */
async function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), ms); });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Takes the state lock, arms the dirty mark, loads the OAuth state, then listens. Throws before `listen` when the lock
 * is held, the dirty mark is set or cannot be armed, or the state is unusable. `drainTimeoutMs` is injectable for tests.
 */
export async function startServer(
  env: Record<string, string | undefined>,
  { drainTimeoutMs = DRAIN_TIMEOUT_MS } = {},
): Promise<RunningServer> {
  const dir = oauthStore.dir;
  const lock = acquireLock(dir, 'server');
  let server: Server;
  try {
    assertNotDirty(dir);
    armDirtyMark(dir);
    oauthStore.load();
    server = createApp().listen(Number(env.MCP_PORT ?? 3110));
    await once(server, 'listening');
  } catch (err) {
    releaseLock(dir, lock);
    throw err;
  }
  // Called on every unpersisted change, so a failed mark is retried (markDirty is idempotent).
  // Never cleared here: once set, only oauth:revoke --all --apply removes the mark.
  oauthStore.onDirtyChange = (dirty) => { if (dirty) markDirty(dir); };
  const port = (server.address() as AddressInfo).port;
  console.log(`rfi-mcp server listening on :${port}`);
  console.log(`App API: ${authConfig.appApiUrl}`);
  console.log(`OAuth issuer: ${authConfig.issuer}`);
  console.log(`OAuth resource: ${authConfig.resource}`);
  console.log(`OAuth state: ${dir}`);
  console.log(`Tools registered: ${allTools.map((t) => t.name).join(', ')}`);

  const stop = async (): Promise<{ clean: boolean }> => {
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeIdleConnections();
    // Writes queued by the drained requests settle (and a dirty change is retried) before the lock goes.
    const settled = closed.then(() => oauthStore.settle());
    let persisted = await within(settled, drainTimeoutMs);
    if (persisted === undefined) {
      logger.warn('shutdown_drain_timeout', { timeoutMs: drainTimeoutMs, forced: false });
      server.closeAllConnections();
      persisted = await within(settled, drainTimeoutMs);
    }
    if (persisted === undefined) {
      // Writes may still be running (a reuse revocation among them): the lock stays held by this process.
      logger.error('shutdown_drain_timeout', { timeoutMs: drainTimeoutMs, forced: true });
      markDirty(dir);
      return { clean: false };
    }
    oauthStore.onDirtyChange = undefined;
    if (!persisted) {
      logger.error('oauth_state_unpersisted_on_shutdown');
      markDirty(dir);
      abandonLock(lock);
      return { clean: false };
    }
    releaseLock(dir, lock);
    return { clean: true };
  };
  return { port, stop };
}
