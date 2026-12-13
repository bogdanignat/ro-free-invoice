import { z } from 'zod';

import { postReadTool, readTool } from '../../lib/readTool.js';
import type { ToolDef } from '../../lib/toolDef.js';

export const lookupTools: ToolDef[] = [
  readTool({
    name: 'lookup_availability',
    title: 'Disponibilitate căutare firme',
    description: 'Arată dacă căutarea de firme e disponibilă: furnizor, căutare după nume, lungimi minime. Necesită modulul de căutare firme. Doar citire.',
    path: '/api/company-lookup/availability',
    plugin: 'company-lookup',
    schema: z.object({}).strict(),
  }),
  postReadTool({
    name: 'company_lookup',
    title: 'Căutare firmă după CUI',
    description: 'Caută o firmă după CUI/CIF în registrul furnizorului și returnează datele ei (nume, adresă, TVA). Necesită modulul de căutare firme. Doar citire, nu salvează nimic.',
    path: '/api/company-lookup/lookup',
    plugin: 'company-lookup',
    schema: z.object({ cui: z.string().min(1).max(32).describe('CUI/CIF, cu sau fără prefixul RO.') }).strict(),
  }),
  postReadTool({
    name: 'company_search',
    title: 'Căutare firmă după nume',
    description: 'Caută firme după nume în registrul furnizorului. Necesită modulul de căutare firme și căutare după nume activă (vezi `lookup_availability`). Doar citire, nu salvează nimic.',
    path: '/api/company-lookup/search',
    plugin: 'company-lookup',
    schema: z.object({ q: z.string().min(1).max(100).describe('Textul căutat în numele firmei.') }).strict(),
  }),
];
