import { z } from 'zod';

import { id } from '../../lib/querySchemas.js';
import { customer, customerId, hasOneBuyer, idempotencyKey, issueDate, lineSchema, notes, oneBuyer, optionalDay, source, text } from '../drafts/schemas.js';

/** Same fields as `AuthoringProformaInput` in the app: no `series` or `supplyDate`; `currency` and `lines` are required. */
export const proformaIssueSchema = z.object({
  idempotencyKey,
  proformaSeries: text(1000, 'Seria proformei.'),
  issueDate,
  customerId,
  customer,
  currency: z.enum(['RON']).describe('Moneda: doar RON.'),
  dueDate: optionalDay('Scadența, YYYY-MM-DD.'),
  notes,
  source: source.optional(),
  lines: z.array(lineSchema).max(200).describe('Liniile proformei.'),
}).strict().refine(hasOneBuyer, oneBuyer);

const proformaId = id.describe('Id-ul proformei.');
const invoiceSeries = text(1000, 'Seria facturii.');
const supplyDate = optionalDay('Data livrării/prestării, YYYY-MM-DD.');

export const proformaDraftInvoiceSchema = z.object({ id: proformaId, idempotencyKey, invoiceSeries, supplyDate }).strict();
export const proformaInvoiceSchema = proformaDraftInvoiceSchema;
