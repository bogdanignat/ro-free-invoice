import { config } from './config.js';
import { OAUTH_SCOPE } from './tokens.js';

const authorizationEndpoint = new URL('/authorize', config.issuer).toString();
const tokenEndpoint = new URL('/token', config.issuer).toString();
const registrationEndpoint = new URL('/register', config.issuer).toString();

export const authorizationServerMetadata = {
  issuer: config.issuer,
  authorization_endpoint: authorizationEndpoint,
  token_endpoint: tokenEndpoint,
  registration_endpoint: registrationEndpoint,
  response_types_supported: ['code'],
  grant_types_supported: ['authorization_code', 'refresh_token', 'client_credentials'],
  code_challenge_methods_supported: ['S256'],
  // No `id_token` here and no jwks_uri below — tokens are HS256/symmetric and
  // opaque to clients, we advertise no OIDC capability. This document is also
  // served at /.well-known/openid-configuration (see discovery.ts) because
  // ChatGPT probes that alias as a fallback and reportedly skips the RFC 9728
  // hop entirely; serving the identical OAuth document there is harmless
  // precisely because it claims no OIDC features.
  token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post', 'none'],
  scopes_supported: [OAUTH_SCOPE],
  authorization_response_iss_parameter_supported: true,
  // No revocation_endpoint: refresh tokens are opaque, persisted families
  // (see refreshTokens.ts) revoked only through the `oauth:revoke` CLI — do
  // not advertise a capability we do not serve.
};

export const protectedResourceMetadata = {
  resource: config.resource,
  authorization_servers: [config.issuer],
  scopes_supported: [OAUTH_SCOPE],
  bearer_methods_supported: ['header'],
  resource_name: 'RO Free Invoice MCP',
};

export const mcpResourceMetadata = {
  resource: config.resource,
  authorization_servers: [config.issuer],
  scopes_supported: [OAUTH_SCOPE],
  bearer_methods_supported: ['header'],
  resource_name: 'RO Free Invoice MCP StreamableHTTP endpoint',
};
