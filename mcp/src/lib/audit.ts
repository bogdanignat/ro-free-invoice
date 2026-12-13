import { randomUUID } from 'node:crypto';

import { AppApiError } from '../app-api/client.js';
import { logger } from '../auth/logger.js';
import { clientRefOf } from './clientRef.js';

export type AuditOutcome = 'attempt' | 'success' | 'failure' | 'uncertain';

/** Only ids of the app's resources; a value that does not look like one is dropped, never logged. */
export type AuditIds = Partial<Record<'draftId' | 'lineId' | 'customerId' | 'productPresetId' | 'proformaId' | 'invoiceId', string | undefined>>;

const SAFE_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

/** The answer may have been lost after the app acted: network, timeout or any 5xx (an error after the commit, a proxy). */
export function isUncertain(error: unknown): boolean {
  return error instanceof AppApiError && (error.status === 0 || error.status >= 500);
}

/** The app answered 2xx, so the write is done, but the answer could not be read (`invalid_response`, `response_too_large`). */
export function isUnreadableSuccess(error: unknown): boolean {
  return error instanceof AppApiError && error.status >= 200 && error.status < 300;
}

/** One JSON line per step of a write, tied by `correlationId`. No bodies, names, fiscal ids, headers or keys. */
export function startAudit(tool: string, clientId?: string) {
  const correlationId = randomUUID();
  const clientRef = clientId === undefined ? undefined : clientRefOf(clientId);
  return (outcome: AuditOutcome, ids: AuditIds = {}, error?: unknown): void => {
    const known = Object.fromEntries(Object.entries(ids).filter(([, value]) => typeof value === 'string' && SAFE_ID.test(value)));
    logger.info('audit', {
      event: 'audit',
      tool,
      outcome,
      correlationId,
      ...(clientRef !== undefined && { clientRef }),
      ...known,
      ...(error instanceof AppApiError && { status: error.status, ...(error.code !== undefined && { code: error.code }) }),
      at: new Date().toISOString(),
    });
  };
}
