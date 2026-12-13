import { z } from 'zod';

import { id, paging, search } from '../../lib/querySchemas.js';
import { readTool } from '../../lib/readTool.js';
import type { ToolDef } from '../../lib/toolDef.js';
import { writeTool } from '../../lib/writeTool.js';
import { customerCreateSchema } from './schemas.js';

export const customersTools: ToolDef[] = [
  readTool({
    name: 'customers_list',
    title: 'Lista clienților',
    description: 'Returnează clienții din aplicație, paginat (`items`, `nextCursor`). Filtru `q`: căutare în nume. Doar citire.',
    path: '/api/customers',
    schema: z.object({ ...paging, ...search }).strict(),
  }),
  readTool({
    name: 'customers_get',
    title: 'Detalii client',
    description: 'Returnează un client după id: nume, identificator fiscal, adresă, termen de plată implicit. Doar citire.',
    path: '/api/customers/{id}',
    schema: z.object({ id }).strict(),
  }),
  writeTool({
    name: 'customers_create',
    title: 'Creare client',
    description: 'Creează un client nou (nume, tip, identificator fiscal, plătitor de TVA, adresă, termen de plată implicit). Nu e idempotent și nu se reîncearcă automat: la un rezultat incert verifică întâi cu `customers_list` înainte să repeți. Fără date bancare sau de card.',
    method: 'POST',
    path: '/api/customers',
    schema: customerCreateSchema,
    annotations: { destructiveHint: false },
    verifyWith: 'customers_list',
    ids: (_input, result) => ({ customerId: (result as { id?: string } | undefined)?.id }),
  }),
];
