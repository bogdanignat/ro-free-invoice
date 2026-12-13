/**
 * RFC 7591 Dynamic Client Registration. Deliberately open — no password, no
 * initial access token. Claude, ChatGPT and Gemini all perform DCR *before*
 * any user interaction, so gating it would kill zero-touch onboarding.
 *
 * This is safe only because a registered client is worthless on its own: it
 * can obtain a token solely by passing the /authorize consent password, and
 * a non-static client is already refused client_credentials (see
 * token.ts handleClientCredentials: `if (!client.isStatic) ... unauthorized_client`).
 * Do NOT "helpfully" allow DCR clients to use client_credentials later — that
 * would turn /register into an unauthenticated token vending machine.
 */
import express, { type Request, type Response } from 'express';
import { z } from 'zod';

import { clientRefOf } from '../../lib/clientRef.js';
import { config } from '../config.js';
import { deriveClientSecret, encodeClientId, type TokenEndpointAuthMethod } from '../clients.js';
import { logger, safeOrigin } from '../logger.js';
import { isPolicyAllowed } from '../redirectPolicy.js';

export const registerRouter = express.Router();

const MAX_REDIRECT_URIS = 5;

const registrationRequestSchema = z
  .object({
    redirect_uris: z.array(z.string()).min(1),
    client_name: z.string().optional(),
    grant_types: z.array(z.string()).optional(),
    response_types: z.array(z.string()).optional(),
    token_endpoint_auth_method: z.enum(['client_secret_basic', 'client_secret_post', 'none']).optional(),
    scope: z.string().optional(),
  })
  .passthrough();

registerRouter.post('/register', express.json({ limit: '16kb' }), async (req: Request, res: Response) => {
  if (!config.allowDcr) {
    res.status(403).json({ error: 'access_denied' });
    return;
  }

  const parsed = registrationRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_client_metadata', error_description: 'Invalid registration request body' });
    return;
  }

  const { redirect_uris: redirectUris } = parsed.data;

  if (redirectUris.length > MAX_REDIRECT_URIS) {
    res.status(400).json({ error: 'invalid_client_metadata', error_description: `redirect_uris must not exceed ${MAX_REDIRECT_URIS} entries` });
    return;
  }

  if (!redirectUris.every(isPolicyAllowed)) {
    res.status(400).json({ error: 'invalid_redirect_uri', error_description: 'redirect_uri not permitted by server policy' });
    return;
  }

  const tokenEndpointAuthMethod: TokenEndpointAuthMethod = parsed.data.token_endpoint_auth_method ?? 'client_secret_basic';

  const clientId = await encodeClientId({
    clientName: parsed.data.client_name,
    redirectUris,
    tokenEndpointAuthMethod,
  });

  logger.info('client_registered', {
    clientRef: clientRefOf(clientId),
    redirectUriCount: redirectUris.length,
    redirectOrigins: redirectUris.map(safeOrigin),
  });

  const body: Record<string, unknown> = {
    client_id: clientId,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_secret_expires_at: 0,
    redirect_uris: redirectUris,
    token_endpoint_auth_method: tokenEndpointAuthMethod,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
  };

  if (tokenEndpointAuthMethod !== 'none') {
    body.client_secret = deriveClientSecret(clientId);
  }

  if (parsed.data.client_name !== undefined) {
    body.client_name = parsed.data.client_name;
  }

  res.setHeader('Cache-Control', 'no-store');
  res.status(201).json(body);
});
