import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { logger } from './logger.js';

const DEFAULT_ISSUER = 'https://mcp.example.com';
const DEFAULT_RESOURCE = 'https://mcp.example.com/mcp';
const DEFAULT_TOKEN_TTL_SECONDS = 3600;
const DEFAULT_REFRESH_TTL_SECONDS = 2592000;
const DEFAULT_CODE_TTL_SECONDS = 60;
const DEFAULT_CLIENT_EPOCH = 1;
const MIN_SIGNING_SECRET_BYTES = 32;
// Same floor as the app's AUTH_TOKEN_FILE (kernel/auth/auth.ts).
const MIN_API_TOKEN_CHARS = 32;
const DEFAULT_APP_API_URL = 'http://app:3000';

// Kept in sync with redirectPolicy.VENDOR_REDIRECT_URIS by hand. Not imported
// from there: config.ts must stay a dependency-free base module (everything
// else, including redirectPolicy.ts, imports config.ts) — importing back
// from redirectPolicy.ts here would create a circular import that is only
// safe if config.ts happens to load first, which future callers could
// silently break.
const DEFAULT_STATIC_REDIRECT_URIS = [
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
  'https://chatgpt.com/connector_platform_oauth_redirect',
  'https://chatgpt.com/backend-api/aip/connectors/links/oauth/callback',
  'https://vertexaisearch.cloud.google.com/oauth-redirect',
];

const DEFAULT_ALLOWED_ORIGINS = [
  'https://claude.ai',
  'https://claude.com',
  'https://chatgpt.com',
  'https://vertexaisearch.cloud.google.com',
];

export interface OAuthConfig {
  issuer: string;
  resource: string;
  clientId: string;
  clientSecretHash: string;
  signingSecret: Uint8Array;
  tokenTtlSec: number;
  appApiUrl: string;
  appPublicOrigin: string;
  appApiToken: string;
  consentPasswordHash: string;
  refreshTtlSec: number;
  codeTtlSec: number;
  clientEpoch: number;
  allowDcr: boolean;
  extraRedirectUris: string[];
  staticRedirectUris: string[];
  allowedOrigins: string[];
}

type Env = Record<string, string | undefined>;

function requireEnv(env: Env, name: string): string {
  const value = env[name]?.trim();
  if (!value) {
    throw new Error(`${name} must be set`);
  }
  return value;
}

/** Secrets come from files (docker secrets), never from a variable holding the value. */
function readSecretFile(env: Env, name: string, minChars: number): string {
  const path = requireEnv(env, `${name}_FILE`);
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8').trim();
  } catch {
    throw new Error(`${name}_FILE must point to a readable file`);
  }
  if (raw.length < minChars) {
    throw new Error(`${name}_FILE must contain at least ${minChars} characters`);
  }
  return raw;
}

function readUrl(env: Env, name: string, fallback: string): string {
  const value = env[name]?.trim() || fallback;
  try {
    return new URL(value).toString().replace(/\/$/, '');
  } catch {
    throw new Error(`${name} must be an absolute URL`);
  }
}

/** An http(s) origin only: no credentials (they would be logged) and no path (`new URL(path, base)` drops it). */
function readOrigin(env: Env, name: string, fallback?: string): URL {
  const url = new URL(readUrl(env, name, fallback ?? requireEnv(env, name)));
  const isHttp = url.protocol === 'http:' || url.protocol === 'https:';
  if (!isHttp || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error(`${name} must be an http(s) origin without credentials, path, query or fragment`);
  }
  return url;
}

function readTokenTtl(env: Env): number {
  const raw = env.MCP_OAUTH_TOKEN_TTL ?? String(DEFAULT_TOKEN_TTL_SECONDS);
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error('MCP_OAUTH_TOKEN_TTL must be a positive integer number of seconds');
  }
  return value;
}

