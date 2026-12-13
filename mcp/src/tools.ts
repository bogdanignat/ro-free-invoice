/**
 * MCP tools aggregator.
 *
 * Each domain under `src/domains/<name>/` exports an array of ToolDef objects
 * (see `ToolDef` in `./lib/toolDef.ts`). Adding a domain: create
 * `src/domains/<name>/index.ts`, import it here and spread it into `allTools`.
 */

import type { ToolDef } from './lib/toolDef.js';
import { catalogTools } from './domains/catalog/index.js';
import { customersTools } from './domains/customers/index.js';
import { draftsTools } from './domains/drafts/index.js';
import { efacturaTools } from './domains/efactura/index.js';
import { invoicesTools } from './domains/invoices/index.js';
import { issuerTools } from './domains/issuer/index.js';
import { lookupTools } from './domains/lookup/index.js';
import { proformasTools } from './domains/proformas/index.js';
import { reportsTools } from './domains/reports/index.js';

export type { ToolDef } from './lib/toolDef.js';

export const allTools: ToolDef[] = [
  ...issuerTools,
  ...customersTools,
  ...draftsTools,
  ...invoicesTools,
  ...proformasTools,
  ...reportsTools,
  ...catalogTools,
  ...efacturaTools,
  ...lookupTools,
];
