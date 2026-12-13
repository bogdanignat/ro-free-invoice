import { createHash } from 'node:crypto';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';

import { AppApiError } from '../app-api/client.js';
import { createMcpServer } from '../mcpServer.js';
import { FakeAppApi } from '../test-support/fakeAppApi.js';
import { inputs, KEY, tool } from '../test-support/writeFixtures.js';
import { allTools } from '../tools.js';

const lines: string[] = [];
beforeEach(() => {
  lines.length = 0;
  vi.spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
});
afterEach(() => vi.restoreAllMocks());

const audit = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>).filter((entry) => entry.event === 'audit');
const refOf = (clientId: string) => createHash('sha256').update(clientId).digest('hex').slice(0, 16);
const SECRETS = ['FIRMA SECRETA', 'RO12345678', 'Strada Secreta', 'Cluj-Napoca', KEY, 'Servicii', 'Bearer'];

describe('audit of the write tools', () => {
  it('logs attempt, then success, tied by one correlation id, with ids from input and answer', async () => {
    const api = new FakeAppApi({ '/api/drafts': { id: 'd9', customerId: 'c7', notes: 'FIRMA SECRETA' } });
    await tool('drafts_create').call({ ...inputs.drafts_create, customer: undefined, customerId: 'c7' }, api, { clientId: 'client-1' });
    const [attempt, success] = audit();
    expect(attempt).toMatchObject({ event: 'audit', tool: 'drafts_create', outcome: 'attempt', customerId: 'c7', clientRef: refOf('client-1') });
    expect(JSON.stringify(audit())).not.toContain('client-1');
    expect(success).toMatchObject({ outcome: 'success', draftId: 'd9', customerId: 'c7' });
    expect(attempt.correlationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(success.correlationId).toBe(attempt.correlationId);
    expect(new Date(String(success.at)).toISOString()).toBe(success.at);
    expect(audit()).toHaveLength(2);
  });

  it('logs the product preset id: from the answer on create, from the input on update', async () => {
    const api = new FakeAppApi({ '/api/product-presets': { id: 'pp9' }, '/api/product-presets/pp1': { id: 'pp1' } });
    await tool('product_presets_create').call(inputs.product_presets_create, api);
    await tool('product_presets_update').call(inputs.product_presets_update, api);
    const [createAttempt, createSuccess, updateAttempt, updateSuccess] = audit();
    expect(createAttempt).not.toHaveProperty('productPresetId');
    expect(createSuccess).toMatchObject({ tool: 'product_presets_create', outcome: 'success', productPresetId: 'pp9' });
    expect(updateAttempt).toMatchObject({ tool: 'product_presets_update', outcome: 'attempt', productPresetId: 'pp1' });
    expect(updateSuccess).toMatchObject({ tool: 'product_presets_update', outcome: 'success', productPresetId: 'pp1' });
  });

  it('logs failure with the status and short code, and uncertain for a lost answer', async () => {
    const refused = new FakeAppApi({ '/api/drafts/d1/lines/l1': new AppApiError(409, 'document_issued') });
    await tool('drafts_line_delete').call(inputs.drafts_line_delete, refused).catch(() => undefined);
    const lost = new FakeAppApi({ '/api/customers': new AppApiError(504, 'timeout') });
    await tool('customers_create').call(inputs.customers_create, lost).catch(() => undefined);
    const [a1, failure, a2, uncertain] = audit();
    expect(failure).toMatchObject({ tool: 'drafts_line_delete', outcome: 'failure', status: 409, code: 'document_issued', draftId: 'd1', lineId: 'l1' });
    expect(uncertain).toMatchObject({ tool: 'customers_create', outcome: 'uncertain', status: 504, code: 'timeout' });
    expect(failure.correlationId).toBe(a1.correlationId);
    expect(uncertain.correlationId).toBe(a2.correlationId);
    expect(a1.correlationId).not.toBe(a2.correlationId);
  });

  it('writes no body, name, fiscal id, address, key or token, and drops an id that is not one', async () => {
    const api = new FakeAppApi({ '/api/customers': { id: 'Nume Client Secret', name: 'FIRMA SECRETA SRL' }, '/api/drafts': new AppApiError(504, 'timeout') });
    await tool('customers_create').call(inputs.customers_create, api);
    await tool('drafts_create').call(inputs.drafts_create, api).catch(() => undefined);
    expect(audit()).toHaveLength(4);
    for (const secret of SECRETS) expect(lines.join('\n'), secret).not.toContain(secret);
    expect(audit()[1]).not.toHaveProperty('customerId');
  });

  it('logs a short stable fingerprint of a long DCR client id, never the id or its parts', async () => {
    const payload = Buffer.from(JSON.stringify({ nm: 'Client Ales De Tert', ru: ['https://evil.example/cb'] })).toString('base64url');
    const clientId = `eyJhbGciOiJIUzI1NiJ9.${payload}.${'s'.repeat(43)}`;
    const api = new FakeAppApi({ '/api/customers': { id: 'c1' } });
    await tool('customers_create').call(inputs.customers_create, api, { clientId });
    await tool('customers_create').call(inputs.customers_create, api, { clientId });
    const refs = audit().map((entry) => entry.clientRef);
    expect(refs).toEqual(Array(4).fill(refOf(clientId)));
    expect(refs[0]).toMatch(/^[0-9a-f]{16}$/);
    for (const part of [...clientId.split('.'), 'evil.example', 'Client Ales']) expect(lines.join('\n')).not.toContain(part);
    expect(audit()[0]).not.toHaveProperty('clientId');
  });

  it('logs failure for a 4xx, uncertain for any 5xx, and success with status and code for an unreadable 2xx', async () => {
    const outcomes: Array<[AppApiError, string]> = [[new AppApiError(422, 'validation_failed'), 'failure'], [new AppApiError(500, 'internal_error'), 'uncertain'],
      [new AppApiError(503), 'uncertain'], [new AppApiError(201, 'response_too_large'), 'success']];
    for (const [error] of outcomes) await tool('drafts_line_add').call(inputs.drafts_line_add, new FakeAppApi({ '/api/drafts/d1/lines': error })).catch(() => undefined);
    const ends = audit().filter((entry) => entry.outcome !== 'attempt');
    expect(ends.map((entry) => [entry.outcome, entry.status, entry.code])).toEqual(outcomes.map(([error, outcome]) => [outcome, error.status, error.code]));
  });

  it('logs nothing for reads and for input refused before any call', async () => {
    const api = new FakeAppApi({ '/api/company-lookup/lookup': {}, '/api/drafts/totals-preview': {} });
    await tool('company_lookup').call(inputs.company_lookup, api);
    await tool('drafts_totals_preview').call(inputs.drafts_totals_preview, api);
    await tool('customers_create').call({ ...inputs.customers_create, extra: 1 }, api).catch(() => undefined);
    expect(audit()).toEqual([]);
  });

  it('puts the OAuth client of the request in the audit through the MCP server', async () => {
    const api = new FakeAppApi({ '/api/drafts': new AppApiError(504, 'timeout') });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await createMcpServer(api, allTools, { clientId: 'client-9' }).connect(serverTransport);
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(clientTransport);
    const result = await client.callTool({ name: 'drafts_create', arguments: inputs.drafts_create });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain('aceeași idempotencyKey');
    expect(audit().map((entry) => [entry.outcome, entry.clientRef])).toEqual([['attempt', refOf('client-9')], ['uncertain', refOf('client-9')]]);
    await client.close();
  });
});
