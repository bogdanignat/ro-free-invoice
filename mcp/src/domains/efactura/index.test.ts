import { FakeAppApi } from '../../test-support/fakeAppApi.js';
import { efacturaTools, withoutPaymentAccounts } from './index.js';

const receivedGet = efacturaTools.find((tool) => tool.name === 'efactura_received_get')!;

const content = { number: 'F1', supplier: { name: 'Furnizor SRL' }, lines: [{ id: '1' }] };
const received = { id: 'r1', listing: { currency: 'RON' }, warnings: [], content };

describe('efactura_received_get', () => {
  it('drops paymentAccounts from content and keeps the rest identical', async () => {
    const api = new FakeAppApi({ '/api/efactura/received/r1': { ...received, content: { ...content, paymentAccounts: ['RO49AAAA1B31007593840000'] } } });
    const result = await receivedGet.call({ id: 'r1' }, api);
    expect(result).toEqual(received);
    expect(JSON.stringify(result)).not.toContain('paymentAccounts');
    expect(JSON.stringify(result)).not.toContain('RO49');
  });

  it('answers the same when content has no paymentAccounts', async () => {
    const api = new FakeAppApi({ '/api/efactura/received/r1': received });
    await expect(receivedGet.call({ id: 'r1' }, api)).resolves.toEqual(received);
  });

  it('masks IBANs and cards in the text of content (nested lines too), the rest identical', async () => {
    const lines = [{ id: '1', sellerItemId: '4111111111111111', description: 'Cont RO49AAAA1B31007593840000.' }];
    const api = new FakeAppApi({ '/api/efactura/received/r1': { ...received, content: { ...content, notes: ['Card 4111 1111 1111 1111'], lines } } });
    await expect(receivedGet.call({ id: 'r1' }, api)).resolves.toEqual({
      ...received,
      content: { ...content, notes: ['Card [card ascuns]'], lines: [{ id: '1', sellerItemId: '4111111111111111', description: 'Cont [IBAN ascuns].' }] },
    });
  });

  it('passes on an answer without content untouched', () => {
    expect(withoutPaymentAccounts({ id: 'r1' })).toEqual({ id: 'r1' });
    expect(withoutPaymentAccounts(undefined)).toBeUndefined();
  });
});
