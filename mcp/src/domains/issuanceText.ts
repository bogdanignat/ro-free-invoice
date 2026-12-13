/** Shared wording of the issuing tools, so the fiscal warning and the key rule never diverge between domains. */
export const keyRule = '`idempotencyKey` e obligatoriu: o cheie nouă pentru această operație, refolosită identic doar la reîncercarea aceleiași cereri; la un rezultat incert repetă cu aceeași cheie.';

export const nextNumberNote = 'Numărul următor al seriei îl arată `catalog_document_series` (`nextNumber`): e doar previzualizare, nerezervat; numărul real se alocă la emitere și poate diferi.';

export const fiscalWarning = (readTool: 'drafts_get' | 'proformas_get'): string => {
  const doc = readTool === 'drafts_get' ? 'ciorna' : 'proforma';
  return `Factura emisă e document fiscal definitiv: ia număr din serie, nu se editează și nu se șterge; corecția se face doar prin storno din aplicație. Nu se trimite singură în e-Factura (rămâne \`not_sent\`): trimiterea o face omul din aplicație. Citește întâi ${doc} cu \`${readTool}\` și cere confirmarea explicită a utilizatorului pentru documentul exact.`;
};
