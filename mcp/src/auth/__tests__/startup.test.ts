import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { loadConfig } from '../config.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'rfi-mcp-cfg-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const HASH = 'a'.repeat(64);
const SIGNING = Buffer.alloc(32, 7).toString('base64');
const TOKEN = 'x'.repeat(32);

function env(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  const file = (name: string, value: string) => { const p = join(dir, name); writeFileSync(p, `${value}\n`); return p; };
  return {
    MCP_OAUTH_CLIENT_ID: 'client',
    MCP_OAUTH_CLIENT_SECRET_HASH_FILE: file('csh', HASH),
    MCP_OAUTH_SIGNING_SECRET_FILE: file('sig', SIGNING),
    MCP_CONSENT_PASSWORD_HASH_FILE: file('cph', HASH),
    APP_API_TOKEN_FILE: file('tok', TOKEN),
    APP_PUBLIC_ORIGIN: 'https://invoice.example.com',
    ...overrides,
  };
}

describe('loadConfig', () => {
  it('applies the invoicing defaults', () => {
    const config = loadConfig(env());
    expect(config.issuer).toBe('https://mcp.example.com');
    expect(config.resource).toBe('https://mcp.example.com/mcp');
    expect(config.appApiUrl).toBe('http://app:3000');
    expect(config.appPublicOrigin).toBe('https://invoice.example.com');
    expect(config.appApiToken).toBe(TOKEN);
  });

  it.each([
    'MCP_OAUTH_CLIENT_SECRET_HASH_FILE',
    'MCP_OAUTH_SIGNING_SECRET_FILE',
    'MCP_CONSENT_PASSWORD_HASH_FILE',
    'APP_API_TOKEN_FILE',
  ])('refuses startup when %s is unset, missing, empty or too short', (name) => {
    expect(() => loadConfig(env({ [name]: undefined }))).toThrow(name);
    expect(() => loadConfig(env({ [name]: join(dir, 'does-not-exist') }))).toThrow(name);
    const empty = join(dir, 'empty');
    writeFileSync(empty, '\n');
    expect(() => loadConfig(env({ [name]: empty }))).toThrow(name);
    const short = join(dir, 'short');
    writeFileSync(short, 'abc');
    expect(() => loadConfig(env({ [name]: short }))).toThrow(name);
  });

  it('refuses a malformed hash and a short signing secret', () => {
    const bad = join(dir, 'bad');
    writeFileSync(bad, 'z'.repeat(64));
    expect(() => loadConfig(env({ MCP_CONSENT_PASSWORD_HASH_FILE: bad }))).toThrow('sha256 hex');
    writeFileSync(bad, Buffer.alloc(16).toString('base64') + 'AAAAAAAAAAAAAAAAAAAAAAAA');
    expect(() => loadConfig(env({ MCP_OAUTH_SIGNING_SECRET_FILE: bad }))).toThrow();
  });

  it('requires APP_PUBLIC_ORIGIN, as a bare origin', () => {
    expect(() => loadConfig(env({ APP_PUBLIC_ORIGIN: undefined }))).toThrow('APP_PUBLIC_ORIGIN');
    expect(() => loadConfig(env({ APP_PUBLIC_ORIGIN: 'https://invoice.example.com/path' }))).toThrow('APP_PUBLIC_ORIGIN');
  });

  it.each([
    'http://user:pass@app:3000',
    'ftp://app:3000',
    'file:///etc/passwd',
    'http://app:3000/prefix',
    'http://app:3000/?q=1',
    'http://app:3000/#frag',
    'not a url',
  ])('refuses startup when APP_API_URL is %s', (value) => {
    expect(() => loadConfig(env({ APP_API_URL: value }))).toThrow('APP_API_URL');
  });

  it('accepts APP_API_URL as a bare http(s) origin', () => {
    expect(loadConfig(env({ APP_API_URL: 'https://app.internal:8443/' })).appApiUrl).toBe('https://app.internal:8443');
  });
});
