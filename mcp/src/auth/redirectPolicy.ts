import { config } from './config.js';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Redirect URIs pre-approved for the well-known MCP-consuming vendor apps. */
export const VENDOR_REDIRECT_URIS: readonly string[] = [
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
  'https://chatgpt.com/connector_platform_oauth_redirect',
  'https://chatgpt.com/backend-api/aip/connectors/links/oauth/callback',
  'https://vertexaisearch.cloud.google.com/oauth-redirect',
];

function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname);
}

/**
 * Registration-time / retroactive policy gate: is this redirect_uri allowed
 * to be registered (statically or via DCR) at all? Distinct from
 * redirectUriMatches, which checks a specific authorize request against an
 * already-registered URI.
 */
export function isPolicyAllowed(uri: string): boolean {
  // RFC 6749 §3.1.2 forbids a fragment component. Check the raw string —
  // URL's `.hash` getter can't reliably distinguish "no fragment" from
  // "empty fragment after a bare #".
  if (uri.includes('#')) return false;

  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;

  if (isLoopbackHost(parsed.hostname)) return true;

  const allowList = [...VENDOR_REDIRECT_URIS, ...config.extraRedirectUris];
  return allowList.includes(uri);
}

/**
 * Ported from @modelcontextprotocol/sdk server/auth/handlers/authorize.js
 * (RFC 8252 §7.3): loopback redirect URIs relax the port requirement only —
 * scheme, host, path and query must still match exactly. Non-loopback
 * requires an exact string match.
 */
export function redirectUriMatches(requested: string, registered: string): boolean {
  if (requested === registered) return true;

  let req: URL;
  let reg: URL;
  try {
    req = new URL(requested);
    reg = new URL(registered);
  } catch {
    return false;
  }

  if (!isLoopbackHost(req.hostname) || !isLoopbackHost(reg.hostname)) {
    return false;
  }

  return (
    req.protocol === reg.protocol &&
    req.hostname === reg.hostname &&
    req.pathname === reg.pathname &&
    req.search === reg.search
  );
}
