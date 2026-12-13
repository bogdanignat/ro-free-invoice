/** Largest tool result sent to the client, measured on the indented JSON the MCP server writes. */
export const MAX_RESULT_CHARS = 150_000;

const size = (value: unknown): number => JSON.stringify(value, null, 2).length;

function bestArrayKey(data: Record<string, unknown>): string | undefined {
  const keys = Object.keys(data).filter((key) => Array.isArray(data[key]));
  return keys.sort((a, b) => size(data[b]) - size(data[a]))[0];
}

/**
 * Keeps a tool result under `max` characters without ever cutting JSON: the longest list is
 * shortened to its first N items and the result says so (`truncated`, `returned`, `received`,
 * `hint`). `received` is the size of the list the app sent (one page), not a grand total.
 * `nextCursor` is dropped from a shortened page: it would skip the removed items.
 */
export function limitResult(data: unknown, max: number = MAX_RESULT_CHARS): unknown {
  if (data === undefined) return data;
  const full = size(data);
  if (full <= max) return data;

  const rooted = Array.isArray(data);
  const base: Record<string, unknown> = rooted ? { items: data } : { ...(data as Record<string, unknown> | null) };
  const key = typeof data === 'object' && data !== null ? (rooted ? 'items' : bestArrayKey(base)) : undefined;
  const hintNarrow = 'Restrânge rezultatul cu filtre (date, q) sau cere o pagină mai mică (limit).';

  if (key !== undefined) {
    const list = base[key] as unknown[];
    delete base.nextCursor;
    const build = (n: number) => ({
      ...base,
      [key]: list.slice(0, n),
      truncated: true,
      returned: n,
      received: list.length,
      hint: `Rezultatul depășea ${max} de caractere; lista „${key}” a fost scurtată. ${hintNarrow} `
        + `Pentru o listă paginată, reia cererea cu limit <= ${Math.max(n, 1)} ca să primești și nextCursor.`,
    });
    let low = 0;
    let high = list.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (size(build(mid)) <= max) low = mid;
      else high = mid - 1;
    }
    if (size(build(low)) <= max) return build(low);
  }
  return {
    truncated: true,
    returned: 0,
    received: 0,
    hint: `Rezultatul (${full} de caractere) depășește ${max} și nu poate fi scurtat fără să fie tăiat JSON-ul. ${hintNarrow}`,
  };
}
