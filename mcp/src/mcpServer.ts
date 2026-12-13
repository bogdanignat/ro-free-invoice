import { fromJsonSchema, McpServer, type JsonSchemaType } from '@modelcontextprotocol/server';
import { z, ZodError, type ZodType } from 'zod';

import { AppApiError, type AppApi } from './app-api/client.js';
import type { ToolContext } from './lib/toolDef.js';
import { allTools, type ToolDef } from './tools.js';

// SDK v2 takes plain JSON Schema or Standard Schema; expose the input JSON Schema
// of each tool. Refinements stay enforced inside each tool.call via the original
// zod schema; this is only the MCP-level exposure.
function schemaForMcpExposure(schema: ZodType) {
  return fromJsonSchema(z.toJSONSchema(schema, { io: 'input' }) as JsonSchemaType);
}

export function createMcpServer(api: AppApi, tools: readonly ToolDef[] = allTools, context: ToolContext = {}): McpServer {
  const server = new McpServer(
    { name: 'rfi-mcp', version: '0.1.0' },
    {
      // Modern-era clients may reuse stable discovery and registry metadata,
      // but only inside the caller's authorization context. The private scope
      // deliberately prevents sharing a verdict/tool list across principals.
      cacheHints: {
        'server/discover': { ttlMs: 300_000, cacheScope: 'private' },
        'tools/list': { ttlMs: 300_000, cacheScope: 'private' },
      },
    },
  );

  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: schemaForMcpExposure(tool.schema),
        annotations: tool.annotations,
      },
      async (args) => {
        try {
          const data = await tool.call(args, api, context);
          return { content: [{ type: 'text', text: JSON.stringify(data ?? null, null, 2) }] };
        } catch (error) {
          const message = publicToolError(error);
          console.error(`[tool ${tool.name}] ${message}`);
          return { isError: true, content: [{ type: 'text', text: message }] };
        }
      },
    );
  }

  return server;
}

// Only errors written for the client are shown; anything else stays generic.
function publicToolError(error: unknown): string {
  if (error instanceof AppApiError) return error.message;
  if (error instanceof ZodError) {
    // Only our own `custom` messages are fixed text; the built-in ones may quote the input.
    const ours = [...new Set(error.issues.filter((issue) => issue.code === 'custom').map((issue) => issue.message))];
    return ours.length > 0 ? `Argumente invalide: ${ours.join(' ')}` : 'Argumente invalide';
  }
  return 'Execuția tool-ului a eșuat';
}
