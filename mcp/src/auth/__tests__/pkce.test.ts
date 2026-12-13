import { describe, it, expect } from 'vitest';

import { isValidVerifier, verifyS256 } from '../pkce.js';

// RFC 7636 Appendix B known-good vector.
const RFC_VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const RFC_CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

function charsetString(length: number): string {
  return 'a'.repeat(length);
}

describe('pkce', () => {
  describe('verifyS256', () => {
    it('validates the RFC 7636 known-good vector', () => {
      expect(verifyS256(RFC_VERIFIER, RFC_CHALLENGE)).toBe(true);
    });

    it('rejects a wrong verifier', () => {
      expect(verifyS256('a-completely-different-verifier-value-here', RFC_CHALLENGE)).toBe(false);
    });

    it('returns false (not throw) when computed/supplied lengths mismatch', () => {
      expect(() => verifyS256(RFC_VERIFIER, 'short')).not.toThrow();
      expect(verifyS256(RFC_VERIFIER, 'short')).toBe(false);
    });
  });

  describe('isValidVerifier', () => {
    it('rejects 42 chars (below minimum)', () => {
      expect(isValidVerifier(charsetString(42))).toBe(false);
    });

    it('accepts 43 chars (minimum)', () => {
      expect(isValidVerifier(charsetString(43))).toBe(true);
    });

    it('accepts 128 chars (maximum)', () => {
      expect(isValidVerifier(charsetString(128))).toBe(true);
    });

    it('rejects 129 chars (above maximum)', () => {
      expect(isValidVerifier(charsetString(129))).toBe(false);
    });

    it('rejects an out-of-charset character', () => {
      expect(isValidVerifier(`${charsetString(42)}!`)).toBe(false);
    });
  });
});
