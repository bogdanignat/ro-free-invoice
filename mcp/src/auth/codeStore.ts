import { randomBytes } from 'node:crypto';

export interface CodePayload {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  scope: string;
  resource?: string;
  expiresAt: number;
}

const MAX_ENTRIES = 200;

// In-memory only — a code is a single-request handoff between /authorize and
// /token, never meant to survive a restart. A multi-instance deployment would
// need a shared store; out of scope here.
const store = new Map<string, CodePayload>();

function sweepExpired(): void {
  const now = Date.now();
  for (const [code, payload] of store) {
    if (payload.expiresAt <= now) {
      store.delete(code);
    }
  }
}

function enforceCap(): void {
  // Map preserves insertion order, so the first key is the oldest entry.
  while (store.size >= MAX_ENTRIES) {
    const oldestKey = store.keys().next().value;
    if (oldestKey === undefined) break;
    store.delete(oldestKey);
  }
}

export function issueCode(payload: CodePayload): string {
  sweepExpired();
  enforceCap();

  const code = randomBytes(32).toString('base64url');
  store.set(code, payload);
  return code;
}

/** Single-use: deletes on read regardless of validity, so a code can never be replayed. */
export function consumeCode(code: string): CodePayload | null {
  const payload = store.get(code);
  store.delete(code);

  if (!payload) return null;
  if (payload.expiresAt <= Date.now()) return null;

  return payload;
}
