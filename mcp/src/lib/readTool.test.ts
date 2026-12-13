import { AppApiError } from '../app-api/client.js';
import { FakeAppApi } from '../test-support/fakeAppApi.js';
import { allTools } from '../tools.js';
import { MAX_RESULT_CHARS, limitResult } from './limitResult.js';
import { requireCompleteSource } from './querySchemas.js';

const tool = (name: string) => {
  const found = allTools.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`no tool ${name}`);
  return found;
};

describe('readTool', () => {
  it('builds the path from the path parameter, encoded', async () => {
    const api = new FakeAppApi({ '/api/customers/c%201': { id: 'c 1' } });
    await expect(tool('customers_get').call({ id: 'c 1' }, api)).resolves.toEqual({ id: 'c 1' });
    expect(api.calls).toEqual([{ method: 'GET', path: '/api/customers/c%201', body: undefined }]);
  });

  it('sends query parameters apart from the path', async () => {
    const api = new FakeAppApi({ '/api/invoices/i1/corrections': [] });
    const source = { sourceApp: 'crm', sourceKind: 'order', sourceId: 'o1' };
    await tool('invoices_corrections').call({ invoiceId: 'i1', ...source }, api);
    expect(api.calls[0]).toMatchObject({ path: '/api/invoices/i1/corrections', query: source });
    const list = new FakeAppApi({ '/api/customers': { items: [] } });
    await tool('customers_list').call({ limit: 50, q: 'acme' }, list);
    expect(list.calls[0]).toMatchObject({ path: '/api/customers', query: { limit: 50, q: 'acme' } });
  });

  it('refuses invalid parameters before any call', async () => {
    const api = new FakeAppApi();
    const bad: Array<[string, unknown]> = [
      ['customers_get', {}],
      ['customers_get', { id: '../x' }],
      ['customers_get', { id: 'a/b' }],
      ['customers_get', { id: 'a', extra: 1 }],
      ['customers_list', { limit: 0 }],
      ['customers_list', { limit: 201 }],
      ['customers_list', { q: 'x'.repeat(101) }],
      ['invoices_register', { kind: 'other' }],
      ['invoices_register', { from: '2026-1-1' }],
      ['reports_revenue', { from: '2026-01-01' }],
      ['reports_collections', { from: '2026-01-01', to: '2026-02-01', status: 'x' }],
      ['efactura_candidates', { id: 'a', page: 0 }],
      ['invoices_corrections', { invoiceId: 'i1', sourceApp: 'crm' }],
      ['invoices_list', { sourceApp: 'crm', sourceKind: 'order' }],
      ['drafts_list', { sourceId: 'o1' }],
      ['proformas_list', { sourceKind: 'order', sourceId: 'o1' }],
      ['invoices_register', { sourceApp: 'crm', sourceId: 'o1' }],
    ];
    for (const [name, args] of bad) await expect(tool(name).call(args, api)).rejects.toThrow();
    expect(api.calls).toEqual([]);
  });

  it('says the module is off when a plugin route answers 404 not_found', async () => {
    const api = new FakeAppApi({ '/api/efactura/connection': new AppApiError(404, 'not_found') });
    await expect(tool('efactura_connection').call({}, api)).rejects.toThrow(/Modulul e-Factura \(efactura\) nu e activ în aplicație/);
    await expect(tool('efactura_connection').call({}, api)).rejects.toBeInstanceOf(AppApiError);
  });

  it('keeps a missing resource and other failures as the app answered', async () => {
    const api = new FakeAppApi({
      '/api/efactura/received/x': new AppApiError(404, 'ResourceNotFound'),
      '/api/customers/x': new AppApiError(404, 'not_found'),
    });
    await expect(tool('efactura_received_get').call({ id: 'x' }, api)).rejects.toThrow('404 ResourceNotFound');
    await expect(tool('customers_get').call({ id: 'x' }, api)).rejects.toThrow('404 not_found');
  });

  it('shortens a big list into valid JSON that says so', async () => {
    const items = Array.from({ length: 5000 }, (_, index) => ({ id: `c${index}`, name: 'x'.repeat(100) }));
    const api = new FakeAppApi({ '/api/customers': { items, nextCursor: 'next' } });
    const result = await tool('customers_list').call({}, api) as Record<string, unknown>;
    const text = JSON.stringify(result, null, 2);
    expect(text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    expect(JSON.parse(text)).toEqual(result);
    expect(result).toMatchObject({ truncated: true, received: 5000 });
    expect(result.hint).toMatch(new RegExp(`limit <= ${result.returned as number}`));
    expect(result.returned).toBe((result.items as unknown[]).length);
    expect(result.returned).toBeGreaterThan(0);
    expect(result).not.toHaveProperty('nextCursor');
    expect(typeof result.hint).toBe('string');
  });
});

describe('limitResult', () => {
  it('returns a small result untouched', () => {
    const data = { items: [1, 2], nextCursor: 'n' };
    expect(limitResult(data)).toBe(data);
  });

  it('wraps a big root array and refuses to cut what has no list', () => {
    const list = limitResult(Array.from({ length: 100 }, () => 'x'.repeat(100)), 2000) as { items: unknown[]; truncated: boolean };
    expect(list.truncated).toBe(true);
    expect(JSON.stringify(list, null, 2).length).toBeLessThanOrEqual(2000);
    const blob = limitResult({ content: 'x'.repeat(5000) }, 2000);
    expect(blob).toMatchObject({ truncated: true, returned: 0 });
    expect(limitResult('x'.repeat(5000), 2000)).toMatchObject({ truncated: true });
  });

  it('passes an empty answer (204) through', () => {
    expect(limitResult(undefined)).toBeUndefined();
  });
});

describe('requireCompleteSource', () => {
  it('names the missing source fields', () => {
    expect(() => requireCompleteSource({ sourceApp: 'crm' })).toThrow(/sourceKind[\s\S]*sourceId/);
    expect(() => requireCompleteSource({})).not.toThrow();
    expect(() => requireCompleteSource({ sourceApp: 'a', sourceKind: 'b', sourceId: 'c' })).not.toThrow();
  });
});
