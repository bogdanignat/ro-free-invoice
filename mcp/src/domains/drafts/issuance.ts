import { z } from 'zod';

import { id } from '../../lib/querySchemas.js';
import type { ToolDef } from '../../lib/toolDef.js';
import { resultId, writeTool } from '../../lib/writeTool.js';
import { fiscalWarning, keyRule, nextNumberNote } from '../issuanceText.js';
import { idempotencyKey, text } from './schemas.js';

const draftId = id.describe('Id-ul ciornei.');

export const draftIssuanceTools: ToolDef[] = [
  writeTool({
    name: 'drafts_delete',
    title: 'Șterge ciornă',
    description: 'Șterge definitiv o ciornă (cu liniile ei). Ciorna emisă nu se șterge: aplicația refuză cu 409.',
    method: 'DELETE',
    path: '/api/drafts/{id}',
    schema: z.object({ id: draftId }).strict(),
    annotations: { destructiveHint: true },
    verifyWith: 'drafts_get',
    ids: (input) => ({ draftId: input.id as string }),
  }),
  writeTool({
    name: 'drafts_issue_proforma',
    title: 'Emite proformă din ciornă',
    description: `Emite o proformă din ciornă și o returnează. Proforma emisă ia număr din serie, iar aplicația nu are anulare de proformă. ${nextNumberNote} ${keyRule} Citește întâi ciorna cu \`drafts_get\`.`,
    method: 'POST',
    path: '/api/drafts/{draftId}/proformas',
    schema: z.object({ draftId, idempotencyKey, series: text(1000, 'Seria proformei.') }).strict(),
    annotations: { destructiveHint: false, idempotentHint: true },
    verifyWith: 'proformas_list',
    ids: (input, result) => ({ draftId: input.draftId as string, proformaId: resultId(result) }),
  }),
  writeTool({
    name: 'drafts_issue_invoice',
    title: 'Emite factură din ciornă',
    description: `Emite factura fiscală din ciornă și o returnează. ${fiscalWarning('drafts_get')} ${nextNumberNote} ${keyRule}`,
    method: 'POST',
    path: '/api/drafts/{draftId}/issue',
    schema: z.object({ draftId, idempotencyKey }).strict(),
    annotations: { destructiveHint: true, idempotentHint: true },
    verifyWith: 'invoices_list',
    ids: (input, result) => ({ draftId: input.draftId as string, invoiceId: resultId(result) }),
  }),
];
