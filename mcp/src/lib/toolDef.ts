import type { ZodType } from 'zod';
import type { AppApi } from '../app-api/client.js';

/** Optional plugins of the app; a route of an off plugin answers 404 `not_found`. */
export type PluginName = 'payments' | 'efactura' | 'company-lookup';

/** Who calls: the OAuth client of the request, for the audit line. */
export interface ToolContext { clientId?: string }

export interface ToolDef {
  /** Tool identifier exposed to MCP clients (pattern: `<domain>_<action>`). */
  name: string;
  /** Short title shown in client UIs (Romanian). */
  title: string;
  /** Description shown in client UIs (Romanian). */
  description: string;
  /** Zod schema for validation and JSON Schema exposure. */
  schema: ZodType;
  /** `readOnlyHint: true` exactly for GET and the POST reads; the write tools say what they change. */
  annotations: { readOnlyHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean };
  /**
   * The app route behind the tool, as in the OpenAPI snapshot (`/api/customers/{id}`), and the
   * optional plugin it belongs to. The drift test holds these equal to the snapshot.
   */
  route: { method: 'GET' | 'POST' | 'PUT' | 'DELETE'; path: string; plugin?: PluginName };
  /**
   * Execute the tool. Receives the raw `arguments` JSON from the MCP client and an
   * app client holding the server-side API token. The implementation calls
   * `schema.parse(args)` and returns serializable data.
   */
  call: (args: unknown, api: AppApi, context?: ToolContext) => Promise<unknown>;
}
