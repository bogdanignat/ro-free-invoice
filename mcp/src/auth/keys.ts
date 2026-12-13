import { hkdfSync } from 'node:crypto';

import { config } from './config.js';

const HKDF_SALT = Buffer.from('rfi-mcp-oauth');
const DERIVED_KEY_LENGTH = 32;

export type KeyLabel = 'access' | 'client-reg' | 'client-secret' | 'consent-form';

const cache = new Map<KeyLabel, Uint8Array>();

/**
 * Derives a purpose-scoped signing/HMAC key from the single
 * MCP_OAUTH_SIGNING_SECRET via HKDF-SHA256, so a leak/compromise of one
 * subsystem's key (e.g. refresh tokens) doesn't also expose another's
 * (e.g. DCR client-id JWS). Memoized per label — HKDF is deterministic for a
 * given (secret, salt, info) so recomputation would be wasted work, not a
 * correctness issue.
 */
export function deriveKey(label: KeyLabel): Uint8Array {
  const cached = cache.get(label);
  if (cached) return cached;

  const derived = new Uint8Array(
    hkdfSync('sha256', config.signingSecret, HKDF_SALT, Buffer.from(label), DERIVED_KEY_LENGTH),
  );
  cache.set(label, derived);
  return derived;
}
