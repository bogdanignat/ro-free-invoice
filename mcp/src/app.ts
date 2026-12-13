import { createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import express, { type RequestHandler } from 'express';

import { config as authConfig } from './auth/config.js';
import { requireAuth as requireOAuth, type AuthedRequest } from './auth/requireAuth.js';
import { allTools } from './tools.js';
import { authRouter } from './auth/router.js';
import { AppApiClient, type AppApi } from './app-api/client.js';
import { createMcpServer } from './mcpServer.js';

export interface AppDependencies {
  requireAuth?: RequestHandler;
  createClient?: () => AppApi;
  allowedOrigins?: readonly string[];
}

export function createApp(deps: AppDependencies = {}): express.Application {
  const app = express();
  const auth = deps.requireAuth ?? requireOAuth;
  const allowedOrigins = new Set(deps.allowedOrigins ?? authConfig.allowedOrigins);
  const createClient = deps.createClient ?? (() => new AppApiClient({
    baseUrl: authConfig.appApiUrl,
    publicOrigin: authConfig.appPublicOrigin,
    token: authConfig.appApiToken,
  }));

  app.set('trust proxy', 1);

  // Streamable HTTP requires Origin validation when the header is present.
  // Preflight must run before Bearer auth because browsers omit credentials on OPTIONS.
  app.use('/mcp', (req, res, next) => {
    const origin = req.headers.origin;
    if (typeof origin === 'string') {
      if (!allowedOrigins.has(origin)) {
        res.status(403).send('Forbidden Origin');
        return;
      }
      res.vary('Origin');
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Expose-Headers', 'MCP-Protocol-Version');
    }
    next();
  });
  app.options('/mcp', (_req, res) => {
    res.setHeader('Access-Control-Allow-Methods', 'POST, GET, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Authorization, Content-Type, MCP-Protocol-Version, Mcp-Method, Mcp-Name, MCP-Session-Id, Last-Event-ID',
    );
    res.setHeader('Access-Control-Max-Age', '86400');
    res.status(204).end();
  });

  app.use(express.json({ limit: '1mb' }));
  app.get('/health', (_req, res) => res.status(200).json({ ok: true }));

  // Protect every actual MCP request before the OAuth router can match it.
  app.use('/mcp', auth);
  app.use(authRouter);

  // Dual-stack MCP handler (SDK v2): serves the modern 2026-07-28 protocol
  // and answers 2025-era clients through the stateless legacy fallback.
  // The factory runs once per request, so every exchange gets a fresh
  // McpServer + AppApiClient (stateless, no sessions) — same isolation the
  // old per-request v1 transport provided.
  const reportMcpError = (error: Error): void => {
    console.error(`[mcp handler] request failure (${error.name})`);
  };
  const mcpHandler = createMcpHandler(
    ({ authInfo }) => createMcpServer(createClient(), allTools, { clientId: authInfo?.clientId }),
    { legacy: 'stateless', onerror: reportMcpError },
  );
  const handleMcpRequest = toNodeHandler(mcpHandler, { onerror: reportMcpError });

  app.post('/mcp', async (req, res) => {
    // Only the client id reaches the audit; the token itself is not passed on.
    const { clientId } = req as AuthedRequest;
    if (clientId !== undefined) Object.assign(req, { auth: { token: '', clientId, scopes: [] } });
    try {
      await handleMcpRequest(req, res, req.body);
    } catch (error) {
      console.error('[mcp http] internal transport failure');
      if (!res.headersSent) {
        const id = typeof req.body?.id === 'string' || typeof req.body?.id === 'number'
          ? req.body.id
          : null;
        res.status(500).json({
          jsonrpc: '2.0',
          id,
          error: { code: -32603, message: 'Internal MCP transport error' },
        });
      }
    }
  });

  const methodNotAllowed: RequestHandler = (_req, res) => {
    res.setHeader('Allow', 'POST');
    res.status(405).send('Method Not Allowed');
  };
  app.get('/mcp', methodNotAllowed);
  app.delete('/mcp', methodNotAllowed);

  return app;
}
