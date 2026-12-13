import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';

import { buildQuery, type QueryValue } from './path.js';

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;
const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Query = Record<string, QueryValue | undefined>;

/** The only extra headers a tool may send; the key is printable ASCII, as the app requires. */
export interface ExtraHeaders { 'Idempotency-Key'?: string }
const IDEMPOTENCY_KEY = /^[\x21-\x7e]{1,255}$/;

function checkedHeaders(extra: ExtraHeaders = {}): Record<string, string> {
  const checked: Record<string, string> = {};
  for (const [name, value] of Object.entries(extra)) {
    if (name !== 'Idempotency-Key' || typeof value !== 'string' || !IDEMPOTENCY_KEY.test(value)) throw new Error('Header invalid');
    checked[name] = value;
  }
  return checked;
}

/** The only way tools reach the app. Paths are built with `apiPath`. */
export interface AppApi {
  get<T = unknown>(path: string, query?: Query): Promise<T>;
  post<T = unknown>(path: string, body: unknown, headers?: ExtraHeaders): Promise<T>;
  put<T = unknown>(path: string, body: unknown): Promise<T>;
  patch<T = unknown>(path: string, body: unknown): Promise<T>;
  delete<T = unknown>(path: string): Promise<T>;
}

/** Message is safe to show to the MCP client: status and a short code, nothing else. */
export class AppApiError extends Error {
  constructor(public readonly status: number, public readonly code?: string) {
    super(`Aplicația a refuzat cererea: ${status}${code ? ` ${code}` : ''}`);
  }
}

export interface AppApiClientOptions {
  baseUrl: string;
  /** `APP_PUBLIC_ORIGIN`: the app pins Host, forwarded headers and Origin to it. */
  publicOrigin: string;
  token: string;
  timeoutMs?: number;
  maxResponseBytes?: number;
  maxBodyBytes?: number;
}

/** The app answers `{ "error": "<code>" }`; anything else is dropped. */
function shortCode(raw: string): string | undefined {
  try {
    const code = (JSON.parse(raw) as { error?: unknown }).error;
    return typeof code === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(code) ? code : undefined;
  } catch {
    return undefined;
  }
}

export class AppApiClient implements AppApi {
  private readonly base: URL;
  private readonly publicUrl: URL;
  private readonly token: string;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;
  private readonly maxBodyBytes: number;

  constructor(options: AppApiClientOptions) {
    this.base = new URL(options.baseUrl);
    this.publicUrl = new URL(options.publicOrigin);
    this.token = options.token;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    this.maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  }

  get<T>(path: string, query?: Query): Promise<T> { return this.request<T>('GET', path, undefined, query); }
  post<T>(path: string, body: unknown, headers?: ExtraHeaders): Promise<T> { return this.request<T>('POST', path, body, undefined, headers); }
  put<T>(path: string, body: unknown): Promise<T> { return this.request<T>('PUT', path, body); }
  patch<T>(path: string, body: unknown): Promise<T> { return this.request<T>('PATCH', path, body); }
  delete<T>(path: string): Promise<T> { return this.request<T>('DELETE', path); }

  private url(path: string, query?: Query): URL {
    if (!path.startsWith('/api/') || path.includes('//') || path.includes('..') || /[?#\\]/.test(path)) {
      throw new Error('Cale API invalidă');
    }
    const url = new URL(`${path}${buildQuery(query)}`, this.base);
    if (url.origin !== this.base.origin) throw new Error('Cale API invalidă');
    return url;
  }

  private headers(method: Method, hasBody: boolean, extra: Record<string, string>): Record<string, string> {
    const headers: Record<string, string> = {
      ...extra,
      Authorization: `Bearer ${this.token}`,
      Accept: 'application/json',
      Host: this.publicUrl.host,
      'X-Forwarded-Host': this.publicUrl.host,
      'X-Forwarded-Proto': this.publicUrl.protocol.slice(0, -1),
    };
    if (UNSAFE_METHODS.has(method)) headers.Origin = this.publicUrl.origin;
    if (hasBody) headers['Content-Type'] = 'application/json';
    return headers;
  }

  // node:http, not fetch: fetch (undici) silently drops the Host header the app pins.
  private send(method: Method, url: URL, payload: string | undefined, signal: AbortSignal, extra: Record<string, string>): Promise<IncomingMessage> {
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    return new Promise((resolve, reject) => {
      const req = send(url, { method, headers: this.headers(method, payload !== undefined, extra), signal }, resolve);
      req.on('error', reject);
      req.end(payload);
    });
  }

  private async request<T>(method: Method, path: string, body?: unknown, query?: Query, extra?: ExtraHeaders): Promise<T> {
    const url = this.url(path, query);
    const extraHeaders = checkedHeaders(extra);
    const payload = body === undefined ? undefined : JSON.stringify(body);
    if (payload !== undefined && Buffer.byteLength(payload) > this.maxBodyBytes) {
      throw new Error('Cererea depășește dimensiunea maximă');
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.send(method, url, payload, controller.signal, extraHeaders);
      const status = response.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        response.destroy();
        throw new AppApiError(status, 'redirect_refused');
      }
      const text = await this.readLimited(response, status);
      if (status < 200 || status >= 300) throw new AppApiError(status, shortCode(text));
      if (status === 204 || text === '') return undefined as T;
      try {
        return JSON.parse(text) as T;
      } catch {
        throw new AppApiError(status, 'invalid_response');
      }
    } catch (error) {
      if (error instanceof AppApiError) throw error;
      if (controller.signal.aborted) throw new AppApiError(504, 'timeout');
      throw new AppApiError(0, 'request_failed');
    } finally {
      clearTimeout(timeout);
    }
  }

  /** Reads in streaming and stops at the limit instead of buffering then truncating. */
  private async readLimited(response: IncomingMessage, status: number): Promise<string> {
    if (Number(response.headers['content-length']) > this.maxResponseBytes) {
      response.destroy();
      throw new AppApiError(status, 'response_too_large');
    }
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of response as AsyncIterable<Buffer>) {
      total += chunk.byteLength;
      if (total > this.maxResponseBytes) {
        response.destroy();
        throw new AppApiError(status, 'response_too_large');
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
  }
}
