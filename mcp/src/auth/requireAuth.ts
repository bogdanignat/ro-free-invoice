import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { config } from './config.js';
import { verifyAccessToken } from './tokens.js';

export interface AuthedRequest extends Request {
  clientId?: string;
  jti?: string;
  scope?: string;
}

const RESOURCE_METADATA_URL = new URL('/.well-known/oauth-protected-resource/mcp', config.issuer).toString();

function setBearerChallenge(res: Response): void {
  res.setHeader(
    'WWW-Authenticate',
    `Bearer realm="mcp", error="invalid_token", resource_metadata="${RESOURCE_METADATA_URL}"`,
  );
}

export const requireAuth: RequestHandler = async (req: Request, res: Response, next: NextFunction) => {
  const auth = req.headers.authorization;

  if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) {
    setBearerChallenge(res);
    res.status(401).json({ error: 'invalid_token', error_description: 'Missing Bearer access token' });
    return;
  }

  const token = auth.slice('Bearer '.length).trim();
  if (!token) {
    setBearerChallenge(res);
    res.status(401).json({ error: 'invalid_token', error_description: 'Empty Bearer access token' });
    return;
  }

  try {
    const verified = await verifyAccessToken(token);
    const authedReq = req as AuthedRequest;
    authedReq.clientId = verified.clientId;
    authedReq.jti = verified.jti;
    authedReq.scope = verified.scope;
    next();
  } catch {
    setBearerChallenge(res);
    res.status(401).json({ error: 'invalid_token', error_description: 'Invalid or expired Bearer access token' });
  }
};

export function addBearerChallenge(res: Response): void {
  setBearerChallenge(res);
}
