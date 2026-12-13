import { z } from 'zod';

import { id } from '../../lib/querySchemas.js';
import type { ToolDef } from '../../lib/toolDef.js';
import { writeTool } from '../../lib/writeTool.js';
import { lineFields, lineSchema } from './schemas.js';

const draftId = id.describe('Id-ul ciornei.');
const lineId = id.describe('Id-ul liniei.');
const refused = 'Documentul emis nu se editează: aplicația refuză cu 409/422 și eroarea ajunge la tine.';

export const draftLineTools: ToolDef[] = [
  writeTool({
    name: 'drafts_line_add',
    title: 'Adaugă linie în ciornă',
    description: `Adaugă o linie într-o ciornă și returnează ciorna. Nu e idempotent și nu se reîncearcă automat: la un rezultat incert verifică întâi cu \`drafts_get\` dacă linia există, apoi repetă. ${refused}`,
    method: 'POST',
    path: '/api/drafts/{draftId}/lines',
    schema: z.object({ draftId, ...lineFields }).strict(),
    annotations: { destructiveHint: false },
    verifyWith: 'drafts_get',
    ids: (input) => ({ draftId: input.draftId as string }),
  }),
  writeTool({
    name: 'drafts_line_update',
    title: 'Modifică linie din ciornă',
    description: `Înlocuiește complet o linie dintr-o ciornă (toate câmpurile obligatorii se trimit din nou) și returnează ciorna. ${refused}`,
    method: 'PUT',
    path: '/api/drafts/{draftId}/lines/{lineId}',
    schema: z.object({ draftId, lineId, ...lineSchema.shape }).strict(),
    annotations: { destructiveHint: true },
    verifyWith: 'drafts_get',
    ids: (input) => ({ draftId: input.draftId as string, lineId: input.lineId as string }),
  }),
  writeTool({
    name: 'drafts_line_delete',
    title: 'Șterge linie din ciornă',
    description: `Șterge o linie dintr-o ciornă. ${refused}`,
    method: 'DELETE',
    path: '/api/drafts/{draftId}/lines/{lineId}',
    schema: z.object({ draftId, lineId }).strict(),
    annotations: { destructiveHint: true },
    verifyWith: 'drafts_get',
    ids: (input) => ({ draftId: input.draftId as string, lineId: input.lineId as string }),
  }),
];
