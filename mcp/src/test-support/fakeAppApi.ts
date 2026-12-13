import type { AppApi, ExtraHeaders } from '../app-api/client.js';

/**
 * In-memory AppApi: answers `get` from a path -> value map and records every call.
 * A value that is an Error is thrown, as the real client throws an AppApiError.
 */
export class FakeAppApi implements AppApi {
  public readonly calls: Array<{ method: string; path: string; body?: unknown; query?: unknown; headers?: ExtraHeaders }> = [];

  constructor(private readonly responses: Record<string, unknown> = {}) {}

  async get<T>(path: string, query?: unknown): Promise<T> { return this.answer('GET', path, undefined, query); }
  async post<T>(path: string, body: unknown, headers?: ExtraHeaders): Promise<T> { return this.answer('POST', path, body, undefined, headers); }
  async put<T>(path: string, body: unknown): Promise<T> { return this.answer('PUT', path, body); }
  async patch<T>(path: string, body: unknown): Promise<T> { return this.answer('PATCH', path, body); }
  async delete<T>(path: string): Promise<T> { return this.answer('DELETE', path); }

  private answer<T>(method: string, path: string, body?: unknown, query?: unknown, headers?: ExtraHeaders): T {
    this.calls.push({ method, path, body, ...(query === undefined ? {} : { query }), ...(headers === undefined ? {} : { headers }) });
    const response = this.responses[path];
    if (response instanceof Error) throw response;
    return response as T;
  }
}
