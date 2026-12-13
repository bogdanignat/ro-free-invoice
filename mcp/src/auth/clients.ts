import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { SignJWT, jwtVerify, type JWTPayload } from 'jose';

import { config, verifyClientSecret } from './config.js';
import { deriveKey } from './keys.js';
import { isPolicyAllowed } from './redirectPolicy.js';

export type TokenEndpointAuthMethod = 'client_secret_basic' | 'client_secret_post' | 'none';

export interface RegisteredClient {
  clientId: string;
  clientName?: string;
  redirectUris: string[];
  tokenEndpointAuthMethod: TokenEndpointAuthMethod;
  isStatic: boolean;
}

export type ClientMetadata = Pick<RegisteredClient, 'clientName' | 'redirectUris' | 'tokenEndpointAuthMethod'>;

interface ClientRegClaims extends JWTPayload {
  epoch?: unknown;
  ru?: unknown;
  nm?: unknown;
  tam?: unknown;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

function isAuthMethod(value: unknown): value is TokenEndpointAuthMethod {
  return value === 'client_secret_basic' || value === 'client_secret_post' || value === 'none';
}

/**
 * DCR client registration, stateless: the client_id IS the signed JWS, so
 * there is no server-side registry to persist or garbage-collect. No `exp`
 * claim on purpose — a connector that registered a year ago must not
 * silently stop authenticating just because a token would have expired.
 */
export async function encodeClientId(meta: ClientMetadata): Promise<string> {
  return new SignJWT({
    epoch: config.clientEpoch,
    ru: meta.redirectUris,
    nm: meta.clientName,
    tam: meta.tokenEndpointAuthMethod,
  })
    .setProtectedHeader({ alg: 'HS256', typ: 'mcp-cid+jwt' })
    .setIssuer(config.issuer)
    .setIssuedAt()
    .setJti(randomUUID())
    .sign(deriveKey('client-reg'));
}

/** Never throws — any malformed/forged/stale-epoch client_id resolves to null. */
export async function getClient(clientId: string): Promise<RegisteredClient | null> {
  if (clientId === config.clientId) {
    return {
      clientId: config.clientId,
      redirectUris: config.staticRedirectUris,
      tokenEndpointAuthMethod: 'client_secret_basic',
      isStatic: true,
    };
  }

  try {
    const { payload } = await jwtVerify<ClientRegClaims>(clientId, deriveKey('client-reg'), {
      issuer: config.issuer,
      algorithms: ['HS256'],
      requiredClaims: ['iss', 'iat', 'jti', 'epoch', 'ru', 'tam'],
    });

    if (payload.epoch !== config.clientEpoch) return null;
    if (!isStringArray(payload.ru)) return null;
    if (!isAuthMethod(payload.tam)) return null;

    const clientName = typeof payload.nm === 'string' ? payload.nm : undefined;

    return {
      clientId,
      clientName,
      // Re-filter through the current policy so a later tightening of
      // redirectPolicy (or extraRedirectUris) applies retroactively to
      // already-issued client_ids, without needing to re-issue them.
      redirectUris: payload.ru.filter(isPolicyAllowed),
      tokenEndpointAuthMethod: payload.tam,
      isStatic: false,
    };
  } catch {
    return null;
  }
}

export function deriveClientSecret(clientId: string): string {
  return createHmac('sha256', deriveKey('client-secret')).update(clientId).digest('base64url');
}

export function verifyClientSecretFor(client: RegisteredClient, secret: string | undefined): boolean {
  if (client.tokenEndpointAuthMethod === 'none') {
    return secret === undefined;
  }

  if (typeof secret !== 'string') return false;

  if (client.isStatic) {
    return verifyClientSecret(secret);
  }

  const expected = Buffer.from(deriveClientSecret(client.clientId));
  const supplied = Buffer.from(secret);
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}
