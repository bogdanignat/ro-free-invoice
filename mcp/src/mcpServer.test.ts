import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';
import { z, ZodError } from 'zod';

import { AppApiError, type AppApi } from './app-api/client.js';
import { FakeAppApi } from './test-support/fakeAppApi.js';
import { createMcpServer } from './mcpServer.js';
import { inputs } from './test-support/writeFixtures.js';
import { allTools, type ToolDef } from './tools.js';

async function connect(api: AppApi) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer(api);
  const client = new Client({ name: 'test', version: '1.0.0' });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
}

describe('MCP tool registry', () => {
  it('registers uniquely named tools; the GET ones are read-only', () => {
    expect(new Set(allTools.map((t) => t.name)).size).toBe(allTools.length);
    expect(allTools.map((t) => t.name)).toContain('issuer_get');
    expect(allTools.filter((t) => t.route.method === 'GET').every((t) => t.annotations.readOnlyHint)).toBe(true);
  });

  it('exposes issuer_get with an object schema and read-only annotation', async () => {
    const client = await connect(new FakeAppApi());
    const { tools } = await client.listTools();
    expect(tools[0].inputSchema.type).toBe('object');
    expect(tools[0].annotations?.readOnlyHint).toBe(true);
    const create = tools.find((t) => t.name === 'drafts_create');
    expect(create?.annotations).toMatchObject({ readOnlyHint: false, idempotentHint: true });
    expect(create?.inputSchema.required).toContain('idempotencyKey');
    await client.close();
  });

  it('calls GET /api/issuer', async () => {
    const api = new FakeAppApi({ '/api/issuer': { name: 'Firma' } });
    const client = await connect(api);
    const result = await client.callTool({ name: 'issuer_get', arguments: {} });
    expect(JSON.stringify(result)).toContain('Firma');
    expect(api.calls).toEqual([{ method: 'GET', path: '/api/issuer', body: undefined }]);
    await client.close();
  });

  it('turns an app error into an isError result with the sanitized message', async () => {
    const failing = { get: async () => { throw new AppApiError(403, 'origin_not_allowed'); } } as unknown as AppApi;
    const client = await connect(failing);
    const result = await client.callTool({ name: 'issuer_get', arguments: {} });
    expect(result).toMatchObject({ isError: true, content: [{ text: 'Aplicația a refuzat cererea: 403 origin_not_allowed' }] });
    await client.close();
  });

  it('hides unexpected error details and rejects unknown arguments', async () => {
    const failing = { get: async () => { throw new Error('secret internal detail'); } } as unknown as AppApi;
    const client = await connect(failing);
    const result = await client.callTool({ name: 'issuer_get', arguments: {} });
    expect(JSON.stringify(result)).not.toContain('secret internal detail');
    expect(result.isError).toBe(true);
    const extra = await client.callTool({ name: 'issuer_get', arguments: { extra: 1 } });
    expect(extra.isError).toBe(true);
    await client.close();
  });

  it('shows our own custom validation messages, without any input value', async () => {
    const client = await connect(new FakeAppApi());
    const both = await client.callTool({ name: 'drafts_create', arguments: { ...inputs.drafts_create, customerId: 'c-secret-77' } });
    expect(both).toMatchObject({ isError: true, content: [{ text: 'Argumente invalide: Dă exact unul dintre `customerId` și `customer`.' }] });
    for (const value of ['c-secret-77', 'FIRMA SECRETA', 'RO12345678', inputs.drafts_create.idempotencyKey as string]) expect(JSON.stringify(both)).not.toContain(value);
    await client.close();
  });

  it('keeps the built-in zod messages, which may quote the input, behind a generic text', async () => {
    const leaky: ToolDef = {
      name: 'test_leaky', title: 't', description: 't', schema: z.object({}), annotations: { readOnlyHint: true }, route: { method: 'GET', path: '/x' },
      call: async () => { throw new ZodError([{ code: 'invalid_type', expected: 'string', path: ['name'], message: 'primit FIRMA SECRETA', input: 1 }]); },
    };
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await createMcpServer(new FakeAppApi(), [leaky]).connect(serverTransport);
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(clientTransport);
    const result = await client.callTool({ name: 'test_leaky', arguments: {} });
    expect(result).toMatchObject({ isError: true, content: [{ text: 'Argumente invalide' }] });
    expect(JSON.stringify(result)).not.toContain('FIRMA SECRETA');
    await client.close();
  });
});
