import { z } from 'zod';

import { id, paging } from '../../lib/querySchemas.js';
import { readTool } from '../../lib/readTool.js';
import type { ToolDef } from '../../lib/toolDef.js';
import { maskBankData } from './redact.js';

const none = z.object({}).strict();

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** MCP shows no bank data of third parties: `paymentAccounts` leaves `content`; IBANs and card numbers in its text are masked. */
export function withoutPaymentAccounts(result: unknown): unknown {
  if (!isRecord(result) || !isRecord(result.content)) return result;
  const { paymentAccounts: _removed, ...content } = result.content;
  return { ...result, content: maskBankData(content) };
}

const receivedGet = readTool({
  name: 'efactura_received_get',
  title: 'Detalii factură primită',
  description: 'Returnează o factură primită prin SPV după id: furnizor, sume, conținut, avertismente. Conturile bancare ale furnizorului nu sunt incluse; IBAN-urile și numerele de card din text sunt ascunse. Necesită modulul e-Factura. Doar citire.',
  path: '/api/efactura/received/{id}',
  plugin: 'efactura',
  schema: z.object({ id }).strict(),
});

export const efacturaTools: ToolDef[] = [
  readTool({
    name: 'efactura_connection',
    title: 'Conexiune e-Factura',
    description: 'Starea conexiunii cu ANAF: stare, mediu, CIF verificat, data conectării, expirarea reînnoirii. Fără token-uri. Necesită modulul e-Factura. Doar citire.',
    path: '/api/efactura/connection',
    plugin: 'efactura',
    schema: none,
  }),
  readTool({
    name: 'efactura_invoice_submissions',
    title: 'Trimiteri e-Factura ale unei facturi',
    description: 'Istoricul trimiterilor în SPV pentru o factură, după id: trimiterea curentă, trimiterile anterioare, retrimiterile. Necesită modulul e-Factura. Doar citire.',
    path: '/api/invoices/{id}/efactura/submissions',
    plugin: 'efactura',
    schema: z.object({ id }).strict(),
  }),
  readTool({
    name: 'efactura_correction_submissions',
    title: 'Trimiteri e-Factura ale unei corecții',
    description: 'Istoricul trimiterilor în SPV pentru o corecție (storno), după id. Necesită modulul e-Factura. Doar citire.',
    path: '/api/corrections/{id}/efactura/submissions',
    plugin: 'efactura',
    schema: z.object({ id }).strict(),
  }),
  readTool({
    name: 'efactura_candidates',
    title: 'Candidați de legare e-Factura',
    description: 'Încărcările din lista ANAF care pot fi legate de o trimitere, după id-ul trimiterii; paginat cu `page` (de la 1). Necesită modulul e-Factura. Doar citire.',
    path: '/api/efactura/submissions/{id}/candidates',
    plugin: 'efactura',
    schema: z.object({
      id,
      page: z.number().int().min(1).max(9999).optional().describe('Pagina din lista ANAF, de la 1 (implicit 1).'),
    }).strict(),
  }),
  readTool({
    name: 'efactura_received_list',
    title: 'Facturi primite (SPV)',
    description: 'Facturile primite prin SPV, paginat (`items`, `nextCursor`). Necesită modulul e-Factura. Doar citire.',
    path: '/api/efactura/received',
    plugin: 'efactura',
    schema: z.object({ ...paging }).strict(),
  }),
  readTool({
    name: 'efactura_received_status',
    title: 'Starea descărcării facturilor primite',
    description: 'Până când sunt acoperite facturile primite și starea ultimei descărcări din SPV. Necesită modulul e-Factura. Doar citire.',
    path: '/api/efactura/received/status',
    plugin: 'efactura',
    schema: none,
  }),
  { ...receivedGet, call: async (args, api) => withoutPaymentAccounts(await receivedGet.call(args, api)) },
];
