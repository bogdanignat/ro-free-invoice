import { describe, it, expect } from 'vitest';

import { renderConsentPage } from '../consentPage.js';

const XSS_NAME = '<script>alert(1)</script>';

function baseParams(overrides: Partial<Parameters<typeof renderConsentPage>[0]> = {}): Parameters<typeof renderConsentPage>[0] {
  return {
    clientId: 'client-under-test',
    redirectUri: 'http://127.0.0.1:9999/callback',
    scope: 'mcp:tools',
    formToken: 'form-token-value',
    hidden: { client_id: 'client-under-test', redirect_uri: 'http://127.0.0.1:9999/callback' },
    ...overrides,
  };
}

describe('consentPage', () => {
  it('escapes a malicious clientName', () => {
    const html = renderConsentPage(baseParams({ clientName: XSS_NAME }));

    expect(html).not.toContain(XSS_NAME);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('renders every hidden entry as a hidden input', () => {
    const hidden = { a: '1', b: 'two', client_id: 'abc' };
    const html = renderConsentPage(baseParams({ hidden }));

    for (const [name, value] of Object.entries(hidden)) {
      expect(html).toContain(`<input type="hidden" name="${name}" value="${value}">`);
    }
  });

  it('includes the form_token', () => {
    const html = renderConsentPage(baseParams({ formToken: 'unique-form-token-xyz' }));

    expect(html).toContain('name="form_token" value="unique-form-token-xyz"');
  });

  it('contains no <script tag anywhere, even with hostile input', () => {
    const html = renderConsentPage(baseParams({ clientName: XSS_NAME, error: XSS_NAME }));

    expect(html.toLowerCase()).not.toContain('<script');
  });
});
