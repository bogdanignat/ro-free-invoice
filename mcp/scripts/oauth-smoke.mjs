#!/usr/bin/env node
// End-to-end smoke test for the OAuth 2.1 authorization server: discovery,
// DCR, PKCE authorize+consent, authorization_code + refresh_token +
// client_credentials grants, modern MCP discover/list/call, the stateless
// legacy fallback, and negative paths (replay, wrong client, plain PKCE,
// wrong password).
//
// Node 24 built-ins only (fetch, node:crypto, node:util). No dependencies.
// Never prints a full token/code/secret — only the first 6 chars + "...".
//
// Usage: MCP_SMOKE_CONSENT_PASSWORD=<secret> node scripts/oauth-smoke.mjs --base-url <url>

import { createHash, randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    'base-url': { type: 'string' },
  },
});

const baseUrl = (values['base-url'] ?? '').replace(/\/$/, '');
const consentPassword = process.env.MCP_SMOKE_CONSENT_PASSWORD;

if (!baseUrl || !consentPassword) {
  console.error('Usage: MCP_SMOKE_CONSENT_PASSWORD=<secret> node scripts/oauth-smoke.mjs --base-url <url>');
  process.exit(1);
}

const REDIRECT_URI = 'http://127.0.0.1:8765/callback';
const STATE = 'smoke123';
const MODERN_PROTOCOL_VERSION = '2026-07-28';
// Read-only tool that must exist; the call needs the app API reachable.
const SMOKE_TOOL = 'issuer_get';

const hasSmokeTool = (tools) => Array.isArray(tools) && tools.some((tool) => tool?.name === SMOKE_TOOL);
const MODERN_META = {
  'io.modelcontextprotocol/protocolVersion': MODERN_PROTOCOL_VERSION,
  'io.modelcontextprotocol/clientInfo': { name: 'oauth-smoke', version: '0.2.0' },
  'io.modelcontextprotocol/clientCapabilities': {},
};

let failed = false;

function mask(value) {
  if (typeof value !== 'string' || value.length === 0) return '(empty)';
  return `${value.slice(0, 6)}...`;
}

function pass(name, detail) {
  console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
}

function fail(name, detail) {
  failed = true;
  console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
}

function sha256Base64Url(input) {
  return createHash('sha256').update(input).digest('base64url');
}

async function readJsonSafe(res) {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { __raw: text.slice(0, 300) };
  }
}

/** Parses an MCP StreamableHTTP response body, whether JSON or SSE-framed. */
async function readMcpBody(res) {
  const contentType = res.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    return res.json();
  }
  if (contentType.includes('text/event-stream')) {
    const text = await res.text();
    const dataLines = text.split('\n').filter((line) => line.startsWith('data:'));
    if (dataLines.length === 0) throw new Error(`no SSE data lines: ${text.slice(0, 200)}`);
    return JSON.parse(dataLines[dataLines.length - 1].slice('data:'.length).trim());
  }
  throw new Error(`unexpected content-type: ${contentType} (${(await res.text()).slice(0, 200)})`);
}

function modernRequest(id, method, params = {}) {
  return {
    jsonrpc: '2.0',
    id,
    method,
    params: { ...params, _meta: MODERN_META },
  };
}

function modernHeaders(accessToken, method, name) {
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: `Bearer ${accessToken}`,
    'MCP-Protocol-Version': MODERN_PROTOCOL_VERSION,
    'Mcp-Method': method,
    ...(name ? { 'Mcp-Name': name } : {}),
  };
}

