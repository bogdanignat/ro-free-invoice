import { z } from 'zod';

import { id, paging, source } from '../../lib/querySchemas.js';
import { readTool } from '../../lib/readTool.js';
import type { ToolDef } from '../../lib/toolDef.js';
import { proformaIssuanceTools } from './issuance.js';

export const proformasTools: ToolDef[] = [
  readTool({
    name: 'proformas_list',
    title: 'Lista proformelor',
    description: 'Returnează proformele emise, paginat (`items`, `nextCursor`). Filtre: sursa documentului (`sourceApp`, `sourceKind`, `sourceId`). Doar citire.',
    path: '/api/proformas',
    schema: z.object({ ...source, ...paging }).strict(),
  }),
  readTool({
    name: 'proformas_get',
    title: 'Detalii proformă',
    description: 'Returnează o proformă după id, cu client, linii și facturile sau ciornele rezultate din ea. Doar citire.',
    path: '/api/proformas/{id}',
    schema: z.object({ id }).strict(),
  }),
  ...proformaIssuanceTools,
];
