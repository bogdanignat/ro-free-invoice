import { createHash } from 'node:crypto';

// A DCR client id is a JWS carrying names and redirect URIs chosen by whoever registered, and a public client's credential.
// Logs and audit carry only this fingerprint, never the id.
export const clientRefOf = (clientId: string): string => createHash('sha256').update(clientId).digest('hex').slice(0, 16);
