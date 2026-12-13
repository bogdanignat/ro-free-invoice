import { describe, it, expect } from 'vitest';

import { isPolicyAllowed, redirectUriMatches, VENDOR_REDIRECT_URIS } from '../redirectPolicy.js';

describe('redirectPolicy', () => {
  describe('isPolicyAllowed', () => {
    it('accepts every vendor URI exactly', () => {
      for (const uri of VENDOR_REDIRECT_URIS) {
        expect(isPolicyAllowed(uri)).toBe(true);
      }
    });

    it('rejects a non-vendor, non-loopback URI', () => {
      expect(isPolicyAllowed('https://evil.test/cb')).toBe(false);
    });

    it('accepts a loopback URI with any port and any path', () => {
      expect(isPolicyAllowed('http://127.0.0.1:51234/callback')).toBe(true);
      expect(isPolicyAllowed('http://localhost:9999/oauth/callback')).toBe(true);
    });

    it('rejects any URI with a fragment', () => {
      expect(isPolicyAllowed('https://claude.ai/api/mcp/auth_callback#frag')).toBe(false);
      expect(isPolicyAllowed('http://127.0.0.1:9999/callback#frag')).toBe(false);
    });

    it('rejects non-http(s) schemes', () => {
      expect(isPolicyAllowed('ftp://127.0.0.1/callback')).toBe(false);
      expect(isPolicyAllowed('javascript:alert(1)')).toBe(false);
    });

    it('rejects an unparsable URI', () => {
      expect(isPolicyAllowed('not a url')).toBe(false);
    });
  });

  describe('redirectUriMatches', () => {
    it('relaxes the port for loopback hosts', () => {
      expect(redirectUriMatches('http://127.0.0.1:1111/callback', 'http://127.0.0.1:2222/callback')).toBe(true);
    });

    it('still requires matching path/query for loopback hosts', () => {
      expect(redirectUriMatches('http://127.0.0.1:1111/callback', 'http://127.0.0.1:2222/other')).toBe(false);
    });

    it('does NOT relax the port for a non-loopback host such as claude.ai', () => {
      expect(
        redirectUriMatches('https://claude.ai:8443/api/mcp/auth_callback', 'https://claude.ai/api/mcp/auth_callback'),
      ).toBe(false);
    });

    it('matches non-loopback URIs only when byte-identical', () => {
      expect(
        redirectUriMatches('https://claude.ai/api/mcp/auth_callback', 'https://claude.ai/api/mcp/auth_callback'),
      ).toBe(true);
    });
  });
});
