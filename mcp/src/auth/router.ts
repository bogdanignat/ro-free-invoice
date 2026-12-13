import express, { type NextFunction, type Request, type Response } from 'express';

import { authorizeRouter } from './routes/authorize.js';
import { discoveryRouter } from './routes/discovery.js';
import { registerRouter } from './routes/register.js';
import { tokenRouter } from './routes/token.js';

export const authRouter = express.Router();

function addDiscoveryCors(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Max-Age', '86400');
  next();
}

authRouter.use(addDiscoveryCors);

authRouter.options('*', (_req, res) => {
  res.status(204).end();
});

// Do NOT replace this with the SDK's mcpAuthRouter. The SDK nests express@5
// (path-to-regexp v8) while this app is express@4, and the SDK token handler
// hard-refuses grant_type=client_credentials, which Pi and the model APIs use.
authRouter.use(discoveryRouter);
authRouter.use(tokenRouter);
authRouter.use(authorizeRouter);
authRouter.use(registerRouter);
