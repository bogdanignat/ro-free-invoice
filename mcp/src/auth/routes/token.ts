import express, { type Request, type RequestHandler, type Response } from 'express';

import { authenticateTokenClient, readTokenRequestField } from '../clientAuth.js';
import { type RegisteredClient } from '../clients.js';
import { consumeCode } from '../codeStore.js';
import { config } from '../config.js';
import { clientRefOf } from '../../lib/clientRef.js';
import { clip, logger } from '../logger.js';
import { isValidVerifier, verifyS256 } from '../pkce.js';
import { createFamily, rotateRefreshToken } from '../refreshTokens.js';
import { issueAccessToken, OAUTH_SCOPE } from '../tokens.js';

export const tokenRouter = express.Router();

const parseTokenBody: RequestHandler[] = [
  express.urlencoded({ extended: false, limit: '10kb', type: 'application/x-www-form-urlencoded' }),
  express.json({ limit: '10kb', type: 'application/json' }),
];

function setNoStore(res: Response): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
}

function sendInvalidClient(res: Response): void {
  res.setHeader('WWW-Authenticate', 'Basic realm="mcp"');
  res.status(401).json({ error: 'invalid_client' });
}

/** Authenticates the requesting client, writing the error response itself on failure. Returns null when it already responded. */
async function authenticateOrRespond(req: Request, res: Response): Promise<RegisteredClient | null> {
  const auth = await authenticateTokenClient(req);
  if ('error' in auth) {
    logger.warn('token_request_auth_failed', { error: auth.error });
    if (auth.error === 'invalid_request') {
      res.status(400).json({ error: 'invalid_request' });
    } else {
      sendInvalidClient(res);
    }
    return null;
  }
  return auth.client;
}

async function handleClientCredentials(req: Request, res: Response): Promise<void> {
  const requestedResource = readTokenRequestField(req, 'resource');
  if (requestedResource && requestedResource !== config.resource) {
    logger.warn('token_request_invalid_target', { requestedResource: clip(requestedResource), expected: config.resource });
    res.status(400).json({ error: 'invalid_target' });
    return;
  }

  const requestedScope = readTokenRequestField(req, 'scope');
  if (requestedScope && requestedScope !== OAUTH_SCOPE) {
    logger.warn('token_request_invalid_scope', { requestedScope: clip(requestedScope), expected: OAUTH_SCOPE });
    res.status(400).json({ error: 'invalid_scope' });
    return;
  }

  const client = await authenticateOrRespond(req, res);
  if (!client) return;

  // Anyone can self-register a client via DCR; only the static, pre-shared
  // client may mint tokens directly with no user in the loop. Without this,
  // /register would be a token vending machine that bypasses consent.
  if (!client.isStatic) {
    logger.warn('token_request_unauthorized_client', { clientRef: clientRefOf(client.clientId), grantType: 'client_credentials' });
    res.status(400).json({ error: 'unauthorized_client' });
    return;
  }

  try {
    const accessToken = await issueAccessToken(client.clientId, OAUTH_SCOPE);

    setNoStore(res);
    res.status(200).json({
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: config.tokenTtlSec,
      scope: OAUTH_SCOPE,
    });
    logger.info('token_issued', { clientRef: clientRefOf(client.clientId), grantType: 'client_credentials' });
  } catch (err) {
    logger.error('token_issue_failed', { grantType: 'client_credentials', error: clip(String(err)) });
    res.status(500).json({ error: 'server_error' });
  }
}

async function sendTokens(
  res: Response,
  clientId: string,
  scope: string,
  familyId: string,
  refreshToken: string,
  grantType: string,
): Promise<void> {
  const accessToken = await issueAccessToken(clientId, scope, familyId);
  setNoStore(res);
  res.status(200).json({
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: config.tokenTtlSec,
    scope,
    refresh_token: refreshToken,
  });
  logger.info('token_issued', { clientRef: clientRefOf(clientId), grantType });
}

