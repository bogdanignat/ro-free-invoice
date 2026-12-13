import { readFileSync } from 'node:fs';
import { z } from 'zod';

import { allTools } from './tools.js';

type Json = Record<string, unknown>;
type Snapshot = { paths: Json; components?: unknown };

// IBAN, SWIFT, PayeeFinancialAccount anywhere; bank/account/card as prefix or suffix (also plural).
const BANKISH = /iban|swift|financialaccount|^(bank|account|card)|(bank|account|card)s?$/i;
// The same terms as a whole word inside camelCase or snake_case (customerBankName, supplierBic, BICCode), so public or basic stay out.
const BANK_WORDS = new Set(['bank', 'banks', 'account', 'accounts', 'card', 'cards', 'bic']);

// Own company data printed on the invoice: allowed to carry iban/bankName.
const ISSUER_PROPERTY = 'issuer';
// The issuer settings route itself (GET/PUT), same data as above.
const ISSUER_ROUTES = ['/api/issuer'];

// Opaque objects allowed through, each with the reason.
const OPAQUE_ALLOWED = [
  { route: '/api/efactura/received/{id}', property: 'content', reason: 'filtrat si mascat (IBAN, card) de withoutPaymentAccounts in domains/efactura' },
];

// Keys whose value is a schema, and keys whose value maps names to schemas.
const SCHEMA_KEYS = new Set(['schema', 'items', 'additionalProperties', 'allOf', 'anyOf', 'oneOf', 'not']);
const NAMED_SCHEMAS = new Set(['properties', 'schemas']);
// Keywords that give a schema a shape the name check can see.
const SHAPED = ['type', '$ref', 'properties', 'additionalProperties', 'items', 'allOf', 'anyOf', 'oneOf', 'not', 'enum', 'const'];

const isJson = (value: unknown): value is Json => typeof value === 'object' && value !== null;

const words = (name: string): string[] =>
  name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/);

const isBankish = (name: string): boolean => BANKISH.test(name) || words(name).some((word) => BANK_WORDS.has(word));

const isFree = (schema: unknown): boolean => schema === true || (isJson(schema) && !SHAPED.some((key) => key in schema));

/** An object whose property names the check cannot see: no `properties`, free `additionalProperties`, or an empty schema. */
// A schema-valued `additionalProperties` is walked as a schema itself, so only `true` is caught here.
const isOpaque = (schema: Json): boolean =>
  ([schema.type].flat().includes('object') && !('properties' in schema)) || schema.additionalProperties === true || isFree(schema);

/** Bank-like property or parameter names and opaque objects, outside the issuer and the allowed opaque objects. */
export function bankDataRisks(snapshot: Snapshot): string[] {
  const found: string[] = [];
  let route = '';
  const isAllowedOpaque = (at: string) => OPAQUE_ALLOWED.some((allowed) => allowed.route === route && at.endsWith(`/properties/${allowed.property}`));
  const walk = (node: unknown, at: string, isSchema = false): void => {
    if (!isJson(node)) return;
    if (Array.isArray(node)) return node.forEach((item, index) => walk(item, `${at}/${index}`, isSchema));
    if (isSchema && isOpaque(node) && !isAllowedOpaque(at)) found.push(`${at} opaque object`);
    if (typeof node.name === 'string' && typeof node.in === 'string' && isBankish(node.name)) found.push(`${at} parameter ${node.name}`);
    for (const [key, value] of Object.entries(node)) {
      if (NAMED_SCHEMAS.has(key) && isJson(value)) {
        for (const name of Object.keys(value)) {
          if (name === ISSUER_PROPERTY) continue;
          if (isBankish(name)) found.push(`${at}/${key}/${name}`);
          walk(value[name], `${at}/${key}/${name}`, true);
        }
      } else walk(value, `${at}/${key}`, SCHEMA_KEYS.has(key));
    }
  };
  for (const [path, item] of Object.entries(snapshot.paths)) {
    route = path;
    if (!ISSUER_ROUTES.includes(path)) walk(item, path);
  }
  route = '';
  walk(snapshot.components, 'components');
  return found;
}

const snapshot = JSON.parse(readFileSync(new URL('../openapi/rfi-openapi.json', import.meta.url), 'utf8')) as Snapshot;

const withProperty = (name: string, schema: unknown = { type: 'string' }, route = '/api/x'): Snapshot => ({
  paths: { [route]: { get: { schema: { type: 'object', properties: { [name]: schema } } } } },
});

