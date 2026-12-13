import { z } from 'zod';

import { id, paging, source } from '../../lib/querySchemas.js';
import { postReadTool, readTool } from '../../lib/readTool.js';
import type { ToolDef } from '../../lib/toolDef.js';
import { resultId, writeTool } from '../../lib/writeTool.js';
import { keyRule } from '../issuanceText.js';
import { draftIssuanceTools } from './issuance.js';
import { draftLineTools } from './lines.js';
import { draftCreateSchema, draftUpdateSchema, totalsPreviewSchema } from './schemas.js';

export const draftsTools: ToolDef[] = [
  readTool({
    name: 'drafts_list',
    title: 'Lista ciornelor',
    description: 'Returnează ciornele de facturi (neemise), paginat (`items`, `nextCursor`). Filtre: sursa documentului (`sourceApp`, `sourceKind`, `sourceId`). Doar citire.',
    path: '/api/drafts',
    schema: z.object({ ...source, ...paging }).strict(),
  }),
  readTool({
    name: 'drafts_get',
    title: 'Detalii ciornă',
    description: 'Returnează o ciornă de factură după id, cu client și linii. Doar citire.',
    path: '/api/drafts/{id}',
    schema: z.object({ id }).strict(),
  }),
  postReadTool({
    name: 'drafts_totals_preview',
    title: 'Previzualizare totaluri ciornă',
    description: 'Calculează totalurile (fără TVA, TVA, cu TVA) pentru liniile date, fără să salveze nimic. Doar citire.',
    path: '/api/drafts/totals-preview',
    schema: totalsPreviewSchema,
  }),
  writeTool({
    name: 'drafts_create',
    title: 'Creare ciornă',
    description: `Creează o ciornă de factură (neemisă; se emite cu \`drafts_issue_invoice\` sau din aplicație), cu liniile în aceeași cerere (atomic). Exact unul dintre \`customerId\` și \`customer\` (client nou inline). ${keyRule}`,
    method: 'POST',
    path: '/api/drafts',
    schema: draftCreateSchema,
    annotations: { destructiveHint: false, idempotentHint: true },
    verifyWith: 'drafts_list',
    ids: (input, result) => ({ draftId: resultId(result), customerId: input.customerId as string | undefined }),
  }),
  writeTool({
    name: 'drafts_update',
    title: 'Modifică ciornă',
    description: 'PUT pe antetul ciornei (liniile se schimbă cu `drafts_line_*`). Cumpărătorul (exact unul dintre `customerId` și `customer`) și `issueDate` sunt obligatorii. `dueDate` și `supplyDate` omise se golesc, deci trimite-le din nou pe cele pe care vrei să le păstrezi (citește întâi ciorna cu `drafts_get`). `series`, `notes` și `source` omise rămân neschimbate; `notes: null` și `source: null` le golesc. Documentul emis nu se editează: aplicația refuză cu 409/422.',
    method: 'PUT',
    path: '/api/drafts/{id}',
    schema: draftUpdateSchema,
    annotations: { destructiveHint: true },
    verifyWith: 'drafts_get',
    ids: (input) => ({ draftId: input.id as string, customerId: input.customerId as string | undefined }),
  }),
  ...draftLineTools,
  ...draftIssuanceTools,
];
