import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SCRIPT = fileURLToPath(new URL('../../../scripts/gen-oauth-secrets.mjs', import.meta.url));

function runScript(input: string) {
  return spawnSync(process.execPath, [SCRIPT], { input, encoding: 'utf8' });
}

describe('gen-oauth-secrets', () => {
  it.each([
    ['empty', '\n'],
    ['15 characters', `${'p'.repeat(15)}\n`],
  ])('refuses a consent password that is %s, without printing secrets', (_label, input) => {
    const result = runScript(input);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('at least 16 characters');
    expect(result.stdout).not.toMatch(/MCP_|[0-9a-f]{32}/);
  });

  it('accepts a 16-character consent password and prints its sha256', () => {
    const password = 'p'.repeat(16);
    const result = runScript(`${password}\n`);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    const hash = createHash('sha256').update(password).digest('hex');
    expect(result.stdout).toContain(`MCP_CONSENT_PASSWORD_HASH_FILE content: ${hash}\n`);
    expect(result.stdout).not.toContain(password);

    const clientSecret = /MCP_OAUTH_CLIENT_SECRET \(raw[^)]*\): (\S+)/.exec(result.stdout)?.[1] ?? '';
    const clientSecretHash = createHash('sha256').update(clientSecret).digest('hex');
    expect(result.stdout).toContain(`MCP_OAUTH_CLIENT_SECRET_HASH_FILE content: ${clientSecretHash}\n`);
  });
});
