import { AppApiError } from '../../app-api/client.js';
import { FakeAppApi } from '../../test-support/fakeAppApi.js';
import { inputs, KEY, tool } from '../../test-support/writeFixtures.js';

const lines: string[] = [];
beforeEach(() => {
  lines.length = 0;
  vi.spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
});
afterEach(() => vi.restoreAllMocks());
const audit = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>).filter((entry) => entry.event === 'audit');

// name, path, id of the answer, ids expected in the audit (input first, then the answer)
const CASES: Array<[string, string, Record<string, string>]> = [
  ['drafts_delete', '/api/drafts/d1', { draftId: 'd1' }],
  ['drafts_issue_proforma', '/api/drafts/d1/proformas', { draftId: 'd1', proformaId: 'r9' }],
  ['drafts_issue_invoice', '/api/drafts/d1/issue', { draftId: 'd1', invoiceId: 'r9' }],
  ['proformas_issue', '/api/proformas', { customerId: 'c1', proformaId: 'r9' }],
  ['proformas_create_draft_invoice', '/api/proformas/p1/draft-invoice', { proformaId: 'p1', draftId: 'r9' }],
  ['proformas_issue_invoice', '/api/proformas/p1/invoice', { proformaId: 'p1', invoiceId: 'r9' }],
];

describe('issuance and delete tools', () => {
  it.each(CASES)('%s audits attempt and success with the ids, and no body or key', async (name, path, ids) => {
    const api = new FakeAppApi({ [path]: { id: 'r9', customer: { name: 'FIRMA SECRETA SRL' } } });
    await tool(name).call(inputs[name], api, { clientId: 'client-1' });
    const [attempt, success] = audit();
    expect(attempt).toMatchObject({ tool: name, outcome: 'attempt' });
    expect(success).toMatchObject({ tool: name, outcome: 'success', ...ids });
    expect(audit()).toHaveLength(2);
    const logged = JSON.stringify(audit());
    for (const secret of [KEY, 'FIRMA SECRETA', 'Servicii']) expect(logged).not.toContain(secret);
  });

  it.each(CASES.filter(([name]) => name !== 'drafts_delete'))('%s refuses a missing or invalid idempotencyKey, before any call', async (name) => {
    const api = new FakeAppApi();
    const { idempotencyKey, ...noKey } = inputs[name];
    for (const args of [noKey, { ...noKey, idempotencyKey: 'short' }, { ...noKey, idempotencyKey: 'has space in the key!' }]) {
      await expect(tool(name).call(args, api)).rejects.toThrow();
    }
    expect(api.calls).toEqual([]);
  });

  it('refuses an id that leaves the route', async () => {
    const api = new FakeAppApi();
    for (const id of ['a/b', '..', 'a..b']) {
      await expect(tool('drafts_delete').call({ id }, api)).rejects.toThrow();
      await expect(tool('drafts_issue_proforma').call({ ...inputs.drafts_issue_proforma, draftId: id }, api)).rejects.toThrow();
      await expect(tool('drafts_issue_invoice').call({ ...inputs.drafts_issue_invoice, draftId: id }, api)).rejects.toThrow();
      await expect(tool('proformas_create_draft_invoice').call({ ...inputs.proformas_create_draft_invoice, id }, api)).rejects.toThrow();
      await expect(tool('proformas_issue_invoice').call({ ...inputs.proformas_issue_invoice, id }, api)).rejects.toThrow();
    }
    expect(api.calls).toEqual([]);
  });

  it('proformas_issue wants exactly one buyer, RON, lines and the series', async () => {
    const api = new FakeAppApi();
    const { lines: _lines, ...noLines } = inputs.proformas_issue;
    const { currency: _currency, ...noCurrency } = inputs.proformas_issue;
    const { proformaSeries: _series, ...noSeries } = inputs.proformas_issue;
    const { customerId: _customerId, ...noBuyer } = inputs.proformas_issue;
    for (const args of [noLines, noCurrency, noSeries, noBuyer, { ...inputs.proformas_issue, currency: 'EUR' }, { ...inputs.proformas_issue, series: 'FCT' }, { ...inputs.proformas_issue, supplyDate: '2026-11-01' }]) {
      await expect(tool('proformas_issue').call(args, api)).rejects.toThrow();
    }
    expect(api.calls).toEqual([]);
  });

  it.each([['drafts_issue_invoice', 'drafts_get'], ['proformas_issue_invoice', 'proformas_get']])('%s tells the fiscal warning and asks for confirmation', (name, readTool) => {
    const { description } = tool(name);
    for (const part of ['document fiscal definitiv', 'storno', '`not_sent`', `\`${readTool}\``, 'cere confirmarea explicită a utilizatorului']) expect(description).toContain(part);
  });

  it('audits an uncertain issue as uncertain and tells to repeat with the same key', async () => {
    const api = new FakeAppApi({ '/api/drafts/d1/issue': new AppApiError(504, 'timeout') });
    await expect(tool('drafts_issue_invoice').call(inputs.drafts_issue_invoice, api)).rejects.toThrow(/aceeași idempotencyKey/);
    expect(audit()[1]).toMatchObject({ outcome: 'uncertain', draftId: 'd1', status: 504 });
  });
});
