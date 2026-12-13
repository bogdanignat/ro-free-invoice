import { z } from 'zod';

import { paging, search } from '../../lib/querySchemas.js';
import { readTool } from '../../lib/readTool.js';
import type { ToolDef } from '../../lib/toolDef.js';
import { resultId, writeTool } from '../../lib/writeTool.js';
import { productPresetCreateSchema, productPresetUpdateSchema } from './schemas.js';

const none = z.object({}).strict();

export const catalogTools: ToolDef[] = [
  readTool({
    name: 'catalog_document_series',
    title: 'Serii de documente',
    description: 'Returnează seriile de documente (tip document, serie, arhivată sau nu, nextNumber). nextNumber e numărul următor al seriei, doar previzualizare, nerezervat: numărul real se alocă la emitere și poate diferi. Doar citire.',
    path: '/api/document-series',
    schema: none,
  }),
  readTool({
    name: 'catalog_units',
    title: 'Unități de măsură',
    description: 'Returnează unitățile de măsură disponibile (cod și nume). Doar citire.',
    path: '/api/unit-of-measures',
    schema: none,
  }),
  readTool({
    name: 'catalog_vat_regimes',
    title: 'Cote și regimuri TVA',
    description: 'Returnează cotele TVA (cod, procent, perioadă de valabilitate, categorie, motiv de scutire). Doar citire.',
    path: '/api/vat-regimes',
    schema: none,
  }),
  readTool({
    name: 'catalog_reference_data',
    title: 'Date de referință',
    description: 'Returnează județele și limitele de text ale câmpurilor documentelor. Doar citire.',
    path: '/api/reference-data',
    schema: none,
  }),
  readTool({
    name: 'catalog_product_presets',
    title: 'Produse și servicii presetate',
    description: 'Returnează produsele și serviciile presetate, paginat (`items`, `nextCursor`). Filtru `q`: căutare în text. Doar citire.',
    path: '/api/product-presets',
    schema: z.object({ ...paging, ...search }).strict(),
  }),
  writeTool({
    name: 'product_presets_create',
    title: 'Creare produs presetat',
    description: 'Creează un produs sau serviciu presetat (cod, tip, descriere, preț unitar, unitate de măsură, cotă TVA preferată, cod de bare). Nu e idempotent și nu se reîncearcă automat: la un rezultat incert verifică întâi cu `catalog_product_presets` înainte să repeți. Codul trebuie să fie unic în organizație (altfel 409). Întoarce `id`.',
    method: 'POST',
    path: '/api/product-presets',
    schema: productPresetCreateSchema,
    annotations: { destructiveHint: false },
    verifyWith: 'catalog_product_presets',
    ids: (_input, result) => ({ productPresetId: resultId(result) }),
  }),
  writeTool({
    name: 'product_presets_update',
    title: 'Actualizare produs presetat',
    description: 'Înlocuiește un produs presetat după `id`. Aplicația cere obiectul complet: citește întâi produsul cu `catalog_product_presets` și trimite toate câmpurile (cele omise, ca `barcode` sau `preferredVatRateCode`, se golesc). Nu e idempotent și nu se reîncearcă automat: la un rezultat incert verifică întâi cu `catalog_product_presets` înainte să repeți. Documentele existente nu se schimbă (liniile au copiat valorile).',
    method: 'PUT',
    path: '/api/product-presets/{id}',
    schema: productPresetUpdateSchema,
    annotations: { destructiveHint: true },
    verifyWith: 'catalog_product_presets',
    ids: (input) => ({ productPresetId: input.id as string }),
  }),
];
