import { createHmac, timingSafeEqual } from 'node:crypto';
import express, { type Request, type Response } from 'express';

import { config, verifyConsentPassword } from '../config.js';
import { getClient, type RegisteredClient } from '../clients.js';
import { issueCode } from '../codeStore.js';
import { deriveKey } from '../keys.js';
import { clientRefOf } from '../../lib/clientRef.js';
import { clip, logger, safeOrigin } from '../logger.js';
import { redirectUriMatches } from '../redirectPolicy.js';
import { renderConsentPage } from '../consentPage.js';

export const authorizeRouter = express.Router();

const SCOPE_VALUE = 'mcp:tools';
const FORM_TOKEN_TTL_SEC = 600;
const FAILURE_DELAY_MS = 300;
const THROTTLE_WINDOW_MS = 15 * 60 * 1000;
const THROTTLE_MAX_FAILURES = 10;

interface AuthorizeParams {
  clientId?: string;
  redirectUri?: string;
  responseType?: string;
  codeChallenge?: string;
  codeChallengeMethod?: string;
  scope?: string;
  resource?: string;
  state?: string;
}

type Phase1Failure =
  | { ok: false; error: 'invalid_client'; description?: string }
  | { ok: false; error: 'invalid_request'; description?: string };

type Phase1Result = { ok: true; client: RegisteredClient; redirectUri: string } | Phase1Failure;

type Phase2Result =
  | { ok: true; scope: string }
  | { ok: false; error: 'unsupported_response_type' | 'invalid_request' | 'invalid_scope' | 'invalid_target'; description?: string };

