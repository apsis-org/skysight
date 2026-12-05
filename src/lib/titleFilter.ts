/**
 * Whether a row matches the title filter (`/` key).
 * Matches if it contains every whitespace-separated term. Case-insensitive. Writing `#123` searches by number too.
 * Numbers match by prefix (so you can filter while typing digits: `#40` matches #40, #401, #405, and so on).
 */
export function matchesTitle(item: { title: string; number: number }, query: string): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const title = item.title.toLowerCase();
  return words.every((word) =>
    /^#\d+$/.test(word) ? `#${item.number}`.startsWith(word) : title.includes(word),
  );
}

/** The digits of the first `#number` term in the query. `null` if not searching by number. */
export function numberQuery(query: string): string | null {
  const word = query
    .trim()
    .split(/\s+/)
    .find((w) => /^#\d+$/.test(w));
  return word ? word.slice(1) : null;
}

/**
 * Order when searching by number: fewer digits first, then smaller numbers within the same digit count.
 * Numbers filter by prefix, so a row whose number exactly matches what was typed comes first (`#3` gives #3 → #30–#39 → #300…).
 * Rows with the same number (same number in different repositories) keep their original order.
 */
export function sortByNumber<T extends { number: number }>(items: readonly T[]): T[] {
  const digits = (n: number) => String(n).length;
  return [...items].sort((a, b) => digits(a.number) - digits(b.number) || a.number - b.number);
}
