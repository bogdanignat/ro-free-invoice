import { z } from 'zod';

import { day, id, paging, search, source } from '../../lib/querySchemas.js';
import { readTool } from '../../lib/readTool.js';
import type { ToolDef } from '../../lib/toolDef.js';

export const invoicesTools: ToolDef[] = [
  readTool({
    name: 'invoices_list',
    title: 'Lista facturilor emise',
    description: 'Returnează facturile emise, paginat (`items`, `nextCursor`). Filtre: sursa documentului (`sourceApp`, `sourceKind`, `sourceId`). Pentru filtre pe dată, tip sau text folosește `invoices_register`. Doar citire.',
    path: '/api/invoices',
    schema: z.object({ ...source, ...paging }).strict(),
  }),
  readTool({
    name: 'invoices_get',
    title: 'Detalii factură',
    description: 'Returnează o factură emisă după id: emitent, client, linii, totaluri, stare e-Factura. Doar citire.',
    path: '/api/invoices/{id}',
    schema: z.object({ id }).strict(),
  }),
  readTool({
    name: 'invoices_register',
    title: 'Registrul de facturi',
    description: 'Registrul facturilor și al corecțiilor (storno), paginat (`items`, `nextCursor`). Filtre: perioadă (from, to, YYYY-MM-DD), `kind` (invoice sau correction), `spv=unresolved` (doar cele nerezolvate în SPV), `q` (serie și număr sau numele clientului), sursa documentului. Doar citire.',
    path: '/api/invoice-register',
    schema: z.object({
      ...source,
      ...paging,
      from: day.optional().describe('Prima zi a perioadei, inclusiv (YYYY-MM-DD).'),
      to: day.optional().describe('Ultima zi a perioadei, inclusiv (YYYY-MM-DD).'),
      kind: z.enum(['invoice', 'correction']).optional().describe('Doar facturi sau doar corecții; fără valoare: ambele.'),
      spv: z.enum(['unresolved']).optional().describe('`unresolved`: doar documentele încă de rezolvat în SPV.'),
      ...search,
    }).strict(),
  }),
  readTool({
    name: 'invoices_corrections',
    title: 'Corecțiile unei facturi',
    description: 'Returnează corecțiile (storno) ale unei facturi, după id-ul facturii. Filtre: sursa documentului. Doar citire.',
    path: '/api/invoices/{invoiceId}/corrections',
    schema: z.object({ invoiceId: id, ...source }).strict(),
  }),
  readTool({
    name: 'invoices_payments',
    title: 'Plățile unei facturi',
    description: 'Returnează plățile înregistrate pentru o factură, cu sumele plătite și creditate. Necesită modulul de plăți. Doar citire.',
    path: '/api/invoices/{invoiceId}/payments',
    plugin: 'payments',
    schema: z.object({ invoiceId: id }).strict(),
  }),
  readTool({
    name: 'corrections_get',
    title: 'Detalii corecție',
    description: 'Returnează o corecție (factură storno) după id: client, linii, totaluri. Doar citire.',
    path: '/api/corrections/{id}',
    schema: z.object({ id }).strict(),
  }),
];