interface Resolved {
  client: RegisteredClient;
  redirectUri: string;
  scope: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readField(source: unknown, field: string): string | undefined {
  if (!isRecord(source)) return undefined;
  const value = source[field];
  return typeof value === 'string' ? value : undefined;
}

function extractParams(source: unknown): AuthorizeParams {
  return {
    clientId: readField(source, 'client_id'),
    redirectUri: readField(source, 'redirect_uri'),
    responseType: readField(source, 'response_type'),
    codeChallenge: readField(source, 'code_challenge'),
    codeChallengeMethod: readField(source, 'code_challenge_method'),
    scope: readField(source, 'scope'),
    resource: readField(source, 'resource'),
    state: readField(source, 'state'),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Strict scheme://host[:port] shape — no path, no query, no CR/LF, nothing
// `new URL(...).origin` wouldn't already produce. Defense in depth: a header
// value built from a URL-derived string is exactly the kind of thing that
// must never reach res.setHeader unchecked.
const STRICT_ORIGIN_RE = /^https?:\/\/(\[[0-9a-fA-F:]+\]|[a-zA-Z0-9.-]+)(:[0-9]+)?$/;

/**
 * form-action must carry the exact origin of the resolved (already phase-1
 * validated) redirect_uri, or `'self'` breaks the final leg of every OAuth
 * connector. Chrome enforces `form-action` against the *original* form
 * action ('/authorize') even when the eventual response is a 302 that
 * resulted from that form submission — so with `'self'` alone the consent
 * POST itself is allowed, but the redirect handing control back to
 * claude.ai (or the loopback callback) gets blocked and the flow dies
 * silently. `redirectUri` must be the value returned by
 * `resolveClientAndRedirect` (phase 1: checked against the client's
 * registered URIs) — never an unvalidated request param.
 */
function cspFormActionOrigin(redirectUri: string): string | null {
  let origin: string;
  try {
    origin = new URL(redirectUri).origin;
  } catch {
    return null;
  }
  return STRICT_ORIGIN_RE.test(origin) ? origin : null;
}

function consentPageCsp(redirectUri: string): string {
  const extraOrigin = cspFormActionOrigin(redirectUri);
  const formAction = extraOrigin ? `'self' ${extraOrigin}` : `'self'`;
  return `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction}; frame-ancestors 'none'`;
}

/** Phase 1 (RFC 6749 §4.1.2.1 pre-redirect): client_id / redirect_uri resolution. Never redirects — the target isn't trusted yet. */
async function resolveClientAndRedirect(params: AuthorizeParams): Promise<Phase1Result> {
  if (!params.clientId) {
    return { ok: false, error: 'invalid_client' };
  }

  const client = await getClient(params.clientId);
  if (!client) {
    return { ok: false, error: 'invalid_client' };
  }

  if (params.redirectUri !== undefined) {
    const requested = params.redirectUri;
    const matches = client.redirectUris.some((registered) => redirectUriMatches(requested, registered));
    if (!matches) {
      return { ok: false, error: 'invalid_request', description: 'Unregistered redirect_uri' };
    }
    return { ok: true, client, redirectUri: requested };
  }

  if (client.redirectUris.length === 1) {
    return { ok: true, client, redirectUri: client.redirectUris[0] };
  }

  return { ok: false, error: 'invalid_request', description: 'redirect_uri must be specified when client has multiple registered URIs' };
}

/** Phase 2 (RFC 6749 §4.1.2.1 post-redirect): everything else. Failures redirect back with `error`. */
function validateAuthorizationParams(params: AuthorizeParams): Phase2Result {
  if (params.responseType !== 'code') {
    return { ok: false, error: 'unsupported_response_type' };
  }

  if (!params.codeChallenge || params.codeChallengeMethod !== 'S256') {
    return { ok: false, error: 'invalid_request', description: 'code_challenge with code_challenge_method=S256 is required' };
  }

  const scope = params.scope ?? '';
  if (scope !== '' && !scope.split(' ').includes(SCOPE_VALUE)) {
    return { ok: false, error: 'invalid_scope' };
  }

  if (params.resource !== undefined) {
    const normalized = params.resource.replace(/\/$/, '');
    if (normalized !== config.resource && normalized !== config.issuer) {
      return { ok: false, error: 'invalid_target' };
    }
  }

  return { ok: true, scope };
}

function redirectWithError(
  res: Response,
  redirectUri: string,
  error: string,
  description: string | undefined,
  state: string | undefined,
): void {
  const url = new URL(redirectUri);
  url.searchParams.set('error', error);
  if (description) url.searchParams.set('error_description', description);
  if (state !== undefined) url.searchParams.set('state', state);
  res.redirect(302, url.toString());
}

/** Runs phase 1 + phase 2, writing the appropriate direct/redirect error response on failure. Returns null when it already responded. */
async function resolveAuthorizeRequest(res: Response, params: AuthorizeParams): Promise<Resolved | null> {
  const phase1 = await resolveClientAndRedirect(params);
  if (!phase1.ok) {
    if (phase1.error === 'invalid_request' && params.redirectUri) {
      logger.warn('authorize_redirect_rejected', { ...(params.clientId && { clientRef: clientRefOf(params.clientId) }), origin: safeOrigin(params.redirectUri) });
    }
    res.status(400).json(phase1.description ? { error: phase1.error, error_description: phase1.description } : { error: phase1.error });
    return null;
  }

  const phase2 = validateAuthorizationParams(params);
  if (!phase2.ok) {
    redirectWithError(res, phase1.redirectUri, phase2.error, phase2.description, params.state);
    return null;
  }

  return { client: phase1.client, redirectUri: phase1.redirectUri, scope: phase2.scope };
}

function buildHiddenFields(client: RegisteredClient, redirectUri: string, params: AuthorizeParams, scope: string): Record<string, string> {
  const hidden: Record<string, string> = {
    client_id: client.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    code_challenge: params.codeChallenge ?? '',
    code_challenge_method: 'S256',
    scope,
  };
  if (params.resource !== undefined) hidden.resource = params.resource;
  if (params.state !== undefined) hidden.state = params.state;
  return hidden;
}

function formTokenMac(clientId: string, redirectUri: string, codeChallenge: string, state: string | undefined, scope: string, exp: number): string {
  const payload = JSON.stringify([clientId, redirectUri, codeChallenge, state ?? '', scope, exp]);
  return createHmac('sha256', deriveKey('consent-form')).update(payload).digest('base64url');
}

function buildFormToken(clientId: string, redirectUri: string, codeChallenge: string, state: string | undefined, scope: string): string {
  const exp = Math.floor(Date.now() / 1000) + FORM_TOKEN_TTL_SEC;
  return `${exp}.${formTokenMac(clientId, redirectUri, codeChallenge, state, scope, exp)}`;
}

function verifyFormToken(
  formToken: string | undefined,
  clientId: string,
  redirectUri: string,
  codeChallenge: string,
  state: string | undefined,
  scope: string,
): boolean {
  if (!formToken) return false;
  const dotIndex = formToken.indexOf('.');
  if (dotIndex <= 0) return false;

  const exp = Number(formToken.slice(0, dotIndex));
  if (!Number.isFinite(exp) || exp <= Math.floor(Date.now() / 1000)) return false;

  const expected = Buffer.from(formTokenMac(clientId, redirectUri, codeChallenge, state, scope, exp));
  const supplied = Buffer.from(formToken.slice(dotIndex + 1));
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

function sendConsentPage(res: Response, status: number, client: RegisteredClient, redirectUri: string, params: AuthorizeParams, scope: string, error?: string): void {
  const hidden = buildHiddenFields(client, redirectUri, params, scope);
  const formToken = buildFormToken(client.clientId, redirectUri, params.codeChallenge ?? '', params.state, scope);
  const html = renderConsentPage({
    clientName: client.clientName,
    clientId: client.clientId,
    redirectUri,
    scope,
    formToken,
    hidden,
    error,
  });

  res.status(status);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', consentPageCsp(redirectUri));
  res.type('html').send(html);
}

// In-process only, per instance — matches codeStore's single-instance assumption.
const failureThrottle = new Map<string, { count: number; resetAt: number }>();
const THROTTLE_MAX_ENTRIES = 1000;

function sweepExpiredThrottleEntries(): void {
  const now = Date.now();
  for (const [ip, entry] of failureThrottle) {
    if (entry.resetAt <= now) failureThrottle.delete(ip);
  }
}

function enforceThrottleCap(): void {
  // Map preserves insertion order, so the first key is the oldest entry —
  // same pattern as codeStore.ts's enforceCap(). Expired entries are already
  // gone by the time this runs (sweepExpiredThrottleEntries ran first), so
  // what's left here is all still-live throttle state.
  //
  // Could an attacker evict a live victim entry to unthrottle it early? Only
  // by first getting THROTTLE_MAX_ENTRIES-1 *other* distinct source IPs to
  // fail a consent POST (the victim's entry has to be the oldest survivor).
  // That's a botnet the size of the cap itself operating inside the 15-minute
  // window — and an attacker who already controls that many source IPs gains
  // nothing by evicting: they could instead just spend those same IPs on 10
  // direct attempts each (THROTTLE_MAX_FAILURES per IP), which is strictly
  // more attempts than the single retry an eviction buys back. So eviction
  // never becomes a cheaper path to guessing the password than brute-forcing
  // with the IPs the attacker would already need to control to trigger it.
  while (failureThrottle.size >= THROTTLE_MAX_ENTRIES) {
    const oldestKey = failureThrottle.keys().next().value;
    if (oldestKey === undefined) break;
    failureThrottle.delete(oldestKey);
  }
}

function isThrottled(ip: string): boolean {
  const entry = failureThrottle.get(ip);
  if (!entry) return false;
  if (Date.now() > entry.resetAt) {
    failureThrottle.delete(ip);
    return false;
  }
  return entry.count >= THROTTLE_MAX_FAILURES;
}

function recordFailure(ip: string): void {
  sweepExpiredThrottleEntries();
  enforceThrottleCap();

  const now = Date.now();
  const entry = failureThrottle.get(ip);
  if (!entry || now > entry.resetAt) {
    failureThrottle.set(ip, { count: 1, resetAt: now + THROTTLE_WINDOW_MS });
    return;
  }
  entry.count += 1;
}

/** Test-only introspection of the throttle map's bound. Never read from the request path. */
export function __failureThrottleSizeForTests(): number {
  return failureThrottle.size;
}

authorizeRouter.get('/authorize', async (req: Request, res: Response) => {
  const params = extractParams(req.query);
  const resolved = await resolveAuthorizeRequest(res, params);
  if (!resolved) return;

  sendConsentPage(res, 200, resolved.client, resolved.redirectUri, params, resolved.scope);
});

authorizeRouter.post('/authorize', express.urlencoded({ extended: false, limit: '10kb' }), async (req: Request, res: Response) => {
  const params = extractParams(req.body);
  const resolved = await resolveAuthorizeRequest(res, params);
  if (!resolved) return;

  const codeChallenge = params.codeChallenge ?? '';
  const formTokenValue = readField(req.body, 'form_token');
  if (!verifyFormToken(formTokenValue, resolved.client.clientId, resolved.redirectUri, codeChallenge, params.state, resolved.scope)) {
    res.status(400).json({ error: 'invalid_request' });
    return;
  }

  const ip = req.ip ?? 'unknown';
  if (isThrottled(ip)) {
    res.status(429).json({ error: 'too_many_requests' });
    return;
  }

  const consentPassword = readField(req.body, 'consent_password') ?? '';
  if (!verifyConsentPassword(consentPassword)) {
    recordFailure(ip);
    logger.warn('consent_denied', { clientRef: clientRefOf(resolved.client.clientId), ip: clip(ip) });
    await sleep(FAILURE_DELAY_MS);
    sendConsentPage(res, 401, resolved.client, resolved.redirectUri, params, resolved.scope, 'Incorrect password. Please try again.');
    return;
  }

  const code = issueCode({
    clientId: resolved.client.clientId,
    redirectUri: resolved.redirectUri,
    codeChallenge,
    scope: resolved.scope,
    resource: params.resource,
    expiresAt: Date.now() + config.codeTtlSec * 1000,
  });

  logger.info('authorize_granted', { clientRef: clientRefOf(resolved.client.clientId) });

  const redirectUrl = new URL(resolved.redirectUri);
  redirectUrl.searchParams.set('code', code);
  if (params.state !== undefined) redirectUrl.searchParams.set('state', params.state);
  redirectUrl.searchParams.set('iss', config.issuer);
  res.redirect(302, redirectUrl.toString());
});
