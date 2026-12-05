/** Tab (account and org) order. The order is an array of logins, case-insensitive. */

const key = (id: string) => id.toLowerCase();

/**
 * Arranges tabs in the saved order (`saved`).
 * Tabs missing from the order (e.g. orgs joined later) go after the tab that precedes them in the default order (the order of `tabs`).
 */
export function orderTabs<T extends { id: string }>(
  tabs: readonly T[],
  saved: readonly string[],
): T[] {
  const rank = new Map<string, number>();
  saved.forEach((id, index) => {
    if (!rank.has(key(id))) rank.set(key(id), index);
  });
  const position = (tab: T) => rank.get(key(tab.id));
  const result = tabs
    .filter((tab) => position(tab) !== undefined)
    .sort((a, b) => (position(a) ?? 0) - (position(b) ?? 0));
  tabs.forEach((tab, index) => {
    if (position(tab) !== undefined) return;
    const previous = tabs
      .slice(0, index)
      .reverse()
      .find((p) => result.includes(p));
    result.splice(previous === undefined ? 0 : result.indexOf(previous) + 1, 0, tab);
  });
  return result;
}

/**
 * Order with tab `id` moved before tab `beforeId` (to the end if `beforeId` is `null`).
 * `shown` is the order of the tabs currently shown. Tabs in `saved` that aren't shown now (e.g. when offline and org membership is unknown)
 * are kept at the end so they aren't forgotten.
 */
export function moveTab(
  shown: readonly string[],
  saved: readonly string[],
  id: string,
  beforeId: string | null,
): string[] {
  const rest = shown.filter((s) => s !== id);
  const at = beforeId === null ? rest.length : rest.indexOf(beforeId);
  const moved = shown.includes(id) && id !== beforeId && at >= 0;
  const next = moved ? [...rest.slice(0, at), id, ...rest.slice(at)] : [...shown];
  const known = new Set(next.map(key));
  return [...next, ...saved.filter((s) => !known.has(key(s)))];
}

/** Reads the saved order. Empty (default order) if malformed. */
export function parseTabOrder(json: string | null): string[] {
  if (!json) return [];
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}
