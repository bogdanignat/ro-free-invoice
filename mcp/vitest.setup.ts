// Secrets come from files (docker-secrets style), so the fixtures are written to a private temp dir.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'rfi-mcp-test-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

function secretFile(name: string, value: string): string {
  const path = join(dir, name);
  writeFileSync(path, `${value}\n`, { mode: 0o600 });
  return path;
}

// Private per test file (setup runs once per file), so state never leaks between files.
mkdirSync(join(dir, 'state'));
process.env.MCP_STATE_DIR = join(dir, 'state');
process.env.MCP_OAUTH_ISSUER = 'https://mcp.example.com';
process.env.MCP_OAUTH_CLIENT_ID = 'test-client';
// sha256 of the fixture secret 'test-secret'
process.env.MCP_OAUTH_CLIENT_SECRET_HASH_FILE = secretFile('client-secret-hash', '9caf06bb4436cdbfa20af9121a626bc1093c4f54b31c0fa937957856135345b6');
process.env.MCP_OAUTH_SIGNING_SECRET_FILE = secretFile('signing-secret', 'D+g7Pb95GF7TMtti0cHSBnF/7jY/E/AOM8/8fKe2l2c=');
// sha256 of the fixture password 'test-consent-password'
process.env.MCP_CONSENT_PASSWORD_HASH_FILE = secretFile('consent-hash', '429c7d9db3c1f1e645ceda71aa1fe7bf5c7f1bfc170435d7b36d1368481d5ad0');
process.env.APP_API_TOKEN_FILE = secretFile('app-api-token', 'test-app-api-token-0123456789abcdef');
process.env.APP_PUBLIC_ORIGIN = 'https://invoice.example.com';
// Unreachable on purpose: HTTP-level tests that do not inject a client never reach a real app.
process.env.APP_API_URL = 'http://127.0.0.1:1';
