import { z } from 'zod';

import { id } from '../../lib/querySchemas.js';
import { text } from '../drafts/schemas.js';

// Mirrors `ProductPresetInput` of the app: same fields, same 1000-character limit.
const longText = (what: string) => text(1000, what);

const productFields = {
  code: longText('Codul articolului (ASCII imprimabil, unic în organizație indiferent de litere mari/mici).'),
  kind: z.enum(['goods', 'service']).describe('`goods` (bun) sau `service` (serviciu).'),
  description: longText('Descrierea produsului sau serviciului.'),
  unitPrice: longText('Prețul unitar fără TVA, număr zecimal ca text ("100.00").'),
  unitOfMeasure: z.object({ code: longText('Codul unității (UN/ECE rec. 20, ex. "H87").'), name: longText('Numele unității (ex. "buc").') })
    .strict().describe('Unitatea de măsură (vezi `catalog_units`).'),
  preferredVatRateCode: longText('Codul cotei TVA preferate (vezi `catalog_vat_regimes`); omis = cota implicită a emitentului.').optional(),
  barcode: longText('Codul de bare (GTIN), ca text.').optional(),
};

export const productPresetCreateSchema = z.object(productFields).strict();
export const productPresetUpdateSchema = z.object({ id, ...productFields }).strict();
