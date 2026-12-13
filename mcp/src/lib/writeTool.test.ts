import { AppApiError } from '../app-api/client.js';
import { FakeAppApi } from '../test-support/fakeAppApi.js';
import { buyer, inputs, KEY, line, product, tool } from '../test-support/writeFixtures.js';

vi.spyOn(console, 'log').mockImplementation(() => undefined);

const ROUTES: Record<string, [string, string]> = {
  company_lookup: ['POST', '/api/company-lookup/lookup'],
  company_search: ['POST', '/api/company-lookup/search'],
  drafts_totals_preview: ['POST', '/api/drafts/totals-preview'],
  customers_create: ['POST', '/api/customers'],
  product_presets_create: ['POST', '/api/product-presets'],
  product_presets_update: ['PUT', '/api/product-presets/pp1'],
  drafts_create: ['POST', '/api/drafts'],
  drafts_update: ['PUT', '/api/drafts/d1'],
  drafts_line_add: ['POST', '/api/drafts/d1/lines'],
  drafts_line_update: ['PUT', '/api/drafts/d1/lines/l1'],
  drafts_line_delete: ['DELETE', '/api/drafts/d1/lines/l1'],
  drafts_delete: ['DELETE', '/api/drafts/d1'],
  drafts_issue_proforma: ['POST', '/api/drafts/d1/proformas'],
  drafts_issue_invoice: ['POST', '/api/drafts/d1/issue'],
  proformas_issue: ['POST', '/api/proformas'],
  proformas_create_draft_invoice: ['POST', '/api/proformas/p1/draft-invoice'],
  proformas_issue_invoice: ['POST', '/api/proformas/p1/invoice'],
};
const withoutPath = ({ id, draftId, lineId, idempotencyKey, ...rest }: Record<string, unknown>) => rest;

