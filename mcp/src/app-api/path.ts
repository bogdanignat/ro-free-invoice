/** Encodes one path parameter; refuses anything that could change the route. */
export function pathSegment(value: unknown): string {
  if (typeof value !== 'string' || value === '' || value === '.' || value === '..') {
    throw new Error('Parametru de cale invalid');
  }
  if (/[/\\\u0000-\u001f]/.test(value) || value.includes('..')) {
    throw new Error('Parametru de cale invalid');
  }
  return encodeURIComponent(value);
}

/** Tagged template: apiPath`/api/customers/${id}` encodes every interpolated value. */
export function apiPath(strings: TemplateStringsArray, ...values: unknown[]): string {
  return strings.reduce((path, part, index) => path + part + (index < values.length ? pathSegment(values[index]) : ''), '');
}

export type QueryValue = string | number | boolean;

/** Builds a query string from primitive values only; undefined entries are skipped. */
export function buildQuery(params: Record<string, QueryValue | undefined> = {}): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    const valid = typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));
    if (!valid) throw new Error('Parametru de query invalid');
    search.set(key, String(value));
  }
  const text = search.toString();
  return text === '' ? '' : `?${text}`;
}
