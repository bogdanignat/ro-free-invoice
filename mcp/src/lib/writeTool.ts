import type { z } from 'zod';

import { AppApiError, type AppApi } from '../app-api/client.js';
import { pathSegment } from '../app-api/path.js';
import { isUncertain, isUnreadableSuccess, startAudit, type AuditIds } from './audit.js';
import { limitResult } from './limitResult.js';
import type { ToolDef } from './toolDef.js';

type Schema = z.ZodObject<z.ZodRawShape, z.core.$strict>;
type Input = Record<string, unknown>;

const pathKeysOf = (path: string): string[] => [...path.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);

/** The path comes only from the fixed route template; every parameter goes through `pathSegment`. */
const buildPath = (path: string, input: Input): string => path.replace(/\{(\w+)\}/g, (_, key: string) => pathSegment(input[key]));

/** Id of the created or issued document, for the audit; `undefined` when the answer has none. */
export const resultId = (result: unknown): string | undefined => (result as { id?: string } | undefined)?.id;

/** Shown to the client as is: the result of the write is unknown, so the message says what to do. */
export class UncertainWriteError extends AppApiError {
  constructor(cause: AppApiError, advice: string) {
    super(cause.status, cause.code);
    this.message = `Rezultat incert (${cause.status}${cause.code ? ` ${cause.code}` : ''}): operația poate fi deja făcută. ${advice}`;
  }
}

interface ToolText { name: string; title: string; description: string; path: string; schema: Schema }

export interface WriteToolSpec extends ToolText {
  method: 'POST' | 'PUT' | 'DELETE';
  /** Never read-only; `destructiveHint` says whether it overwrites or removes data. */
  annotations: { destructiveHint: boolean; idempotentHint?: boolean };
  /** Tool that shows the state after an uncertain or unreadable result. */
  verifyWith: string;
  /** Ids of the resources for the audit, from the input and, after success, from the answer. */
  ids: (input: Input, result?: unknown) => AuditIds;
}

/** A tool that writes: validates first, builds the path from the template, audits every step, never retries. */
export function writeTool(spec: WriteToolSpec): ToolDef {
  const pathKeys = pathKeysOf(spec.path);
  const sameKey = 'idempotencyKey' in spec.schema.shape;
  const advice = sameKey
    ? 'Repetă cererea cu aceeași idempotencyKey (nu genera alta): aplicația nu creează a doua oară.'
    : `Verifică starea cu ${spec.verifyWith} înainte să repeți.`;

  const send = (api: AppApi, path: string, input: Input): Promise<unknown> => {
    const { idempotencyKey, ...rest } = input;
    const body = Object.fromEntries(Object.entries(rest).filter(([key]) => !pathKeys.includes(key)));
    if (spec.method === 'DELETE') return api.delete(path);
    if (spec.method === 'PUT') return api.put(path, body);
    return api.post(path, body, typeof idempotencyKey === 'string' ? { 'Idempotency-Key': idempotencyKey } : undefined);
  };

  return {
    name: spec.name,
    title: spec.title,
    description: spec.description,
    schema: spec.schema,
    annotations: { readOnlyHint: false, ...spec.annotations },
    route: { method: spec.method, path: spec.path },
    call: async (args, api, context) => {
      const input = spec.schema.parse(args) as Input;
      const path = buildPath(spec.path, input);
      const audit = startAudit(spec.name, context?.clientId);
      audit('attempt', spec.ids(input));
      let result: unknown;
      try {
        result = await send(api, path, input);
      } catch (error) {
        if (isUnreadableSuccess(error)) {
          audit('success', spec.ids(input), error);
          return { done: true, message: `Operația s-a efectuat, dar răspunsul aplicației nu poate fi afișat (${(error as AppApiError).code}). Verifică rezultatul cu ${spec.verifyWith}; nu repeta.` };
        }
        const uncertain = isUncertain(error);
        audit(uncertain ? 'uncertain' : 'failure', spec.ids(input), error);
        throw uncertain ? new UncertainWriteError(error as AppApiError, advice) : error;
      }
      audit('success', spec.ids(input, result));
      return limitResult(result);
    },
  };
}
