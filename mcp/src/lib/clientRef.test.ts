import { createHash } from 'node:crypto';

import { clientRefOf } from './clientRef.js';

describe('clientRefOf', () => {
  it('is the first 16 hex chars of sha256 and never contains the id', () => {
    const id = 'eyJhbGciOiJIUzI1NiJ9.client-name.sig';
    expect(clientRefOf(id)).toBe(createHash('sha256').update(id).digest('hex').slice(0, 16));
    expect(clientRefOf(id)).toMatch(/^[0-9a-f]{16}$/);
  });
});
