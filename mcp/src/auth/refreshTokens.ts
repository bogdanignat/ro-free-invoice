import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

import { clientRefOf } from '../lib/clientRef.js';
import { config } from './config.js';
import { logger } from './logger.js';
import {
  FAMILY_ID_PATTERN,
  MAX_CONSUMED,
  getFamily,
  isFamilyActive,
  oauthStore,
  revokeFamilyIn,
  type OAuthState,
} from './oauthState.js';

const DAY_MS = 86_400_000;
const ABSOLUTE_TTL_MS = 90 * DAY_MS;
const REVOKED_KEEP_MS = 30 * DAY_MS;
export const MAX_ACTIVE_FAMILIES = 100;
// <familyId: 16 random bytes>.<secret: 32 random bytes>, both base64url.
const TOKEN_RE = new RegExp(`^(${FAMILY_ID_PATTERN})\\.([A-Za-z0-9_-]{43})$`);

export type RotateResult =
  | { kind: 'rotated'; token: string; familyId: string; scope: string }
  | { kind: 'reuse'; familyId: string }
  | { kind: 'invalid' };

const hashSecret = (secret: string): string => createHash('sha256').update(secret).digest('hex');
const sameHash = (a: string, b: string): boolean => timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));

function pruneFamilies(state: OAuthState, now: number): void {
  for (const [id, family] of Object.entries(state.families)) {
    const expired = now >= family.expiresAt || now >= family.absoluteExpiresAt;
    const longRevoked = family.revokedAt !== undefined && now - family.revokedAt > REVOKED_KEEP_MS;
    if (expired || longRevoked) delete state.families[id];
  }
}

/** One authorization = one family. Returns null when the active-family limit is reached. */
export async function createFamily(
  clientId: string,
  scope: string,
  resource: string,
): Promise<{ familyId: string; token: string } | null> {
  const id = randomBytes(16).toString('base64url');
  const secret = randomBytes(32).toString('base64url');

  const created = await oauthStore.mutate((draft) => {
    const now = Date.now();
    pruneFamilies(draft, now);
    if (Object.values(draft.families).filter((f) => isFamilyActive(f, now)).length >= MAX_ACTIVE_FAMILIES) return false;
    draft.families[id] = {
      id,
      clientId,
      scope,
      resource,
      createdAt: now,
      lastUsedAt: now,
      expiresAt: Math.min(now + config.refreshTtlSec * 1000, now + ABSOLUTE_TTL_MS),
      absoluteExpiresAt: now + ABSOLUTE_TTL_MS,
      currentHash: hashSecret(secret),
      consumed: [],
    };
    return true;
  });

  if (!created) {
    logger.warn('oauth_family_limit', { clientRef: clientRefOf(clientId) });
    return null;
  }
  return { familyId: id, token: `${id}.${secret}` };
}

/**
 * Single-use rotation. A hash already in `consumed` is a reuse: the whole family is revoked.
 * Calls are serialized by the store, so two concurrent refreshes with one token end as reuse.
 * A reuse revocation holds in memory even if persisting it fails (the call then throws).
 */
export async function rotateRefreshToken(token: string, clientId: string): Promise<RotateResult> {
  const match = TOKEN_RE.exec(token);
  if (!match) return { kind: 'invalid' };
  const [, familyId, secret] = match;
  const hash = hashSecret(secret);

  return oauthStore.mutate((draft): RotateResult => {
    const now = Date.now();
    const family = getFamily(draft, familyId);
    if (!family || family.clientId !== clientId || !isFamilyActive(family, now)) return { kind: 'invalid' };

    if (sameHash(family.currentHash, hash)) {
      const next = randomBytes(32).toString('base64url');
      family.consumed = [...family.consumed, family.currentHash].slice(-MAX_CONSUMED);
      family.currentHash = hashSecret(next);
      family.lastUsedAt = now;
      family.expiresAt = Math.min(now + config.refreshTtlSec * 1000, family.absoluteExpiresAt);
      return { kind: 'rotated', token: `${familyId}.${next}`, familyId, scope: family.scope };
    }

    // No early exit: the comparison time must not reveal which consumed hash matched.
    if (family.consumed.reduce((hit, old) => sameHash(old, hash) || hit, false)) {
      revokeFamilyIn(family, 'reuse', now);
      logger.warn('oauth_refresh_reuse', { clientRef: clientRefOf(clientId), familyId });
      return { kind: 'reuse', familyId };
    }
    return { kind: 'invalid' };
  }, (outcome) => outcome.kind === 'reuse');
}

/** In-memory check used on every MCP request. */
export function isSessionFamilyActive(familyId: string): boolean {
  const family = getFamily(oauthStore.state, familyId);
  return family !== undefined && isFamilyActive(family, Date.now());
}
