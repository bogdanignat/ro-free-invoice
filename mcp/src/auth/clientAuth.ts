import type { Request } from 'express';

import { config, verifyClientSecret } from './config.js';
import { getClient, verifyClientSecretFor, type RegisteredClient } from './clients.js';

export interface ClientCredentials {
  clientId: string;
  clientSecret: string;
}

type BodyRecord = Record<string, unknown>;

function isBodyRecord(value: unknown): value is BodyRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readStringField(body: unknown, field: string): string | undefined {
  if (!isBodyRecord(body)) return undefined;
  const value = body[field];
  return typeof value === 'string' ? value : undefined;
}

function decodeBasicPart(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' '));
  } catch {
    return value;
  }
}

function parseBasicCredentials(header: string): ClientCredentials | null {
  if (!header.startsWith('Basic ')) return null;

  try {
    const decoded = Buffer.from(header.slice('Basic '.length), 'base64').toString('utf8');
    const separatorIndex = decoded.indexOf(':');
    if (separatorIndex <= 0) return null;

    const clientId = decodeBasicPart(decoded.slice(0, separatorIndex));
    const clientSecret = decodeBasicPart(decoded.slice(separatorIndex + 1));
    if (!clientId || !clientSecret) return null;

    return { clientId, clientSecret };
  } catch {
    return null;
  }
}

function parsePostCredentials(req: Request): ClientCredentials | null {
  const clientId = readStringField(req.body, 'client_id');
  const clientSecret = readStringField(req.body, 'client_secret');

  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

export function parseClientCredentials(req: Request): ClientCredentials | null {
  const authorization = req.headers.authorization;
  if (typeof authorization === 'string' && authorization.startsWith('Basic ')) {
    return parseBasicCredentials(authorization);
  }

  return parsePostCredentials(req);
}

export function readTokenRequestField(req: Request, field: string): string | undefined {
  return readStringField(req.body, field);
}

/** @deprecated kept only for the pre-existing unit test; token route uses authenticateTokenClient. */
export function authenticateClient(creds: ClientCredentials): boolean {
  return creds.clientId === config.clientId && verifyClientSecret(creds.clientSecret);
}

export type TokenClientAuthResult = { client: RegisteredClient } | { error: 'invalid_client' | 'invalid_request' };

/** client_id (+ optional client_secret) from either Basic auth or the POST body — unlike parseClientCredentials, a missing secret is not itself invalid (needed for tokenEndpointAuthMethod 'none'). */
function extractIdentifiedCredentials(req: Request): { clientId: string; clientSecret: string | undefined } | null {
  const authorization = req.headers.authorization;
  if (typeof authorization === 'string' && authorization.startsWith('Basic ')) {
    return parseBasicCredentials(authorization);
  }

  const clientId = readStringField(req.body, 'client_id');
  if (!clientId) return null;

  return { clientId, clientSecret: readStringField(req.body, 'client_secret') };
}

/**
 * Authenticates a /token request against the registered client's declared
 * tokenEndpointAuthMethod (client_secret_basic, client_secret_post, or none
 * for public PKCE clients). Distinguishes invalid_request (credentials sent
 * via both Basic and POST body) from invalid_client (unknown client, wrong
 * secret, or a secret supplied by a client that must not send one).
 */
export async function authenticateTokenClient(req: Request): Promise<TokenClientAuthResult> {
  const hasBasicAuth = typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Basic ');
  const hasPostClientAuth = Boolean(readTokenRequestField(req, 'client_id') || readTokenRequestField(req, 'client_secret'));
  if (hasBasicAuth && hasPostClientAuth) {
    return { error: 'invalid_request' };
  }

  const parsed = extractIdentifiedCredentials(req);
  if (!parsed) {
    return { error: 'invalid_client' };
  }

  const client = await getClient(parsed.clientId);
  if (!client) {
    return { error: 'invalid_client' };
  }

  if (!verifyClientSecretFor(client, parsed.clientSecret)) {
    return { error: 'invalid_client' };
  }

  return { client };
}
