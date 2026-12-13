import { z } from 'zod';

const address = z.object({
  countryCode: z.string().min(2).max(3).describe('Codul țării, ISO 3166-1 (RO).'),
  city: z.string().min(1).max(100).describe('Localitatea.'),
  street: z.string().min(1).max(300).describe('Strada și numărul.'),
  county: z.string().min(1).max(100).describe('Județul.'),
  postalCode: z.string().min(1).max(20).optional().describe('Codul poștal.'),
  sector: z.number().int().min(1).max(6).optional().describe('Sectorul, doar pentru București (1-6).'),
}).strict().describe('Adresa clientului.');

// Exactly the buyer fields of the snapshot: no bank or card data.
const buyerFields = {
  partyType: z.enum(['company', 'individual']).describe('`company` (firmă) sau `individual` (persoană fizică).'),
  vatRegistered: z.boolean().describe('Plătitor de TVA.'),
  name: z.string().min(1).max(200).describe('Numele clientului.'),
  fiscalIdentifier: z.string().min(1).max(32).describe('Identificatorul fiscal (CUI/CIF sau CNP).'),
  address,
};

/** Buyer given inline in a draft: the fields of the snapshot, nothing more. */
export const inlineCustomer = z.object(buyerFields).strict()
  .describe('Cumpărător nou, creat odată cu ciorna. Alternativa lui `customerId`.');

export const customerCreateSchema = z.object({
  ...buyerFields,
  defaultPaymentTermDays: z.number().int().min(0).max(365).optional().describe('Termenul de plată implicit, în zile.'),
}).strict();
