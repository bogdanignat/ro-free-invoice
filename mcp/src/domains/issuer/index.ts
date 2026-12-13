import { readTool } from '../../lib/readTool.js';
import type { ToolDef } from '../../lib/toolDef.js';
import { z } from 'zod';

export const issuerTools: ToolDef[] = [
  readTool({
    name: 'issuer_get',
    title: 'Date emitent',
    description: 'Returnează datele emitentului (firma care emite facturile). Doar citire.',
    path: '/api/issuer',
    schema: z.object({}).strict(),
  }),
];