async function postToken(body) {
  const res = await fetch(`${baseUrl}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { res, body: await readJsonSafe(res) };
}

async function main() {
  // --- 1. discovery metadata ---
  const discoveryRes = await fetch(`${baseUrl}/.well-known/oauth-authorization-server`);
  const discovery = await readJsonSafe(discoveryRes);
  const discoveryOk =
    discoveryRes.status === 200 &&
    typeof discovery.authorization_endpoint === 'string' &&
    typeof discovery.registration_endpoint === 'string' &&
    Array.isArray(discovery.code_challenge_methods_supported) &&
    discovery.code_challenge_methods_supported.length === 1 &&
    discovery.code_challenge_methods_supported[0] === 'S256';
  if (discoveryOk) {
    pass('1 discovery: oauth-authorization-server metadata');
  } else {
    fail('1 discovery: oauth-authorization-server metadata', `status=${discoveryRes.status} body=${JSON.stringify(discovery)}`);
    return finish();
  }

  // Resource identifier for authorize/token `resource` param — read from the
  // protected-resource document so it is byte-identical to config.resource,
  // never guessed/derived from base-url.
  const resourceRes = await fetch(`${baseUrl}/.well-known/oauth-protected-resource/mcp`);
  const resourceDoc = await readJsonSafe(resourceRes);
  const resource = resourceDoc.resource;
  if (resourceRes.status !== 200 || typeof resource !== 'string') {
    fail('1b discovery: oauth-protected-resource/mcp', `status=${resourceRes.status} body=${JSON.stringify(resourceDoc)}`);
    return finish();
  }

  // --- 2. DCR ---
  const registerRes = await fetch(`${baseUrl}/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'smoke',
      redirect_uris: [REDIRECT_URI],
      token_endpoint_auth_method: 'client_secret_post',
    }),
  });
  const registration = await readJsonSafe(registerRes);
  if (registerRes.status === 201 && typeof registration.client_id === 'string' && typeof registration.client_secret === 'string') {
    pass('2 register: DCR client_secret_post', `client_id=${mask(registration.client_id)}`);
  } else {
    fail('2 register: DCR client_secret_post', `status=${registerRes.status} body=${JSON.stringify(registration)}`);
    return finish();
  }
  const clientId = registration.client_id;
  const clientSecret = registration.client_secret;

  // --- 3. PKCE verifier/challenge ---
  const verifier = randomBytes(32).toString('base64url');
  const challenge = sha256Base64Url(verifier);
  pass('3 pkce: generated verifier + S256 challenge');

  // --- 4. GET /authorize -> consent page + form_token ---
  const authorizeQuery = new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope: 'mcp:tools',
    resource,
    state: STATE,
  });
  const consentGetRes = await fetch(`${baseUrl}/authorize?${authorizeQuery.toString()}`);
  const consentHtml = await consentGetRes.text();
  const formTokenMatch = consentHtml.match(/name="form_token" value="([^"]+)"/);
  if (consentGetRes.status === 200 && formTokenMatch) {
    pass('4 authorize GET: consent page rendered', 'scraped form_token');
  } else {
    fail('4 authorize GET: consent page rendered', `status=${consentGetRes.status}`);
    return finish();
  }
  const formToken = formTokenMatch[1];

  // --- 5. POST /authorize with consent password -> 302 with code ---
  const authorizePostBody = new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope: 'mcp:tools',
    resource,
    state: STATE,
    form_token: formToken,
    consent_password: consentPassword,
  });
  const authorizePostRes = await fetch(`${baseUrl}/authorize`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: authorizePostBody.toString(),
  });
  const location1 = authorizePostRes.headers.get('location');
  const location1Url = location1 ? new URL(location1) : null;
  const code = location1Url?.searchParams.get('code');
  const grantOk =
    authorizePostRes.status === 302 &&
    typeof code === 'string' &&
    location1Url.searchParams.get('state') === STATE &&
    typeof location1Url.searchParams.get('iss') === 'string';
  if (grantOk) {
    pass('5 authorize POST: consent granted', `code=${mask(code)}`);
  } else {
    fail('5 authorize POST: consent granted', `status=${authorizePostRes.status} location=${location1}`);
    return finish();
  }

  // --- 6. POST /token authorization_code -> access_token + refresh_token ---
  const { res: tokenRes, body: tokenBody } = await postToken({
    grant_type: 'authorization_code',
    client_id: clientId,
    client_secret: clientSecret,
    code,
    code_verifier: verifier,
    redirect_uri: REDIRECT_URI,
  });
  const accessToken = tokenBody.access_token;
  const refreshToken = tokenBody.refresh_token;
  if (tokenRes.status === 200 && typeof accessToken === 'string' && typeof refreshToken === 'string') {
    pass('6 token: authorization_code grant', `access_token=${mask(accessToken)} refresh_token=${mask(refreshToken)}`);
  } else {
    fail('6 token: authorization_code grant', `status=${tokenRes.status} body=${JSON.stringify(tokenBody)}`);
    return finish();
  }

  // --- 7. Modern MCP 2026-07-28: discover + tools/list + tools/call ---
  const discoverRes = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: modernHeaders(accessToken, 'server/discover'),
    body: JSON.stringify(modernRequest(1, 'server/discover')),
  });
  let discoverBody;
  try {
    discoverBody = await readMcpBody(discoverRes);
  } catch (err) {
    fail('7a modern mcp: server/discover', `status=${discoverRes.status} ${String(err)}`);
    return finish();
  }
  const discover = discoverBody?.result;
  const discoverOk =
    discoverRes.status === 200 &&
    discoverRes.headers.get('mcp-session-id') === null &&
    Array.isArray(discover?.supportedVersions) &&
    discover.supportedVersions.includes(MODERN_PROTOCOL_VERSION) &&
    discover.ttlMs === 300_000 &&
    discover.cacheScope === 'private';
  if (discoverOk) {
    pass('7a modern mcp: server/discover', `${MODERN_PROTOCOL_VERSION}, private cache 300s`);
  } else {
    fail('7a modern mcp: server/discover', `status=${discoverRes.status} body=${JSON.stringify(discoverBody)}`);
    return finish();
  }

  const modernToolsRes = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: modernHeaders(accessToken, 'tools/list'),
    body: JSON.stringify(modernRequest(2, 'tools/list')),
  });
  let modernToolsBody;
  try {
    modernToolsBody = await readMcpBody(modernToolsRes);
  } catch (err) {
    fail('7b modern mcp: tools/list', `status=${modernToolsRes.status} ${String(err)}`);
    return finish();
  }
  const modernTools = modernToolsBody?.result?.tools;
  const modernToolsOk =
    modernToolsRes.status === 200 &&
    modernToolsRes.headers.get('mcp-session-id') === null &&
    hasSmokeTool(modernTools) &&
    modernToolsBody?.result?.ttlMs === 300_000 &&
    modernToolsBody?.result?.cacheScope === 'private';
  if (modernToolsOk) {
    pass('7b modern mcp: tools/list', `${modernTools.length} tools incl. ${SMOKE_TOOL}, no session`);
  } else {
    fail('7b modern mcp: tools/list', `status=${modernToolsRes.status} body=${JSON.stringify(modernToolsBody)}`);
    return finish();
  }

  const modernCallRes = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: modernHeaders(accessToken, 'tools/call', SMOKE_TOOL),
    body: JSON.stringify(modernRequest(3, 'tools/call', { name: SMOKE_TOOL, arguments: {} })),
  });
  let modernCallBody;
  try {
    modernCallBody = await readMcpBody(modernCallRes);
  } catch (err) {
    fail('7c modern mcp: tools/call', `status=${modernCallRes.status} ${String(err)}`);
    return finish();
  }
  const modernCallResult = modernCallBody?.result;
  if (
    modernCallRes.status === 200 &&
    modernCallBody?.error === undefined &&
    modernCallResult &&
    modernCallResult.isError !== true &&
    Array.isArray(modernCallResult.content)
  ) {
    pass('7c modern mcp: tools/call', SMOKE_TOOL);
  } else {
    fail('7c modern mcp: tools/call', `status=${modernCallRes.status} body=${JSON.stringify(modernCallBody)}`);
    return finish();
  }

  // --- 7d. Legacy fallback stays stateless and session-free ---
  const legacyHeaders = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: `Bearer ${accessToken}`,
  };
  const legacyInitRes = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: legacyHeaders,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 4,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'oauth-smoke-legacy', version: '0.2.0' },
      },
    }),
  });
  let legacyInitBody;
  try {
    legacyInitBody = await readMcpBody(legacyInitRes);
  } catch (err) {
    fail('7d legacy mcp: initialize', `status=${legacyInitRes.status} ${String(err)}`);
    return finish();
  }
  if (
    legacyInitRes.status === 200 &&
    legacyInitRes.headers.get('mcp-session-id') === null &&
    legacyInitBody?.result?.protocolVersion === '2025-03-26'
  ) {
    pass('7d legacy mcp: initialize', 'stateless, no session');
  } else {
    fail('7d legacy mcp: initialize', `status=${legacyInitRes.status} body=${JSON.stringify(legacyInitBody)}`);
    return finish();
  }

  const legacyToolsRes = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { ...legacyHeaders, 'MCP-Protocol-Version': '2025-03-26' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/list', params: {} }),
  });
  let legacyToolsBody;
  try {
    legacyToolsBody = await readMcpBody(legacyToolsRes);
  } catch (err) {
    fail('7e legacy mcp: tools/list', `status=${legacyToolsRes.status} ${String(err)}`);
    return finish();
  }
  if (
    legacyToolsRes.status === 200 &&
    legacyToolsRes.headers.get('mcp-session-id') === null &&
    hasSmokeTool(legacyToolsBody?.result?.tools)
  ) {
    pass('7e legacy mcp: tools/list', `${legacyToolsBody.result.tools.length} tools incl. ${SMOKE_TOOL}, independent POST`);
  } else {
    fail('7e legacy mcp: tools/list', `status=${legacyToolsRes.status} body=${JSON.stringify(legacyToolsBody)}`);
    return finish();
  }

  // --- 8. POST /token refresh_token -> new pair; replay old refresh -> invalid_grant ---
  const { res: refreshRes, body: refreshBody } = await postToken({
    grant_type: 'refresh_token',
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
  });
  const newAccessToken = refreshBody.access_token;
  const newRefreshToken = refreshBody.refresh_token;
  if (refreshRes.status === 200 && typeof newAccessToken === 'string' && typeof newRefreshToken === 'string') {
    pass('8 token: refresh_token grant', `access_token=${mask(newAccessToken)} refresh_token=${mask(newRefreshToken)}`);
  } else {
    fail('8 token: refresh_token grant', `status=${refreshRes.status} body=${JSON.stringify(refreshBody)}`);
  }

  const { res: replayRefreshRes, body: replayRefreshBody } = await postToken({
    grant_type: 'refresh_token',
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
  });
  if (replayRefreshRes.status === 400 && replayRefreshBody.error === 'invalid_grant') {
    pass('8b token: replayed refresh_token rejected', 'invalid_grant');
  } else {
    fail('8b token: replayed refresh_token rejected', `status=${replayRefreshRes.status} body=${JSON.stringify(replayRefreshBody)}`);
  }

  // --- 9a. replayed authorization code -> invalid_grant ---
  const { res: replayCodeRes, body: replayCodeBody } = await postToken({
    grant_type: 'authorization_code',
    client_id: clientId,
    client_secret: clientSecret,
    code,
    code_verifier: verifier,
    redirect_uri: REDIRECT_URI,
  });
  if (replayCodeRes.status === 400 && replayCodeBody.error === 'invalid_grant') {
    pass('9a token: replayed authorization code rejected', 'invalid_grant');
  } else {
    fail('9a token: replayed authorization code rejected', `status=${replayCodeRes.status} body=${JSON.stringify(replayCodeBody)}`);
  }

  // --- 9b. DCR client + client_credentials -> unauthorized_client ---
  const { res: ccRes, body: ccBody } = await postToken({
    grant_type: 'client_credentials',
    client_id: clientId,
    client_secret: clientSecret,
  });
  if (ccRes.status === 400 && ccBody.error === 'unauthorized_client') {
    pass('9b token: DCR client client_credentials rejected', 'unauthorized_client');
  } else {
    fail('9b token: DCR client client_credentials rejected', `status=${ccRes.status} body=${JSON.stringify(ccBody)}`);
  }

  // --- 9c. code_challenge_method=plain -> 302 error=invalid_request ---
  const plainQuery = new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    code_challenge: verifier,
    code_challenge_method: 'plain',
    scope: 'mcp:tools',
    resource,
    state: STATE,
  });
  const plainRes = await fetch(`${baseUrl}/authorize?${plainQuery.toString()}`, { redirect: 'manual' });
  const plainLocation = plainRes.headers.get('location');
  const plainUrl = plainLocation ? new URL(plainLocation) : null;
  if (plainRes.status === 302 && plainUrl?.searchParams.get('error') === 'invalid_request') {
    pass('9c authorize: code_challenge_method=plain rejected', '302 error=invalid_request');
  } else {
    fail('9c authorize: code_challenge_method=plain rejected', `status=${plainRes.status} location=${plainLocation}`);
  }

  // --- 9d. wrong consent password -> 401 ---
  const wrongPwGetRes = await fetch(`${baseUrl}/authorize?${authorizeQuery.toString()}`);
  const wrongPwHtml = await wrongPwGetRes.text();
  const wrongPwFormTokenMatch = wrongPwHtml.match(/name="form_token" value="([^"]+)"/);
  if (!wrongPwFormTokenMatch) {
    fail('9d authorize: wrong consent password rejected', 'could not scrape a fresh form_token');
  } else {
    const wrongPwBody = new URLSearchParams({
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      scope: 'mcp:tools',
      resource,
      state: STATE,
      form_token: wrongPwFormTokenMatch[1],
      consent_password: `wrong-${consentPassword}`,
    });
    const wrongPwRes = await fetch(`${baseUrl}/authorize`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: wrongPwBody.toString(),
    });
    if (wrongPwRes.status === 401) {
      pass('9d authorize: wrong consent password rejected', '401');
    } else {
      fail('9d authorize: wrong consent password rejected', `status=${wrongPwRes.status}`);
    }
  }

  return finish();
}

function finish() {
  console.log('');
  console.log(failed ? 'oauth-smoke: FAIL' : 'oauth-smoke: PASS');
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error('oauth-smoke: unexpected error', err);
  process.exit(1);
});
