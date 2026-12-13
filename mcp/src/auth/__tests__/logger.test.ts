import { describe, expect, it } from 'vitest';

import { clip, safeOrigin } from '../logger.js';

describe('clip', () => {
  it('keeps short values and caps long ones', () => {
    expect(clip('abc')).toBe('abc');
    expect(clip('y'.repeat(10_000))).toHaveLength(201);
  });
});

describe('safeOrigin', () => {
  it('keeps only the origin, caps a long host and marks what does not parse', () => {
    expect(safeOrigin('http://127.0.0.1:8765/callback?code=x')).toBe('http://127.0.0.1:8765');
    expect(safeOrigin(`https://${'h'.repeat(250)}.example/cb`)).toHaveLength(201);
    expect(safeOrigin('not a url')).toBe('invalid');
  });
});
