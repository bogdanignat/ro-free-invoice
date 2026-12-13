import { readFileSync } from 'node:fs';
import type { ZodType } from 'zod';
import { z } from 'zod';

import { allTools } from './tools.js';
import { EXCLUDED_GETS } from './test-support/openapiExclusions.js';

interface Parameter { in: string; name: string; required?: boolean; schema: { enum?: string[]; pattern?: string } }
interface Operation {
  parameters?: Parameter[];
  requestBody?: { content: { 'application/json': { schema: JsonNode } } };
}
interface JsonNode {
  type?: string; enum?: string[]; properties?: Record<string, JsonNode>; required?: string[]; items?: JsonNode; anyOf?: JsonNode[];
}

const snapshot = JSON.parse(readFileSync(new URL('../openapi/rfi-openapi.json', import.meta.url), 'utf8')) as {
  paths: Record<string, Record<string, Operation>>;
};

const snapshotKind = ({ schema }: Parameter): string => {
  if (schema.enum) return `enum(${schema.enum.join('|')})`;
  return schema.pattern?.startsWith('^\\d') || schema.pattern?.startsWith('^[1-9]') ? 'integer' : 'string';
};

const toolKind = (field: ZodType): string => {
  const inner = field instanceof z.ZodOptional ? (field.unwrap() as ZodType) : field;
  if (inner instanceof z.ZodEnum) return `enum(${(inner.options as string[]).join('|')})`;
  return inner instanceof z.ZodNumber ? 'integer' : 'string';
};

/** One line per parameter: `path|query name type required`, sorted, under `METHOD path`. */
function describeSnapshot(): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const [path, item] of Object.entries(snapshot.paths)) {
    if (!item.get || EXCLUDED_GETS[`GET ${path}`]) continue;
    found.set(`GET ${path}`, (item.get.parameters ?? [])
      .map((parameter) => `${parameter.in} ${parameter.name} ${snapshotKind(parameter)} ${parameter.required ? 'required' : 'optional'}`).sort());
  }
  return found;
}

function describeTools(): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const tool of allTools.filter((candidate) => candidate.route.method === 'GET')) {
    const pathKeys = [...tool.route.path.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
    const shape = (tool.schema as z.ZodObject<Record<string, z.ZodType>>).shape;
    found.set(`${tool.route.method} ${tool.route.path}`, Object.entries(shape)
      .map(([name, field]) => `${pathKeys.includes(name) ? 'path' : 'query'} ${name} ${toolKind(field)} ${field.isOptional() ? 'optional' : 'required'}`).sort());
  }
  return found;
}

describe('tool catalog against the OpenAPI snapshot', () => {
  it('has a tool for every eligible GET and nothing else, with the same parameters', () => {
    const expected = describeSnapshot();
    const actual = describeTools();
    const missing = [...expected.keys()].filter((route) => !actual.has(route));
    const unknown = [...actual.keys()].filter((route) => !expected.has(route));
    expect({ missing_tool_or_exclusion: missing, tool_without_snapshot_route: unknown }).toEqual({ missing_tool_or_exclusion: [], tool_without_snapshot_route: [] });
    for (const [route, parameters] of expected) expect({ route, parameters: actual.get(route) }).toEqual({ route, parameters });
  });

  it('has one tool per route and unique valid names', () => {
    const routes = allTools.map((tool) => `${tool.route.method} ${tool.route.path}`);
    expect(new Set(routes).size).toBe(routes.length);
    expect(new Set(allTools.map((tool) => tool.name)).size).toBe(allTools.length);
    for (const tool of allTools) {
      expect(tool.name).toMatch(/^[a-z][a-z0-9]*(_[a-z0-9]+)+$/);
      expect(tool.name.length).toBeLessThanOrEqual(64);
    }
  });

  it('is read-only exactly for GET and the three POST reads', () => {
    const postReads = ['POST /api/company-lookup/lookup', 'POST /api/company-lookup/search', 'POST /api/drafts/totals-preview'];
    for (const tool of allTools) {
      const route = `${tool.route.method} ${tool.route.path}`;
      expect({ route, readOnly: tool.annotations.readOnlyHint }).toEqual({ route, readOnly: tool.route.method === 'GET' || postReads.includes(route) });
    }
  });

  it('lists only excluded routes that exist in the snapshot', () => {
    const stale = Object.keys(EXCLUDED_GETS).filter((key) => !snapshot.paths[key.slice(4)]?.get);
    expect(stale).toEqual([]);
  });

  it('assigns the plugin to exactly the routes the snapshot gets from a plugin', () => {
    const plugins = Object.fromEntries(allTools.filter((tool) => tool.route.plugin).map((tool) => [tool.name, tool.route.plugin]));
    expect(plugins).toEqual({
      invoices_payments: 'payments',
      reports_collections: 'payments',
      lookup_availability: 'company-lookup',
      company_lookup: 'company-lookup',
      company_search: 'company-lookup',
      efactura_connection: 'efactura',
      efactura_invoice_submissions: 'efactura',
      efactura_correction_submissions: 'efactura',
      efactura_candidates: 'efactura',
      efactura_received_list: 'efactura',
      efactura_received_status: 'efactura',
      efactura_received_get: 'efactura',
    });
  });
});

