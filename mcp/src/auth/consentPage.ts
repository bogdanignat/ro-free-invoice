const SERVER_NAME = 'rfi-mcp';

export interface ConsentPageParams {
  clientName?: string;
  clientId: string;
  redirectUri: string;
  scope: string;
  formToken: string;
  hidden: Record<string, string>;
  error?: string;
}

/** Escapes the five HTML-significant characters. No allowlist, no exceptions — every interpolated value goes through this. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function redirectHost(redirectUri: string): string {
  try {
    return new URL(redirectUri).host;
  } catch {
    return redirectUri;
  }
}

function renderHiddenInputs(hidden: Record<string, string>): string {
  return Object.entries(hidden)
    .map(([name, value]) => `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`)
    .join('\n    ');
}

/** Server-rendered consent page: no framework, no external assets, no JavaScript. */
export function renderConsentPage(params: ConsentPageParams): string {
  const displayName = escapeHtml(params.clientName || params.clientId);
  const host = escapeHtml(redirectHost(params.redirectUri));
  const scope = escapeHtml(params.scope || 'mcp:tools');
  const hiddenInputs = renderHiddenInputs(params.hidden);
  const formToken = escapeHtml(params.formToken);
  const errorBanner = params.error ? `<div class="error">${escapeHtml(params.error)}</div>` : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Authorize access - ${SERVER_NAME}</title>
<style>
  body { font-family: system-ui, sans-serif; background: #0f1115; color: #e6e6e6; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; }
  .card { background: #1a1d24; border-radius: 12px; padding: 2rem; max-width: 420px; width: 90%; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4); }
  h1 { font-size: 1.1rem; margin: 0 0 0.25rem; }
  p.sub { color: #9aa0aa; margin: 0 0 1.5rem; font-size: 0.9rem; }
  dl { margin: 0 0 1.5rem; font-size: 0.85rem; }
  dt { color: #9aa0aa; }
  dd { margin: 0 0 0.75rem; word-break: break-all; }
  label { display: block; font-size: 0.85rem; margin-bottom: 0.4rem; color: #9aa0aa; }
  input[type="password"] { width: 100%; box-sizing: border-box; padding: 0.6rem; border-radius: 8px; border: 1px solid #333; background: #0f1115; color: #e6e6e6; margin-bottom: 1rem; font-size: 1rem; }
  button { width: 100%; padding: 0.7rem; border: none; border-radius: 8px; background: #4f7cff; color: #fff; font-weight: 600; font-size: 1rem; cursor: pointer; }
  .error { background: #3a1c1c; color: #ffb3b3; padding: 0.6rem 0.8rem; border-radius: 8px; margin-bottom: 1rem; font-size: 0.85rem; }
</style>
</head>
<body>
<div class="card">
  <h1>${SERVER_NAME}</h1>
  <p class="sub">${displayName} wants access</p>
  ${errorBanner}
  <dl>
    <dt>Redirects to</dt>
    <dd>${host}</dd>
    <dt>Scope</dt>
    <dd>${scope}</dd>
  </dl>
  <form method="post" action="/authorize">
    ${hiddenInputs}
    <input type="hidden" name="form_token" value="${formToken}">
    <label for="consent_password">Password</label>
    <input type="password" id="consent_password" name="consent_password" autocomplete="current-password" required>
    <button type="submit">Approve</button>
  </form>
</div>
</body>
</html>
`;
}
