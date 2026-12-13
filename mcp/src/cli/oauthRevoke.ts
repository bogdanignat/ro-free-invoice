import { pathToFileURL } from 'node:url';

import {
  FAMILY_ID_PATTERN,
  OAuthStateStore,
  getFamily,
  isFamilyActive,
  resolveStateDir,
  revokeFamilyIn,
  type Family,
} from '../auth/oauthState.js';
import { assertNotDirty, clearDirtyMark } from '../auth/dirtyMark.js';
import { acquireLock, releaseLock, type LockInfo } from '../auth/stateLock.js';
import { clientRefOf } from '../lib/clientRef.js';

const USAGE = 'usage: oauth:revoke [--family <id> | --family=<id> | --all] [--apply]';
const FAMILY_ID_RE = new RegExp(`^${FAMILY_ID_PATTERN}$`);

function stateOf(family: Family, now: number): string {
  if (family.revokedAt !== undefined) return `revoked(${family.revokeReason ?? '?'})`;
  return isFamilyActive(family, now) ? 'active' : 'expired';
}

function listFamilies(store: OAuthStateStore, out: (line: string) => void): void {
  const now = Date.now();
  const { families, generation } = store.state;
  out(`generation: ${generation}`);
  for (const f of Object.values(families)) {
    const iso = (ms: number): string => new Date(ms).toISOString();
    out([f.id, clientRefOf(f.clientId), iso(f.createdAt), iso(f.lastUsedAt), iso(f.expiresAt), stateOf(f, now)].join('  '));
  }
  out(`${Object.keys(families).length} families (id, clientRef, createdAt, lastUsedAt, expiresAt, state)`);
}

interface Options { familyId?: string; all: boolean; apply: boolean }

/** The value after `--family` is taken literally (it may start with `-`); `--family=<id>` works too. */
function parseArgs(argv: string[]): Options | null {
  const opts: Options = { all: false, apply: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--family' || arg.startsWith('--family=')) {
      if (opts.familyId !== undefined) return null;
      if (arg === '--family') i += 1;
      const value = arg === '--family' ? argv[i] : arg.slice('--family='.length);
      if (value === undefined || !FAMILY_ID_RE.test(value)) return null;
      opts.familyId = value;
    } else if (arg === '--all') opts.all = true;
    else if (arg === '--apply') opts.apply = true;
    else return null;
  }
  return opts.all && opts.familyId !== undefined ? null : opts;
}

/** Runs against a stopped service. Dry-run unless `--apply`. Returns the exit code; a failed write throws. `syncDir` is for tests. */
export async function run(
  argv: string[],
  env: Record<string, string | undefined>,
  out: (line: string) => void,
  syncDir?: (dir: string) => Promise<void>,
): Promise<number> {
  const opts = parseArgs(argv);
  if (!opts) {
    out(USAGE);
    return 2;
  }
  const { familyId, all, apply } = opts;
  // Strict: a write is reported done only when the directory fsync after its rename succeeded.
  const store = new OAuthStateStore(resolveStateDir(env), syncDir, true);
  const writes = apply && (all || familyId !== undefined);

  // The whole load-modify-write runs under the exclusive lock, so concurrent revocations cannot overwrite each other.
  // While the dirty mark is set only `--all` runs: revoking everything covers the lost revocation.
  let lock: LockInfo | undefined;
  try {
    if (writes) lock = acquireLock(store.dir, 'cli');
    if (!all) assertNotDirty(store.dir);
    store.load();
  } catch (err) {
    if (lock) releaseLock(store.dir, lock);
    out(String(err instanceof Error ? err.message : err));
    return 1;
  }

  try {
    return await revoke(store, opts, out);
  } finally {
    if (lock) releaseLock(store.dir, lock);
  }
}

async function revoke(store: OAuthStateStore, { familyId, all, apply }: Options, out: (line: string) => void): Promise<number> {
  if (!all && familyId === undefined) {
    listFamilies(store, out);
    return 0;
  }
  if (familyId !== undefined && !getFamily(store.state, familyId)) {
    out(`unknown family ${familyId}`);
    return 1;
  }

  const what = all ? 'revoke all families and bump generation (also cuts client_credentials tokens)' : `revoke family ${familyId}`;
  if (!apply) {
    out(`dry-run: would ${what}; add --apply to write`);
    return 0;
  }

  const now = Date.now();
  await store.mutate((draft) => {
    if (all) draft.generation += 1;
    for (const f of Object.values(draft.families)) {
      if (all || f.id === familyId) revokeFamilyIn(f, 'cli', now);
    }
  });
  // The mark goes only once the revocation is durable: a failed write or directory fsync throws above and leaves it.
  if (all) clearDirtyMark(store.dir);
  out(`done: ${what}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await run(process.argv.slice(2), process.env, (line) => console.log(line));
}
