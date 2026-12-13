import { z, ZodError } from 'zod';

/** Path parameter: an id of the app. */
export const id = z.string().min(1).max(128).describe('Identificatorul documentului sau al resursei.');

/** `limit` and `cursor` of the paged lists. */
export const paging = {
  limit: z.number().int().min(1).max(200).optional().describe('Mărimea paginii, 1-200 (implicit 100).'),
  cursor: z.string().min(1).max(4096).optional().describe('`nextCursor` din pagina anterioară.'),
};

/** `q`: the search text of the lists that have one. */
export const search = {
  q: z.string().max(100).optional().describe('Căutare fără diferență între litere mari și mici; cel mult 100 de caractere.'),
};

/** Filter by the app that created the document: the app wants all three or none. */
const together = 'Se dau toate trei (sourceApp, sourceKind, sourceId) sau niciunul.';
export const source = {
  sourceApp: z.string().max(1000).optional().describe(`Filtru: aplicația sursă a documentului. ${together}`),
  sourceKind: z.string().max(1000).optional().describe(`Filtru: tipul documentului sursă. ${together}`),
  sourceId: z.string().max(1000).optional().describe(`Filtru: identificatorul documentului sursă. ${together}`),
};
const sourceKeys = Object.keys(source) as Array<keyof typeof source>;

/** Refuses a partial source filter, which the app rejects (`requireCompleteSource`). */
export function requireCompleteSource(input: Record<string, unknown>): void {
  const given = sourceKeys.filter((key) => input[key] !== undefined);
  if (given.length === 0 || given.length === sourceKeys.length) return;
  const missing = sourceKeys.filter((key) => !given.includes(key));
  throw new ZodError(missing.map((key) => ({ code: 'custom' as const, path: [key], message: together })));
}

/** A calendar day, YYYY-MM-DD. */
export const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data trebuie să fie YYYY-MM-DD');
