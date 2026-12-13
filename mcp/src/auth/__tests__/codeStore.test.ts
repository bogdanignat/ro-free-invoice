import { describe, it, expect } from 'vitest';

import { issueCode, consumeCode, type CodePayload } from '../codeStore.js';

function payload(scope: string, expiresAt: number): CodePayload {
  return {
    clientId: 'client-under-test',
    redirectUri: 'http://127.0.0.1:9999/callback',
    codeChallenge: 'challenge-value',
    scope,
    expiresAt,
  };
}

describe('codeStore', () => {
  it('is single-use: second consumeCode returns null', () => {
    const code = issueCode(payload('single-use', Date.now() + 60_000));

    const first = consumeCode(code);
    expect(first).not.toBeNull();
    expect(first?.scope).toBe('single-use');

    const second = consumeCode(code);
    expect(second).toBeNull();
  });

  it('rejects an expired code', () => {
    const code = issueCode(payload('expired', Date.now() - 1));

    expect(consumeCode(code)).toBeNull();
  });

  it('returns null for an unknown code', () => {
    expect(consumeCode('never-issued')).toBeNull();
  });

  it('evicts the oldest entry once the 200-entry cap is exceeded', () => {
    const codes: string[] = [];
    for (let i = 0; i < 201; i += 1) {
      codes.push(issueCode(payload(`cap-${i}`, Date.now() + 60_000)));
    }

    // Oldest (first issued) must have been evicted to make room for the 201st.
    expect(consumeCode(codes[0])).toBeNull();

    // The most recently issued entry must still be present.
    const last = consumeCode(codes[200]);
    expect(last).not.toBeNull();
    expect(last?.scope).toBe('cap-200');
  });
});