describe('OpenAPI snapshot carries no bank or card data outside the issuer', () => {
  it('has no bank-like name and no opaque object, except the listed ones', () => {
    expect(bankDataRisks(snapshot)).toEqual([]);
  });

  it('skips the issuer property and the issuer route, nothing else', () => {
    const issuer = { properties: { iban: {}, bankName: {} } };
    expect(bankDataRisks({ paths: { '/api/issuer': { get: issuer }, '/api/x': { get: { properties: { issuer } } } } })).toEqual([]);
  });

  it('fails on a bank or card-like name in another schema', () => {
    const names = ['iban', 'supplierIBAN', 'bankName', 'paymentAccounts', 'cardNumber', 'swift', 'BIC', 'PayeeFinancialAccount',
      'customerBankName', 'payeeAccountNumber', 'creditCardNumber', 'supplierBic', 'bicCode', 'BICCode', 'supplier_bank_name'];
    for (const name of names) expect(bankDataRisks(withProperty(name)), name).toHaveLength(1);
    expect(bankDataRisks({ paths: {}, components: { schemas: { A: { properties: { iban: { type: 'string' } } } } } })).toHaveLength(1);
    expect(bankDataRisks({ paths: { '/api/x': { get: { parameters: [{ in: 'query', name: 'iban' }] } } } })).toHaveLength(1);
  });

  it('lets ordinary names through', () => {
    for (const name of ['public', 'basic', 'topic', 'name', 'cubicMeters']) expect(bankDataRisks(withProperty(name)), name).toEqual([]);
  });

  it('fails on an opaque object anywhere a schema stands', () => {
    const opaque = [{ type: 'object' }, { type: ['object', 'null'] }, { type: 'object', properties: {}, additionalProperties: true },
      { additionalProperties: {} }, {}, { $id: '/schemas/unknown', title: 'unknown' }];
    for (const schema of opaque) expect(bankDataRisks(withProperty('data', schema)), JSON.stringify(schema)).toHaveLength(1);
    expect(bankDataRisks({ paths: {}, components: { schemas: { A: { type: 'object' } } } })).toHaveLength(1);
    expect(bankDataRisks({ paths: { '/api/x': { get: { schema: { anyOf: [{ type: 'object' }, { type: 'null' }] } } } } })).toHaveLength(1);
  });

  it('lets shaped objects through', () => {
    const shaped = [{ type: 'object', properties: { a: { type: 'string' } }, additionalProperties: false },
      { type: 'object', properties: {}, additionalProperties: { anyOf: [{ type: 'string' }, { type: 'number' }] } }, { $ref: '#/components/schemas/A' }];
    for (const schema of shaped) expect(bankDataRisks(withProperty('data', schema)), JSON.stringify(schema)).toEqual([]);
  });

  it('allows only the listed opaque object, on its own route', () => {
    expect(bankDataRisks(withProperty('content', { type: 'object' }, '/api/efactura/received/{id}'))).toEqual([]);
    expect(bankDataRisks(withProperty('content', { type: 'object' }, '/api/efactura/received'))).toHaveLength(1);
    expect(bankDataRisks(withProperty('raw', { type: 'object' }, '/api/efactura/received/{id}'))).toHaveLength(1);
  });

  it('walks the request bodies and the answers of the write routes of the catalog', () => {
    const writes = allTools.filter((tool) => tool.route.method !== 'GET');
    expect(writes.length).toBeGreaterThan(0);
    for (const { route } of writes) {
      const operation = (snapshot.paths as Record<string, Record<string, Json>>)[route.path][route.method.toLowerCase()];
      expect(JSON.stringify(operation)).toMatch(/responses/);
      const only: Snapshot = { paths: { [route.path]: { [route.method.toLowerCase()]: operation } }, components: snapshot.components };
      expect(bankDataRisks(only), `${route.method} ${route.path}`).toEqual([]);
      // A bank-like name in the body or in the answer of the same route is caught.
      const body = { requestBody: { schema: { type: 'object', properties: { iban: { type: 'string' } } } } };
      expect(bankDataRisks({ paths: { [route.path]: { [route.method.toLowerCase()]: body } } })).toHaveLength(1);
      const answer = { responses: { 200: { content: { 'application/json': { schema: { type: 'object', properties: { customerBankName: { type: 'string' } } } } } } } };
      expect(bankDataRisks({ paths: { [route.path]: { [route.method.toLowerCase()]: answer } } })).toHaveLength(1);
    }
  });

  it('has no bank-like field in the input schema of any tool', () => {
    for (const tool of allTools) {
      const schema = z.toJSONSchema(tool.schema, { io: 'input' });
      expect(bankDataRisks({ paths: { [`/${tool.name}`]: { post: { schema } } } }), tool.name).toEqual([]);
    }
  });
});
