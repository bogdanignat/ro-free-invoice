import { describe, it, expect } from 'vitest';

import { config } from '../config.js';
import { encodeClientId, getClient, deriveClientSecret, verifyClientSecretFor } from '../clients.js';

describe('clients', () => {
  it('roundtrips metadata through encodeClientId -> getClient', async () => {
    const clientId = await encodeClientId({
      clientName: 'Test App',
      redirectUris: ['http://127.0.0.1:9999/callback'],
      tokenEndpointAuthMethod: 'client_secret_basic',
    });

    const client = await getClient(clientId);

    expect(client).not.toBeNull();
    expect(client?.clientName).toBe('Test App');
    expect(client?.redirectUris).toEqual(['http://127.0.0.1:9999/callback']);
    expect(client?.tokenEndpointAuthMethod).toBe('client_secret_basic');
    expect(client?.isStatic).toBe(false);
  });

  it('invalidates a previously issued client_id when clientEpoch is bumped', async () => {
    const clientId = await encodeClientId({
      redirectUris: ['http://127.0.0.1:9999/callback'],
      tokenEndpointAuthMethod: 'none',
    });

    expect(await getClient(clientId)).not.toBeNull();

    const originalEpoch = config.clientEpoch;
    Object.defineProperty(config, 'clientEpoch', { value: originalEpoch + 1 });
    try {
      expect(await getClient(clientId)).toBeNull();
    } finally {
      Object.defineProperty(config, 'clientEpoch', { value: originalEpoch });
    }
  });

  it('never throws on a tampered client_id, resolving to null', async () => {
    const clientId = await encodeClientId({
      redirectUris: ['http://127.0.0.1:9999/callback'],
      tokenEndpointAuthMethod: 'none',
    });
    const [header, payload, signature] = clientId.split('.');
    const tamperedSignature = `${signature[0] === 'A' ? 'B' : 'A'}${signature.slice(1)}`;
    const tampered = `${header}.${payload}.${tamperedSignature}`;

    await expect(getClient(tampered)).resolves.toBeNull();
  });

  it('filters out a disallowed redirect URI baked into the client_id', async () => {
    const clientId = await encodeClientId({
      redirectUris: ['https://evil.test/cb', 'http://127.0.0.1:9999/callback'],
      tokenEndpointAuthMethod: 'none',
    });

    const client = await getClient(clientId);

    expect(client?.redirectUris).toEqual(['http://127.0.0.1:9999/callback']);
  });

  it('deriveClientSecret verifies via verifyClientSecretFor, and a wrong secret fails', async () => {
    const clientId = await encodeClientId({
      redirectUris: ['http://127.0.0.1:9999/callback'],
      tokenEndpointAuthMethod: 'client_secret_post',
    });
    const client = await getClient(clientId);
    expect(client).not.toBeNull();

    const secret = deriveClientSecret(clientId);
    expect(verifyClientSecretFor(client!, secret)).toBe(true);
    expect(verifyClientSecretFor(client!, 'wrong-secret')).toBe(false);
  });

  it('tokenEndpointAuthMethod "none" accepts an absent secret and rejects a supplied one', async () => {
    const clientId = await encodeClientId({
      redirectUris: ['http://127.0.0.1:9999/callback'],
      tokenEndpointAuthMethod: 'none',
    });
    const client = await getClient(clientId);
    expect(client).not.toBeNull();

    expect(verifyClientSecretFor(client!, undefined)).toBe(true);
    expect(verifyClientSecretFor(client!, 'unexpected-secret')).toBe(false);
  });

  it('resolves the static client with isStatic: true', async () => {
    const client = await getClient(config.clientId);

    expect(client).not.toBeNull();
    expect(client?.isStatic).toBe(true);
    expect(client?.redirectUris).toEqual(config.staticRedirectUris);
    expect(client?.tokenEndpointAuthMethod).toBe('client_secret_basic');
  });
});