/** Names, required and enums of a JSON Schema, with `null` alternatives and `$ref` leaves flattened, so zod and the snapshot compare. */
function shapeOf(node: JsonNode): unknown {
  const inner = node.anyOf?.find((alternative) => alternative.type !== 'null') ?? node;
  if (inner.properties) {
    return { required: [...(inner.required ?? [])].sort(), properties: Object.fromEntries(Object.entries(inner.properties).map(([name, child]) => [name, shapeOf(child)]).sort()) };
  }
  if (inner.items) return { items: shapeOf(inner.items) };
  return inner.enum ?? 'leaf';
}

const WRITES = [
  'POST /api/customers', 'POST /api/product-presets', 'PUT /api/product-presets/{id}', 'POST /api/drafts', 'PUT /api/drafts/{id}', 'POST /api/drafts/{draftId}/lines',
  'PUT /api/drafts/{draftId}/lines/{lineId}', 'DELETE /api/drafts/{draftId}/lines/{lineId}',
  'DELETE /api/drafts/{id}', 'POST /api/drafts/{draftId}/proformas', 'POST /api/drafts/{draftId}/issue', 'POST /api/proformas',
  'POST /api/proformas/{id}/draft-invoice', 'POST /api/proformas/{id}/invoice',
];
const POST_READS = ['POST /api/company-lookup/lookup', 'POST /api/company-lookup/search', 'POST /api/drafts/totals-preview'];
const ALLOWED = [...WRITES, ...POST_READS];
const routeOf = (tool: { route: { method: string; path: string } }) => `${tool.route.method} ${tool.route.path}`;

describe('write tools against the OpenAPI snapshot', () => {
  const nonGet = allTools.filter((tool) => tool.route.method !== 'GET');

  it('has exactly the allowed non-GET tools', () => {
    expect(nonGet.map(routeOf).sort()).toEqual([...ALLOWED].sort());
  });

  it('has the snapshot route, path parameters, body fields and required of every non-GET tool', () => {
    for (const tool of nonGet) {
      const operation = snapshot.paths[tool.route.path]?.[tool.route.method.toLowerCase()];
      expect(operation, routeOf(tool)).toBeDefined();
      const json = z.toJSONSchema(tool.schema, { io: 'input' }) as JsonNode;
      const pathKeys = [...tool.route.path.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
      const snapshotPath = (operation.parameters ?? []).filter((parameter) => parameter.in === 'path').map((parameter) => parameter.name);
      expect(pathKeys.sort(), routeOf(tool)).toEqual(snapshotPath.sort());
      // The Idempotency-Key header is an input of the tool, outside the body.
      const needsKey = (operation.parameters ?? []).some((parameter) => parameter.in === 'header' && parameter.name === 'idempotency-key' && parameter.required);
      expect(Object.keys(json.properties ?? {}).includes('idempotencyKey'), routeOf(tool)).toBe(needsKey);
      const body = operation.requestBody?.content['application/json'].schema ?? { type: 'object', properties: {}, required: [] };
      const own = { ...json, properties: Object.fromEntries(Object.entries(json.properties ?? {}).filter(([name]) => !pathKeys.includes(name) && name !== 'idempotencyKey')) };
      own.required = (json.required ?? []).filter((name) => !pathKeys.includes(name) && name !== 'idempotencyKey');
      expect(shapeOf(own), routeOf(tool)).toEqual(shapeOf(body));
    }
  });

  it('has no tool for any other write route', () => {
    const others = Object.entries(snapshot.paths).flatMap(([path, item]) => Object.keys(item)
      .filter((method) => method !== 'get' && method !== 'parameters').map((method) => `${method.toUpperCase()} ${path}`))
      .filter((route) => !ALLOWED.includes(route));
    // The refused routes exist in the snapshot, so this test is not vacuous.
    const refused = ['POST /api/invoices', 'PUT /api/customers/{id}',
      'DELETE /api/customers/{id}', 'PUT /api/settings/company-lookup', 'POST /api/invoices/{invoiceId}/payments', 'POST /api/invoices/{id}/efactura/submission',
      'POST /api/invoices/{invoiceId}/corrections', 'POST /api/corrections/{id}/efactura/submission'];
    for (const route of refused) expect(others, route).toContain(route);
    const tools = new Set(nonGet.map(routeOf));
    expect(others.filter((route) => tools.has(route))).toEqual([]);
    expect(nonGet.filter((tool) => /payment|efactura|setting|correction|storno|series/i.test(tool.route.path))).toEqual([]);
    expect(allTools.filter((tool) => /^(invoices_issue|customers_(update|delete))/.test(tool.name))).toEqual([]);
  });

  it('marks the write tools: not read-only, destructive for the overwriting and issuing ones, idempotent for the keyed ones', () => {
    const hints = Object.fromEntries(allTools.filter((tool) => !tool.annotations.readOnlyHint).map((tool) => [tool.name, tool.annotations]));
    expect(hints).toEqual({
      customers_create: { readOnlyHint: false, destructiveHint: false },
      product_presets_create: { readOnlyHint: false, destructiveHint: false },
      product_presets_update: { readOnlyHint: false, destructiveHint: true },
      drafts_create: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      drafts_update: { readOnlyHint: false, destructiveHint: true },
      drafts_line_add: { readOnlyHint: false, destructiveHint: false },
      drafts_line_update: { readOnlyHint: false, destructiveHint: true },
      drafts_line_delete: { readOnlyHint: false, destructiveHint: true },
      drafts_delete: { readOnlyHint: false, destructiveHint: true },
      drafts_issue_proforma: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      drafts_issue_invoice: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
      proformas_issue: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      proformas_create_draft_invoice: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      proformas_issue_invoice: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    });
  });
});