describe('write and POST-read tools', () => {
  it.each(Object.keys(ROUTES))('%s sends the method, the path and the body', async (name) => {
    const [method, path] = ROUTES[name];
    const api = new FakeAppApi({ [path]: { id: 'x1' } });
    await expect(tool(name).call(inputs[name], api)).resolves.toEqual({ id: 'x1' });
    const expected = method === 'DELETE' ? undefined : withoutPath(inputs[name]);
    const headers = 'idempotencyKey' in inputs[name] ? { headers: { 'Idempotency-Key': KEY } } : {};
    expect(api.calls).toEqual([{ method, path, body: expected, ...headers }]);
  });

  it('sends the same Idempotency-Key on every call of drafts_create and never in the body', async () => {
    const api = new FakeAppApi({ '/api/drafts': { id: 'd9' } });
    await tool('drafts_create').call(inputs.drafts_create, api);
    await tool('drafts_create').call(inputs.drafts_create, api);
    expect(api.calls.map((call) => call.headers)).toEqual([{ 'Idempotency-Key': KEY }, { 'Idempotency-Key': KEY }]);
    expect(JSON.stringify(api.calls.map((call) => call.body))).not.toContain(KEY);
  });

  it.each(Object.keys(ROUTES))('%s refuses an extra field, before any call', async (name) => {
    const api = new FakeAppApi();
    await expect(tool(name).call({ ...inputs[name], extra: 1 }, api)).rejects.toThrow();
    expect(api.calls).toEqual([]);
  });

  it('refuses nested extra fields and bank data', async () => {
    const api = new FakeAppApi();
    const bad = [
      ['customers_create', { ...inputs.customers_create, iban: 'RO49AAAA1B31007593840000' }],
      ['customers_create', { ...inputs.customers_create, address: { ...buyer.address, extra: 1 } }],
      ['drafts_create', { ...inputs.drafts_create, customer: { ...buyer, bankName: 'X' } }],
      ['drafts_create', { ...inputs.drafts_create, lines: [{ ...line, extra: 1 }] }],
      ['drafts_line_add', { draftId: 'd1', ...line, unitOfMeasure: { code: 'H87' } }],
    ] as const;
    for (const [name, args] of bad) await expect(tool(name).call(args, api)).rejects.toThrow();
    expect(api.calls).toEqual([]);
  });

  it('refuses an invalid product input, before any call', async () => {
    const api = new FakeAppApi();
    const { code, ...noCode } = inputs.product_presets_create;
    const { id, ...noId } = inputs.product_presets_update;
    const bad = [
      ['product_presets_create', noCode],
      ['product_presets_create', { ...product, kind: 'other' }],
      ['product_presets_create', { ...product, unitOfMeasure: { code: 'H87' } }],
      ['product_presets_create', { ...product, unitOfMeasure: { ...product.unitOfMeasure, extra: 1 } }],
      ['product_presets_create', { ...product, code: 'x'.repeat(1001) }],
      ['product_presets_update', noId],
      ['product_presets_update', { ...inputs.product_presets_update, id: 'a/b' }],
    ] as const;
    for (const [name, args] of bad) await expect(tool(name).call(args, api)).rejects.toThrow();
    expect(api.calls).toEqual([]);
  });

  it('wants exactly one of customerId and customer, and the required fields', async () => {
    const api = new FakeAppApi();
    const { customer, ...noBuyer } = inputs.drafts_create;
    const { customerId, ...updateNoBuyer } = inputs.drafts_update;
    const { issueDate, ...updateNoDate } = inputs.drafts_update;
    const { idempotencyKey, ...noKey } = inputs.drafts_create;
    const bad = [
      ['drafts_create', { ...inputs.drafts_create, customerId: 'c1' }],
      ['drafts_create', noBuyer],
      ['drafts_create', noKey],
      ['drafts_create', { ...inputs.drafts_create, idempotencyKey: 'short' }],
      ['drafts_create', { ...inputs.drafts_create, idempotencyKey: 'has space in the key!' }],
      ['drafts_update', { ...inputs.drafts_update, customer: buyer }],
      ['drafts_update', updateNoBuyer],
      ['drafts_update', updateNoDate],
    ] as const;
    for (const [name, args] of bad) await expect(tool(name).call(args, api)).rejects.toThrow();
    expect(api.calls).toEqual([]);
  });

  it('cannot leave the route through an id', async () => {
    const api = new FakeAppApi();
    for (const id of ['a/b', '..', 'a..b', 'a\\b', 'a\nb']) {
      await expect(tool('drafts_update').call({ ...inputs.drafts_update, id }, api), id).rejects.toThrow();
      await expect(tool('drafts_line_delete').call({ draftId: id, lineId: 'l1' }, api), id).rejects.toThrow();
      await expect(tool('drafts_line_update').call({ ...inputs.drafts_line_update, lineId: id }, api), id).rejects.toThrow();
    }
    expect(api.calls).toEqual([]);
    await tool('drafts_line_delete').call({ draftId: 'd 1', lineId: 'l#1' }, new FakeAppApi({ '/api/drafts/d%201/lines/l%231': null }));
  });

  it('passes the refusals of the app on as they are', async () => {
    for (const error of [new AppApiError(409, 'document_issued'), new AppApiError(422, 'validation_failed'), new AppApiError(404, 'not_found')]) {
      const api = new FakeAppApi({ '/api/drafts/d1/lines/l1': error, '/api/drafts/d1': error });
      await expect(tool('drafts_line_delete').call(inputs.drafts_line_delete, api)).rejects.toBe(error);
      await expect(tool('drafts_update').call(inputs.drafts_update, api)).rejects.toBe(error);
      expect(api.calls.map((call) => call.method)).toEqual(['DELETE', 'PUT']);
    }
  });

  it('says the operation may be done when the result is uncertain, and does not retry', async () => {
    const uncertain = [new AppApiError(504, 'timeout'), new AppApiError(0, 'request_failed'), new AppApiError(500, 'internal_error'), new AppApiError(503)];
    for (const error of uncertain) {
      for (const name of ['customers_create', 'product_presets_create', 'product_presets_update', 'drafts_line_add', 'drafts_update']) {
        const [, path] = ROUTES[name];
        const api = new FakeAppApi({ [path]: error });
        const failure = await tool(name).call(inputs[name], api).catch((caught: unknown) => caught);
        expect(failure).toBeInstanceOf(AppApiError);
        expect((failure as AppApiError).message).toMatch(/poate fi deja făcută/);
        expect(api.calls).toHaveLength(1);
      }
      const api = new FakeAppApi({ '/api/drafts': error });
      await expect(tool('drafts_create').call(inputs.drafts_create, api)).rejects.toThrow(/aceeași idempotencyKey/);
    }
    await expect(tool('customers_create').call(inputs.customers_create, new FakeAppApi({ '/api/customers': new AppApiError(504, 'timeout') }))).rejects.toThrow(/customers_list/);
    await expect(tool('drafts_line_add').call(inputs.drafts_line_add, new FakeAppApi({ '/api/drafts/d1/lines': new AppApiError(0, 'request_failed') }))).rejects.toThrow(/drafts_get/);
  });

  it('says a 2xx that could not be read is done, points to the check and does not advise a retry', async () => {
    for (const error of [new AppApiError(201, 'invalid_response'), new AppApiError(200, 'response_too_large')]) {
      for (const [name, check] of [['customers_create', 'customers_list'], ['product_presets_create', 'catalog_product_presets'], ['product_presets_update', 'catalog_product_presets'], ['drafts_create', 'drafts_list'], ['drafts_line_add', 'drafts_get']]) {
        const [, path] = ROUTES[name];
        const result = await tool(name).call(inputs[name], new FakeAppApi({ [path]: error })) as { done: boolean; message: string };
        expect(result.done).toBe(true);
        expect(result.message).toMatch(/s-a efectuat/);
        expect(result.message).toContain(check);
        expect(result.message).toContain(error.code);
        expect(result.message).not.toMatch(/repetă|idempotencyKey|poate fi deja/i);
      }
    }
  });

  it('shortens a write result that is too big, as for reads', async () => {
    const big = { id: 'd9', lines: Array.from({ length: 5000 }, (_, i) => ({ description: `linie ${i} `.repeat(10) })) };
    const result = await tool('drafts_line_add').call(inputs.drafts_line_add, new FakeAppApi({ '/api/drafts/d1/lines': big }));
    expect(result).toMatchObject({ id: 'd9', truncated: true });
  });

  it('keeps a plain refusal plain, and tells an off company-lookup plugin', async () => {
    const plain = await tool('customers_create').call(inputs.customers_create, new FakeAppApi({ '/api/customers': new AppApiError(400, 'bad_request') })).catch((e: Error) => e);
    expect((plain as Error).message).toBe('Aplicația a refuzat cererea: 400 bad_request');
    const off = new FakeAppApi({ '/api/company-lookup/lookup': new AppApiError(404, 'not_found') });
    await expect(tool('company_lookup').call(inputs.company_lookup, off)).rejects.toThrow(/Modulul căutare firme \(company-lookup\) nu e activ/);
    const missing = new FakeAppApi({ '/api/drafts/d1': new AppApiError(404, 'not_found') });
    await expect(tool('drafts_update').call(inputs.drafts_update, missing)).rejects.toThrow('Aplicația a refuzat cererea: 404 not_found');
  });
});
