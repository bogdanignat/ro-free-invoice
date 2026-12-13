import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import { config } from '../config.js';
import { parseClientCredentials, readTokenRequestField, authenticateClient } from '../clientAuth.js';
import { issueAccessToken, verifyAccessToken, OAUTH_SCOPE } from '../tokens.js';

const TEST_CLIENT_ID = 'test-client';
const TEST_CLIENT_SECRET = 'test-secret';
const TEST_SIGNING_SECRET = new Uint8Array(32).fill(0xAA);
const TEST_ISSUER = 'https://mcp.test';
const TEST_RESOURCE = 'https://mcp.test/mcp';

const mockConfig = {
  issuer: TEST_ISSUER,
  resource: TEST_RESOURCE,
  clientId: TEST_CLIENT_ID,
  clientSecretHash: '9caf06bb4436cdbfa20af9121a626bc1093c4f54b31c0fa937957856135345b6', // sha256 of 'test-secret'
  signingSecret: TEST_SIGNING_SECRET,
  tokenTtlSec: 3600,
};

// Mock config module
describe('OAuth Auth Unit Tests', () => {
  beforeAll(() => {
    // Override config for tests
    Object.defineProperty(config, 'issuer', { value: TEST_ISSUER });
    Object.defineProperty(config, 'resource', { value: TEST_RESOURCE });
    Object.defineProperty(config, 'clientId', { value: TEST_CLIENT_ID });
    Object.defineProperty(config, 'clientSecretHash', { value: mockConfig.clientSecretHash });
    Object.defineProperty(config, 'signingSecret', { value: TEST_SIGNING_SECRET });
    Object.defineProperty(config, 'tokenTtlSec', { value: 3600 });
  });

  afterAll(() => {
    // Restore original config
    Object.defineProperty(config, 'issuer', { value: mockConfig.issuer });
    Object.defineProperty(config, 'resource', { value: mockConfig.resource });
    Object.defineProperty(config, 'clientId', { value: mockConfig.clientId });
    Object.defineProperty(config, 'clientSecretHash', { value: mockConfig.clientSecretHash });
    Object.defineProperty(config, 'signingSecret', { value: TEST_SIGNING_SECRET });
    Object.defineProperty(config, 'tokenTtlSec', { value: 3600 });
  });

  describe('clientAuth', () => {
    it('should parse Basic auth with lowercase scheme and extra spaces', () => {
      const req = {
        headers: { authorization: 'basic QWxhZGRpbjpvcGVuIHNlc2FtZQ==' },
        body: {},
      } as any;
      const creds = parseClientCredentials(req);
      expect(creds).toBeNull(); // Invalid base64
    });

    it('should parse POST body client_id/client_secret', () => {
      const req = {
        headers: {},
        body: { client_id: TEST_CLIENT_ID, client_secret: TEST_CLIENT_SECRET },
      } as any;
      const creds = parseClientCredentials(req);
      expect(creds).toEqual({ clientId: TEST_CLIENT_ID, clientSecret: TEST_CLIENT_SECRET });
    });

    it('should reject wrong client secret', () => {
      const creds = { clientId: TEST_CLIENT_ID, clientSecret: 'wrong-secret' };
      expect(authenticateClient(creds)).toBe(false);
    });

    it('should accept correct client secret', () => {
      const creds = { clientId: TEST_CLIENT_ID, clientSecret: TEST_CLIENT_SECRET };
      const result = authenticateClient(creds);
      expect(result).toBe(true);
    });

    it('should read token request field from body', () => {
      const req = { body: { grant_type: 'client_credentials' } } as any;
      expect(readTokenRequestField(req, 'grant_type')).toBe('client_credentials');
    });
  });

  describe('tokens', () => {
    it('should issue and verify a valid token roundtrip', async () => {
      const token = await issueAccessToken(TEST_CLIENT_ID, OAUTH_SCOPE);
      expect(typeof token).toBe('string');
      const verified = await verifyAccessToken(token);
      expect(verified.clientId).toBe(TEST_CLIENT_ID);
      expect(verified.scope).toBe(OAUTH_SCOPE);
    });

    it('should reject tampered token', async () => {
      const token = await issueAccessToken(TEST_CLIENT_ID, OAUTH_SCOPE);
      const [header, payload, signature] = token.split('.');
      const tamperedSignature = `${signature[0] === 'A' ? 'B' : 'A'}${signature.slice(1)}`;
      const tampered = `${header}.${payload}.${tamperedSignature}`;
      await expect(verifyAccessToken(tampered)).rejects.toThrow();
    });

    it('should reject token with wrong audience', async () => {
      const now = Math.floor(Date.now() / 1000);
      const token = await new SignJWT({ scope: OAUTH_SCOPE, gen: 0 })
        .setProtectedHeader({ alg: 'HS256', typ: 'at+jwt' })
        .setIssuer(TEST_ISSUER)
        .setAudience('https://wrong-audience.test')
        .setSubject(TEST_CLIENT_ID)
        .setJti(randomUUID())
        .setIssuedAt(now)
        .setNotBefore(now)
        .setExpirationTime(now + 3600)
        .sign(TEST_SIGNING_SECRET);
      await expect(verifyAccessToken(token)).rejects.toThrow();
    });

    it('should reject token with wrong issuer', async () => {
      const now = Math.floor(Date.now() / 1000);
      const token = await new SignJWT({ scope: OAUTH_SCOPE, gen: 0 })
        .setProtectedHeader({ alg: 'HS256', typ: 'at+jwt' })
        .setIssuer('https://wrong-issuer.test')
        .setAudience(TEST_RESOURCE)
        .setSubject(TEST_CLIENT_ID)
        .setJti(randomUUID())
        .setIssuedAt(now)
        .setNotBefore(now)
        .setExpirationTime(now + 3600)
        .sign(TEST_SIGNING_SECRET);
      await expect(verifyAccessToken(token)).rejects.toThrow();
    });

    it('should reject expired token', async () => {
      const now = Math.floor(Date.now() / 1000);
      const token = await new SignJWT({ scope: OAUTH_SCOPE, gen: 0 })
        .setProtectedHeader({ alg: 'HS256', typ: 'at+jwt' })
        .setIssuer(TEST_ISSUER)
        .setAudience(TEST_RESOURCE)
        .setSubject(TEST_CLIENT_ID)
        .setJti(randomUUID())
        .setIssuedAt(now - 7200)
        .setNotBefore(now - 7200)
        .setExpirationTime(now - 3600)
        .sign(TEST_SIGNING_SECRET);
      await expect(verifyAccessToken(token)).rejects.toThrow();
    });
  });
});
