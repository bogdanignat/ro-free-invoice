import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

import { logger } from './logger.js';
import { STATE_FILE, replaceFile, syncDirectory } from './stateFile.js';

const DEFAULT_STATE_DIR = '/data';
export const MAX_CONSUMED = 200;
/** The `<familyId>` half of a refresh token: 16 random bytes, base64url. */
export const FAMILY_ID_PATTERN = '[A-Za-z0-9_-]{22}';

const hexHash = z.string().regex(/^[0-9a-f]{64}$/);
const timestamp = z.number().int().nonnegative();

const familySchema = z.object({
  id: z.string().min(1),
  clientId: z.string().min(1),
  scope: z.string(),
  resource: z.string(),
  createdAt: timestamp,
  lastUsedAt: timestamp,
  expiresAt: timestamp,
  absoluteExpiresAt: timestamp,
  revokedAt: timestamp.optional(),
  revokeReason: z.enum(['reuse', 'cli']).optional(),
  currentHash: hexHash,
  consumed: z.array(hexHash).max(MAX_CONSUMED),
}).strict();

const stateSchema = z.object({
  version: z.literal(1),
  generation: timestamp,
  families: z.record(z.string(), familySchema),
}).strict().refine((s) => Object.entries(s.families).every(([key, family]) => key === family.id), {
  message: 'family key must equal family id',
});

export type Family = z.infer<typeof familySchema>;
export type OAuthState = z.infer<typeof stateSchema>;

export function resolveStateDir(env: Record<string, string | undefined>): string {
  return env.MCP_STATE_DIR?.trim() || DEFAULT_STATE_DIR;
}

export function getFamily(state: OAuthState, id: string): Family | undefined {
  return Object.hasOwn(state.families, id) ? state.families[id] : undefined;
}

export function isFamilyActive(family: Family, now: number): boolean {
  return family.revokedAt === undefined && now < family.expiresAt && now < family.absoluteExpiresAt;
}

export function revokeFamilyIn(family: Family, reason: 'reuse' | 'cli', now: number): void {
  if (family.revokedAt !== undefined) return;
  family.revokedAt = now;
  family.revokeReason = reason;
}

function parseState(raw: string, file: string): OAuthState {
  const refuse = (why: string): Error => new Error(`${file}: ${why}; refusing to start (file left untouched)`);
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw refuse('corrupt (not valid JSON)');
  }
  const version = (json as { version?: unknown } | null)?.version;
  if (version !== 1) throw refuse(`unknown version ${JSON.stringify(version)}`);
  const parsed = stateSchema.safeParse(json);
  if (!parsed.success) {
    const where = parsed.error.issues.map((i) => i.path.join('.') || '(root)').join(', ');
    throw refuse(`invalid schema at ${where}`);
  }
  return parsed.data;
}

export class OAuthStateStore {
  private current: OAuthState | undefined;
  private serialized = '';
  private tail: Promise<unknown> = Promise.resolve();
  private unpersisted = false;
  /** Told on every unpersisted change and when it gets persisted, so the server can set (and retry) the dirty mark. */
  onDirtyChange: ((dirty: boolean) => void) | undefined;

  /**
   * `syncDir` is injectable so tests can fail the step after `rename`. With `strictDirSync` a failed directory fsync
   * makes `mutate` throw (after memory follows the file) instead of only logging it.
   */
  constructor(
    readonly dir: string,
    readonly syncDir: (dir: string) => Promise<void> = syncDirectory,
    private readonly strictDirSync = false,
  ) {}

  /** True while memory holds a change (a reuse revocation) that the file lacks. */
  get dirty(): boolean {
    return this.unpersisted;
  }

  private setDirty(dirty: boolean): void {
    if (!dirty && !this.unpersisted) return;
    this.unpersisted = dirty;
    this.onDirtyChange?.(dirty);
  }

  /** (Re)reads the file. Missing file = empty state; anything unreadable or invalid throws and leaves it alone. */
  load(): void {
    try {
      if (!statSync(this.dir).isDirectory()) throw new Error('not a directory');
      accessSync(this.dir, constants.W_OK | constants.X_OK);
    } catch (err) {
      throw new Error(`MCP_STATE_DIR ${this.dir} must be an existing, writable directory (${String(err)})`);
    }
    const file = join(this.dir, STATE_FILE);
    let raw: string | undefined;
    try {
      raw = readFileSync(file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`${file}: unreadable (${String(err)})`);
    }
    this.current = raw === undefined ? { version: 1, generation: 0, families: {} } : parseState(raw, file);
    this.serialized = `${JSON.stringify(this.current)}\n`;
    this.unpersisted = false;
  }

  get state(): Readonly<OAuthState> {
    if (!this.current) this.load();
    return this.current as OAuthState;
  }

  /**
   * Serialized read-modify-write. `fn` edits a copy; the copy is persisted (when it changed) before it
   * replaces the in-memory state. A write failing before `rename` throws and leaves memory as it was,
   * unless `keepOnFailure(value)`: then memory takes the copy anyway and stays `dirty` until the next successful write persists it.
   * After `rename` the file holds the copy, so memory follows it even if the directory fsync fails (logged; thrown when strict).
   */
  mutate<T>(fn: (draft: OAuthState) => T, keepOnFailure?: (value: T) => boolean): Promise<T> {
    const run = async (): Promise<T> => {
      const draft = structuredClone(this.state) as OAuthState;
      const value = fn(draft);
      const data = `${JSON.stringify(draft)}\n`;
      if (data === this.serialized) return value;
      try {
        await replaceFile(this.dir, data);
      } catch (err) {
        if (keepOnFailure?.(value)) {
          this.current = draft;
          this.setDirty(true);
        }
        throw err;
      }
      this.current = draft;
      this.serialized = data;
      this.setDirty(false);
      await this.syncDir(this.dir).catch((err: NodeJS.ErrnoException) => {
        logger.error('oauth_state_dir_fsync_failed', { code: err.code });
        if (this.strictDirSync) throw err;
      });
      return value;
    };
    const result = this.tail.then(run);
    this.tail = result.catch(() => undefined);
    return result;
  }

  /** Waits for queued writes and retries an unpersisted change; true when the file holds everything in memory. */
  async settle(): Promise<boolean> {
    try {
      await this.mutate(() => undefined);
    } catch {
      // a failed retry is what `dirty` reports
    }
    return !this.dirty;
  }
}

export const oauthStore = new OAuthStateStore(resolveStateDir(process.env));
