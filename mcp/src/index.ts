import { startServer } from './server.js';

// Refuses startup (throws) on a held lock, a dirty mark, a missing/unwritable dir or a corrupt state file.
const server = await startServer(process.env);

// Exit 0 only when the state is on disk and the lock is gone; otherwise 1, with the lock left for recovery (see README).
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    void server.stop().then(({ clean }) => process.exit(clean ? 0 : 1));
  });
}
