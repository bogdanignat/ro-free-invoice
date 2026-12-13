// Dev tool, run by hand: writes the app's OpenAPI contract (all plugins on) to openapi/rfi-openapi.json.
// Never imported by src/ and never run at runtime.
import { OpenApi } from '@effect/platform';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { activeHttpApi } from '../../kernel/api/http-api.ts';
import { allPlugins } from '../../kernel/plugins.ts';

// Keys sorted at every level so the snapshot does not depend on declaration order.
const sorted = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, item]) => [key, sorted(item)]),
  );
};

const target = fileURLToPath(new URL('../openapi/rfi-openapi.json', import.meta.url));
mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, `${JSON.stringify(sorted(OpenApi.fromApi(activeHttpApi(allPlugins))), null, 2)}\n`);
console.log(`written ${target}`);
