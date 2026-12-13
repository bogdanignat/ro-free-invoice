import { z } from 'zod';

import { day, id } from '../../lib/querySchemas.js';
import { inlineCustomer } from '../customers/schemas.js';

export const text = (max: number, what: string) => z.string().min(1).max(max).describe(what);

export const lineFields = {
  description: text(500, 'Descrierea liniei.'),
  quantity: text(32, 'Cantitatea, număr zecimal ca text ("2", "1.5").'),
  unitPrice: text(32, 'Prețul unitar fără TVA, număr zecimal ca text ("100.00").'),
  unitOfMeasure: z.object({ code: text(16, 'Codul unității (UN/ECE rec. 20, ex. "H87").'), name: text(50, 'Numele unității (ex. "buc").') })
    .strict().describe('Unitatea de măsură.'),
  vatRateCode: text(32, 'Codul cotei de TVA din aplicație (vezi `catalog_*`).'),
  itemCode: text(64, 'Codul articolului.').optional(),
  barcode: text(64, 'Codul de bare.').optional(),
};

export const lineSchema = z.object(lineFields).strict();

/** Generated once per draft and reused identically when the same draft is retried. */
export const idempotencyKey = z.string().regex(/^[A-Za-z0-9._:-]{8,128}$/, 'Doar litere, cifre și . _ : -, 8-128 de caractere')
  .describe('Cheie de idempotență (de exemplu un UUID). Generează una nouă pentru fiecare operație (creare ciornă, emitere proformă, emitere factură, ciornă din proformă) și refolosește-o identic doar la reîncercarea aceleiași cereri cu aceleași date. Nu refolosi cheia altei operații: aplicația refuză cu 409 `idempotency_key_reused`.');

export const issueDate = day.describe('Data emiterii, YYYY-MM-DD.');
export const optionalDay = (what: string) => day.nullable().optional().describe(what);
export const notes = z.string().min(1).max(300).nullable().optional().describe('Observații pe document (cel mult 300 de caractere).');
const sourceShape = {
  app: text(100, 'Aplicația sursă.'),
  kind: text(100, 'Tipul documentului sursă.'),
  id: text(200, 'Identificatorul documentului sursă.'),
};
export const source = z.object(sourceShape).strict().describe('Documentul din aplicația sursă care a dus la ciornă.');

export const customerId = id.optional().describe('Id-ul unui client existent. Exact unul dintre `customerId` și `customer`.');
export const customer = inlineCustomer.optional();

/** The app wants exactly one buyer; the JSON Schema cannot say it, so the tool refuses both and none. */
export const hasOneBuyer = (value: { customerId?: string; customer?: unknown }): boolean => (value.customerId === undefined) !== (value.customer === undefined);
export const oneBuyer = { message: 'Dă exact unul dintre `customerId` și `customer`.', path: ['customerId'] };

export const draftCreateSchema = z.object({
  idempotencyKey,
  series: text(16, 'Seria documentului.'),
  issueDate,
  customerId,
  customer,
  currency: z.string().length(3).optional().describe('Moneda, cod ISO din 3 litere (implicit cea din aplicație).'),
  dueDate: optionalDay('Scadența, YYYY-MM-DD.'),
  supplyDate: optionalDay('Data livrării/prestării, YYYY-MM-DD.'),
  notes,
  source: source.optional(),
  lines: z.array(lineSchema).max(200).optional().describe('Liniile ciornei, create în aceeași cerere (atomic).'),
}).strict().refine(hasOneBuyer, oneBuyer);

export const draftUpdateSchema = z.object({
  id,
  issueDate,
  customerId,
  customer,
  series: text(16, 'Seria documentului.').optional(),
  dueDate: optionalDay('Scadența, YYYY-MM-DD. Omisă = golită.'),
  supplyDate: optionalDay('Data livrării/prestării, YYYY-MM-DD. Omisă = golită.'),
  notes,
  source: source.nullable().optional(),
}).strict().refine(hasOneBuyer, oneBuyer);

export const totalsPreviewSchema = z.object({
  issueDate,
  supplyDate: optionalDay('Data livrării/prestării, YYYY-MM-DD; ea decide cota de TVA aplicabilă.'),
  lines: z.array(z.object({ quantity: lineFields.quantity, unitPrice: lineFields.unitPrice, vatRateCode: lineFields.vatRateCode }).strict()).max(200),
}).strict();
