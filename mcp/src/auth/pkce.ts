import { createHash, timingSafeEqual } from 'node:crypto';

const VERIFIER_PATTERN = /^[A-Za-z0-9\-._~]{43,128}$/;

/** RFC 7636 §4.1 code_verifier charset + length constraints. */
export function isValidVerifier(verifier: string): boolean {
  return VERIFIER_PATTERN.test(verifier);
}

/** RFC 7636 §4.6: code_challenge = BASE64URL(SHA256(code_verifier)), S256 method. */
export function verifyS256(verifier: string, challenge: string): boolean {
  const computed = Buffer.from(createHash('sha256').update(verifier).digest('base64url'));
  const supplied = Buffer.from(challenge);

  return computed.length === supplied.length && timingSafeEqual(computed, supplied);
}