function readPositiveInt(env: Env, name: string, fallback: number): number {
  const raw = env[name] ?? String(fallback);
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

function readBool(env: Env, name: string, fallback: boolean): boolean {
  const raw = env[name]?.trim().toLowerCase();
  if (raw === undefined || raw === '') return fallback;
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  throw new Error(`${name} must be "true" or "false"`);
}

function readRedirectUriCsvList(env: Env, name: string, fallback: string[]): string[] {
  const raw = env[name]?.trim();
  if (!raw) return fallback;

  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map((entry) => {
      if (!URL.canParse(entry)) {
        throw new Error(`${name} entries must be absolute URLs (invalid: ${entry})`);
      }
      return entry;
    });
}

function readOriginCsvList(env: Env, name: string, fallback: string[]): string[] {
  const values = readRedirectUriCsvList(env, name, fallback);
  return [...new Set(values.map((entry) => {
    const url = new URL(entry);
    if (url.origin === 'null' || url.pathname !== '/' || url.search || url.hash) {
      throw new Error(`${name} entries must be origins without path, query or fragment (invalid: ${entry})`);
    }
    return url.origin;
  }))];
}

function readHexHash(env: Env, name: string): string {
  const hash = readSecretFile(env, name, 64).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hash)) {
    throw new Error(`${name}_FILE must contain a 64-character sha256 hex string`);
  }
  return hash;
}

function readSigningSecret(env: Env): Uint8Array {
  const raw = readSecretFile(env, 'MCP_OAUTH_SIGNING_SECRET', MIN_SIGNING_SECRET_BYTES);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw) || raw.length % 4 !== 0) {
    throw new Error('MCP_OAUTH_SIGNING_SECRET_FILE must contain base64-encoded random bytes');
  }

  const decoded = Buffer.from(raw, 'base64');
  if (decoded.length < MIN_SIGNING_SECRET_BYTES) {
    throw new Error('MCP_OAUTH_SIGNING_SECRET_FILE must decode to at least 32 bytes');
  }

  return decoded;
}

/** Reads and validates every setting; any missing or malformed value refuses startup. */
export function loadConfig(env: Env): OAuthConfig {
  return {
    issuer: readUrl(env, 'MCP_OAUTH_ISSUER', DEFAULT_ISSUER),
    resource: readUrl(env, 'MCP_OAUTH_RESOURCE', DEFAULT_RESOURCE),
    clientId: requireEnv(env, 'MCP_OAUTH_CLIENT_ID'),
    clientSecretHash: readHexHash(env, 'MCP_OAUTH_CLIENT_SECRET_HASH'),
    signingSecret: readSigningSecret(env),
    tokenTtlSec: readTokenTtl(env),
    appApiUrl: readOrigin(env, 'APP_API_URL', DEFAULT_APP_API_URL).origin,
    appPublicOrigin: readOrigin(env, 'APP_PUBLIC_ORIGIN').origin,
    appApiToken: readSecretFile(env, 'APP_API_TOKEN', MIN_API_TOKEN_CHARS),
    consentPasswordHash: readHexHash(env, 'MCP_CONSENT_PASSWORD_HASH'),
    refreshTtlSec: readPositiveInt(env, 'MCP_OAUTH_REFRESH_TTL', DEFAULT_REFRESH_TTL_SECONDS),
    codeTtlSec: readPositiveInt(env, 'MCP_OAUTH_CODE_TTL', DEFAULT_CODE_TTL_SECONDS),
    clientEpoch: readPositiveInt(env, 'MCP_OAUTH_CLIENT_EPOCH', DEFAULT_CLIENT_EPOCH),
    allowDcr: readBool(env, 'MCP_OAUTH_ALLOW_DCR', true),
    extraRedirectUris: readRedirectUriCsvList(env, 'MCP_OAUTH_EXTRA_REDIRECT_URIS', []),
    staticRedirectUris: readRedirectUriCsvList(env, 'MCP_OAUTH_STATIC_REDIRECT_URIS', DEFAULT_STATIC_REDIRECT_URIS),
    allowedOrigins: readOriginCsvList(env, 'MCP_ALLOWED_ORIGINS', DEFAULT_ALLOWED_ORIGINS),
  };
}

export const config: OAuthConfig = loadConfig(process.env);

if (!config.issuer.startsWith('https:')) {
  const issuerHost = new URL(config.issuer).hostname;
  if (issuerHost !== 'localhost' && issuerHost !== '127.0.0.1') {
    logger.warn('insecure_issuer_scheme', { issuer: config.issuer });
  }
}

export function verifyClientSecret(secret: string): boolean {
  const suppliedHash = createHash('sha256').update(secret).digest();
  const expectedHash = Buffer.from(config.clientSecretHash, 'hex');

  return suppliedHash.length === expectedHash.length && timingSafeEqual(suppliedHash, expectedHash);
}

export function verifyConsentPassword(password: string): boolean {
  const suppliedHash = createHash('sha256').update(password).digest();
  const expectedHash = Buffer.from(config.consentPasswordHash, 'hex');

  return suppliedHash.length === expectedHash.length && timingSafeEqual(suppliedHash, expectedHash);
}
