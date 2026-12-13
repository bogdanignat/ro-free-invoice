import { randomUUID } from 'node:crypto';
import { SignJWT, jwtVerify, type JWTPayload } from 'jose';

import { config } from './config.js';
import { oauthStore } from './oauthState.js';
import { isSessionFamilyActive } from './refreshTokens.js';

export const OAUTH_SCOPE = 'mcp:tools';

export interface VerifiedAccessToken {
  clientId: string;
  jti: string;
  scope: string;
}

interface AccessTokenClaims extends JWTPayload {
  scope?: unknown;
  gen?: unknown;
  fid?: unknown;
}

/** `gen` ties the token to the current global revocation generation; `fid` to its refresh family (absent for client_credentials). */
export async function issueAccessToken(clientId: string, scope: string = OAUTH_SCOPE, familyId?: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);

  return new SignJWT({ scope, gen: oauthStore.state.generation, ...(familyId && { fid: familyId }) })
    .setProtectedHeader({ alg: 'HS256', typ: 'at+jwt' })
    .setIssuer(config.issuer)
    .setAudience(config.resource)
    .setSubject(clientId)
    .setJti(randomUUID())
    .setIssuedAt(now)
    .setNotBefore(now)
    .setExpirationTime(now + config.tokenTtlSec)
    .sign(config.signingSecret);
}

export async function verifyAccessToken(token: string): Promise<VerifiedAccessToken> {
  const { payload } = await jwtVerify<AccessTokenClaims>(token, config.signingSecret, {
    issuer: config.issuer,
    audience: config.resource,
    algorithms: ['HS256'],
    requiredClaims: ['exp', 'iat', 'iss', 'aud', 'sub', 'jti'],
    clockTolerance: 15,
  });

  if (typeof payload.sub !== 'string' || typeof payload.jti !== 'string' || payload.scope !== OAUTH_SCOPE) {
    throw new Error('invalid_token_claims');
  }

  // Revocation: tokens from before the upgrade (no gen), an old generation, or a dead family are refused.
  if (payload.gen !== oauthStore.state.generation) throw new Error('stale_generation');
  if (payload.fid !== undefined && (typeof payload.fid !== 'string' || !isSessionFamilyActive(payload.fid))) {
    throw new Error('family_revoked');
  }

  return {
    clientId: payload.sub,
    jti: payload.jti,
    scope: payload.scope,
  };
}
