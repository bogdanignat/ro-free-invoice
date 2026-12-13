import type { ToolDef } from '../../lib/toolDef.js';
import { resultId, writeTool } from '../../lib/writeTool.js';
import { fiscalWarning, keyRule, nextNumberNote } from '../issuanceText.js';
import { proformaDraftInvoiceSchema, proformaInvoiceSchema, proformaIssueSchema } from './schemas.js';

export const proformaIssuanceTools: ToolDef[] = [
  writeTool({
    name: 'proformas_issue',
    title: 'Emite proformă',
    description: `Emite direct o proformă (fără ciornă), cu cumpărătorul (exact unul dintre \`customerId\` și \`customer\`) și liniile în aceeași cerere. Proforma emisă ia număr din serie, iar aplicația nu are anulare de proformă. ${nextNumberNote} ${keyRule}`,
    method: 'POST',
    path: '/api/proformas',
    schema: proformaIssueSchema,
    annotations: { destructiveHint: false, idempotentHint: true },
    verifyWith: 'proformas_list',
    ids: (input, result) => ({ customerId: input.customerId as string | undefined, proformaId: resultId(result) }),
  }),
  writeTool({
    name: 'proformas_create_draft_invoice',
    title: 'Ciornă de factură din proformă',
    description: `Creează o ciornă de factură din proformă și o returnează; nu emite factura. ${keyRule} Citește întâi proforma cu \`proformas_get\`.`,
    method: 'POST',
    path: '/api/proformas/{id}/draft-invoice',
    schema: proformaDraftInvoiceSchema,
    annotations: { destructiveHint: false, idempotentHint: true },
    verifyWith: 'proformas_get',
    ids: (input, result) => ({ proformaId: input.id as string, draftId: resultId(result) }),
  }),
  writeTool({
    name: 'proformas_issue_invoice',
    title: 'Emite factură din proformă',
    description: `Emite factura fiscală din proformă și o returnează. ${fiscalWarning('proformas_get')} ${nextNumberNote} ${keyRule}`,
    method: 'POST',
    path: '/api/proformas/{id}/invoice',
    schema: proformaInvoiceSchema,
    annotations: { destructiveHint: true, idempotentHint: true },
    verifyWith: 'invoices_list',
    ids: (input, result) => ({ proformaId: input.id as string, invoiceId: resultId(result) }),
  }),
];
