import { allTools } from '../tools.js';

export const KEY = 'a1b2c3d4-e5f6-4789-8abc-0123456789ab';
export const address = { countryCode: 'RO', city: 'Cluj-Napoca', street: 'Strada Secreta 7', county: 'Cluj' };
export const buyer = { partyType: 'company', vatRegistered: true, name: 'FIRMA SECRETA SRL', fiscalIdentifier: 'RO12345678', address };
export const product = { code: 'ART-1', kind: 'service', description: 'Consultanță', unitPrice: '100.00', unitOfMeasure: { code: 'H87', name: 'buc' }, preferredVatRateCode: 'S' };
export const line = { description: 'Servicii', quantity: '1', unitPrice: '100.00', unitOfMeasure: { code: 'H87', name: 'buc' }, vatRateCode: 'S' };

export const tool = (name: string) => {
  const found = allTools.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`no tool ${name}`);
  return found;
};

/** A valid input for every tool that writes or posts, by name. */
export const inputs: Record<string, Record<string, unknown>> = {
  company_lookup: { cui: 'RO12345678' },
  company_search: { q: 'secreta' },
  drafts_totals_preview: { issueDate: '2026-11-01', lines: [{ quantity: '1', unitPrice: '10', vatRateCode: 'S' }] },
  customers_create: { ...buyer, defaultPaymentTermDays: 30 },
  product_presets_create: product,
  product_presets_update: { id: 'pp1', ...product },
  drafts_create: { idempotencyKey: KEY, series: 'FCT', issueDate: '2026-11-01', customer: buyer, lines: [line] },
  drafts_update: { id: 'd1', issueDate: '2026-11-01', customerId: 'c1', dueDate: '2026-12-01' },
  drafts_line_add: { draftId: 'd1', ...line },
  drafts_line_update: { draftId: 'd1', lineId: 'l1', ...line },
  drafts_line_delete: { draftId: 'd1', lineId: 'l1' },
  drafts_delete: { id: 'd1' },
  drafts_issue_proforma: { draftId: 'd1', idempotencyKey: KEY, series: 'PRF' },
  drafts_issue_invoice: { draftId: 'd1', idempotencyKey: KEY },
  proformas_issue: { idempotencyKey: KEY, proformaSeries: 'PRF', issueDate: '2026-11-01', currency: 'RON', customerId: 'c1', lines: [line] },
  proformas_create_draft_invoice: { id: 'p1', idempotencyKey: KEY, invoiceSeries: 'FCT', supplyDate: '2026-11-01' },
  proformas_issue_invoice: { id: 'p1', idempotencyKey: KEY, invoiceSeries: 'FCT' },
};