async function handleAuthorizationCode(req: Request, res: Response): Promise<void> {
  const client = await authenticateOrRespond(req, res);
  if (!client) return;

  const code = readTokenRequestField(req, 'code');
  const codeVerifier = readTokenRequestField(req, 'code_verifier');
  const redirectUri = readTokenRequestField(req, 'redirect_uri');
  if (!code || !codeVerifier || !redirectUri) {
    logger.warn('token_request_invalid_request', { grantType: 'authorization_code', reason: 'missing_params' });
    res.status(400).json({ error: 'invalid_request' });
    return;
  }

  const payload = consumeCode(code);
  if (!payload) {
    logger.warn('token_request_invalid_grant', { clientRef: clientRefOf(client.clientId), grantType: 'authorization_code', reason: 'code' });
    res.status(400).json({ error: 'invalid_grant' });
    return;
  }

  if (payload.clientId !== client.clientId) {
    logger.warn('token_request_invalid_grant', { clientRef: clientRefOf(client.clientId), grantType: 'authorization_code', reason: 'client_mismatch' });
    res.status(400).json({ error: 'invalid_grant' });
    return;
  }

  // RFC 6749 §4.1.3: redirect_uri here must be byte-identical to the one
  // used at /authorize, not just policy-equivalent.
  if (payload.redirectUri !== redirectUri) {
    logger.warn('token_request_invalid_grant', { clientRef: clientRefOf(client.clientId), grantType: 'authorization_code', reason: 'redirect_uri_mismatch' });
    res.status(400).json({ error: 'invalid_grant' });
    return;
  }

  if (!isValidVerifier(codeVerifier) || !verifyS256(codeVerifier, payload.codeChallenge)) {
    logger.warn('token_request_invalid_grant', { clientRef: clientRefOf(client.clientId), grantType: 'authorization_code', reason: 'pkce' });
    res.status(400).json({ error: 'invalid_grant' });
    return;
  }

  try {
    const family = await createFamily(client.clientId, payload.scope, payload.resource ?? config.resource);
    if (!family) {
      res.status(503).json({ error: 'temporarily_unavailable' });
      return;
    }
    await sendTokens(res, client.clientId, payload.scope, family.familyId, family.token, 'authorization_code');
  } catch (err) {
    logger.error('token_issue_failed', { grantType: 'authorization_code', error: clip(String(err)) });
    res.status(500).json({ error: 'server_error' });
  }
}

async function handleRefreshTokenGrant(req: Request, res: Response): Promise<void> {
  const client = await authenticateOrRespond(req, res);
  if (!client) return;

  const refreshToken = readTokenRequestField(req, 'refresh_token');
  if (!refreshToken) {
    logger.warn('token_request_invalid_request', { grantType: 'refresh_token', reason: 'missing_refresh_token' });
    res.status(400).json({ error: 'invalid_request' });
    return;
  }

  try {
    const rotated = await rotateRefreshToken(refreshToken, client.clientId);
    if (rotated.kind !== 'rotated') {
      logger.warn('token_request_invalid_grant', { clientRef: clientRefOf(client.clientId), grantType: 'refresh_token', reason: rotated.kind });
      res.status(400).json({ error: 'invalid_grant' });
      return;
    }
    await sendTokens(res, client.clientId, rotated.scope, rotated.familyId, rotated.token, 'refresh_token');
  } catch (err) {
    logger.error('token_issue_failed', { grantType: 'refresh_token', error: clip(String(err)) });
    res.status(500).json({ error: 'server_error' });
  }
}

tokenRouter.post('/token', parseTokenBody, async (req: Request, res: Response) => {
  const grantType = readTokenRequestField(req, 'grant_type');

  switch (grantType) {
    case 'client_credentials':
      await handleClientCredentials(req, res);
      return;
    case 'authorization_code':
      await handleAuthorizationCode(req, res);
      return;
    case 'refresh_token':
      await handleRefreshTokenGrant(req, res);
      return;
    default:
      logger.warn('token_request_unsupported_grant', { grantType: grantType && clip(grantType) });
      res.status(400).json({ error: 'unsupported_grant_type' });
  }
});
