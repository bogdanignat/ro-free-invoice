import type { z } from 'zod';

import { AppApiError } from '../app-api/client.js';
import { pathSegment, type QueryValue } from '../app-api/path.js';
import { limitResult } from './limitResult.js';
import { requireCompleteSource } from './querySchemas.js';
import type { PluginName, ToolDef } from './toolDef.js';

const PLUGIN_LABELS: Record<PluginName, string> = {
  payments: 'plăți (payments)',
  efactura: 'e-Factura (efactura)',
  'company-lookup': 'căutare firme (company-lookup)',
};

/** Shown to the client as is: `mcpServer` passes on the message of every AppApiError. */
export class PluginDisabledError extends AppApiError {
  constructor(plugin: PluginName) {
    super(404, 'plugin_disabled');
    this.message = `Modulul ${PLUGIN_LABELS[plugin]} nu e activ în aplicație; ruta există, dar pluginul e oprit.`;
  }
}

// A route of an off plugin is not mounted: the app answers 404 `not_found`. A missing
// resource answers `ResourceNotFound`/`DocumentNotFound`, so the two never look alike.
function disabledOrSame(error: unknown, plugin?: PluginName): unknown {
  const off = error instanceof AppApiError && error.status === 404 && error.code === 'not_found';
  return off && plugin !== undefined ? new PluginDisabledError(plugin) : error;
}

export interface ReadToolSpec {
  name: string;
  title: string;
  description: string;
  /** OpenAPI path, e.g. `/api/customers/{id}`; every `{name}` is a key of `schema`. */
  path: string;
  plugin?: PluginName;
  /** Strict object: path parameters and query parameters under their snapshot names. */
  schema: z.ZodObject<z.ZodRawShape, z.core.$strict>;
}

/** A GET tool: validates first (a source filter whole or absent), builds the path with `pathSegment`, shortens a big answer. */
export function readTool(spec: ReadToolSpec): ToolDef {
  const pathKeys = [...spec.path.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
  return {
    name: spec.name,
    title: spec.title,
    description: spec.description,
    schema: spec.schema,
    annotations: { readOnlyHint: true },
    route: { method: 'GET', path: spec.path, plugin: spec.plugin },
    call: async (args, api) => {
      const input = spec.schema.parse(args) as Record<string, QueryValue | undefined>;
      requireCompleteSource(input);
      const path = spec.path.replace(/\{(\w+)\}/g, (_, key: string) => pathSegment(input[key]));
      const query = Object.fromEntries(Object.entries(input).filter(([key]) => !pathKeys.includes(key)));
      try {
        return limitResult(await api.get(path, Object.keys(query).length > 0 ? query : undefined));
      } catch (error) {
        throw disabledOrSame(error, spec.plugin);
      }
    },
  };
}

/** A read done with POST (the query is a body): read-only, no audit, no path parameters. */
export function postReadTool(spec: ReadToolSpec): ToolDef {
  return {
    name: spec.name,
    title: spec.title,
    description: spec.description,
    schema: spec.schema,
    annotations: { readOnlyHint: true },
    route: { method: 'POST', path: spec.path, plugin: spec.plugin },
    call: async (args, api) => {
      const input = spec.schema.parse(args);
      try {
        return limitResult(await api.post(spec.path, input));
      } catch (error) {
        throw disabledOrSame(error, spec.plugin);
      }
    },
  };
}
