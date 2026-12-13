/** GET routes of the OpenAPI snapshot that have no tool, each with the reason. */
export const EXCLUDED_GETS: Record<string, string> = {
  'GET /api/anaf/callback': 'redirectul OAuth ANAF: poartă cod și state de autentificare, nu răspunde JSON',
  'GET /api/session': 'sesiunea browserului: poartă token-ul CSRF',
  'GET /api/settings/company-lookup': 'expune openapiKeyLast4 (ultimele cifre ale cheii furnizorului)',
  'GET /api/corrections/{id}/efactura.xml': 'descărcare XML, nu JSON',
  'GET /api/corrections/{id}/pdf': 'descărcare PDF, nu JSON',
  'GET /api/efactura/received/{id}/archive': 'descărcare ZIP, nu JSON',
  'GET /api/efactura/received/{id}/pdf': 'descărcare PDF, nu JSON',
  'GET /api/efactura/submissions/{id}/response': 'descărcare ZIP cu răspunsul ANAF, nu JSON',
  'GET /api/efactura/submissions/{id}/xml': 'descărcare XML, nu JSON',
  'GET /api/invoices/{id}/efactura.xml': 'descărcare XML, nu JSON',
  'GET /api/invoices/{invoiceId}/pdf': 'descărcare PDF, nu JSON',
  'GET /api/proformas/{proformaId}/pdf': 'descărcare PDF, nu JSON',
};
