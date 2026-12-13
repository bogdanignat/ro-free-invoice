import express, { type Request, type Response } from 'express';

import { authorizationServerMetadata, mcpResourceMetadata, protectedResourceMetadata } from '../metadata.js';

export const discoveryRouter = express.Router();

function sendAuthorizationServerMetadata(_req: Request, res: Response): void {
  res.status(200).json(authorizationServerMetadata);
}

discoveryRouter.get('/.well-known/oauth-authorization-server', sendAuthorizationServerMetadata);

// RFC 8414 path-suffixed variant: some clients (e.g. Claude) probe this
// first when the resource URL has a path component, before falling back to
// the bare /.well-known/oauth-authorization-server.
discoveryRouter.get('/.well-known/oauth-authorization-server/mcp', sendAuthorizationServerMetadata);

// OIDC discovery alias, deliberate: ChatGPT probes this as a fallback and
// reportedly skips the RFC 9728 protected-resource hop entirely. Serving the
// identical OAuth authorization-server document here is harmless because we
// advertise no OIDC capability in it — no `id_token` in
// response_types_supported, and no `jwks_uri` since tokens are HS256
// symmetric and opaque to clients.
discoveryRouter.get('/.well-known/openid-configuration', sendAuthorizationServerMetadata);

discoveryRouter.get('/.well-known/oauth-protected-resource', (_req: Request, res: Response) => {
  res.status(200).json(protectedResourceMetadata);
});

discoveryRouter.get('/.well-known/oauth-protected-resource/mcp', (_req: Request, res: Response) => {
  res.status(200).json(mcpResourceMetadata);
});
