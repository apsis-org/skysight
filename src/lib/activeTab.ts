import type { ItemKind } from "../bindings";

/** The tab (account or org) and kind shown last, restored when the page is reloaded or the app is reopened. */

function parseString(json: string | null): string | null {
  if (!json) return null;
  try {
    const value: unknown = JSON.parse(json);
    return typeof value === "string" && value !== "" ? value : null;
  } catch {
    return null;
  }
}

/** Reads the saved tab (a login). `null` if nothing is saved or it is malformed. */
export function parseActiveTab(json: string | null): string | null {
  return parseString(json);
}

/** Reads the saved kind. Issues if nothing is saved or it is malformed. */
export function parseActiveKind(json: string | null): ItemKind {
  return parseString(json) === "prs" ? "prs" : "issues";
}

/**
 * The tab to show: `requested` (case-insensitive), or the first if it isn't in the list
 * (e.g. org membership changed, or isn't known yet right after launch). `null` if there are no tabs.
 */
export function findActiveTab<T extends { id: string }>(
  tabs: readonly T[],
  requested: string | null,
): T | null {
  const key = requested?.toLowerCase();
  return tabs.find((tab) => tab.id.toLowerCase() === key) ?? tabs[0] ?? null;
}
