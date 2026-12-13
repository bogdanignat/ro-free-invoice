import { z } from 'zod';

import { day } from '../../lib/querySchemas.js';
import { readTool } from '../../lib/readTool.js';
import type { ToolDef } from '../../lib/toolDef.js';

const period = {
  from: day.describe('Prima zi a perioadei, inclusiv (YYYY-MM-DD).'),
  to: day.describe('Ultima zi a perioadei, inclusiv (YYYY-MM-DD); cel mult 36 de luni după from.'),
};

export const reportsTools: ToolDef[] = [
  readTool({
    name: 'reports_revenue',
    title: 'Raport de venituri',
    description: 'Venituri pe luni într-o perioadă: număr de facturi și corecții, venit fără TVA și cu TVA. Parametri obligatorii: from, to. Doar citire.',
    path: '/api/reports/revenue',
    schema: z.object(period).strict(),
  }),
  readTool({
    name: 'reports_collections',
    title: 'Raport de încasări',
    description: 'Încasări și restanțe într-o perioadă, cu facturile aferente. Parametri obligatorii: from, to; filtru `status`: all (implicit), paid, unpaid sau overdue. Necesită modulul de plăți. Doar citire.',
    path: '/api/reports/collections',
    plugin: 'payments',
    schema: z.object({
      ...period,
      status: z.enum(['all', 'paid', 'unpaid', 'overdue']).optional()
        .describe('paid = plătite, în plus plătite sau creditate; unpaid = neplătite, parțial plătite și restante; implicit all.'),
    }).strict(),
  }),
];
