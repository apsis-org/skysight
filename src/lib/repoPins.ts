/** Pinned repositories. The pins are an array of `owner/name` in the order they were pinned, case-insensitive. */

const key = (fullName: string) => fullName.toLowerCase();

/** Reads the saved pins. Empty (nothing pinned) if missing or malformed. */
export function parseRepoPins(json: string | null): string[] {
  if (!json) return [];
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Pins with `fullName` removed if pinned, or added at the end if not.
 * Every other pin is kept, including those of repositories that aren't shown now (no open items).
 */
export function toggleRepoPin(pins: readonly string[], fullName: string): string[] {
  const rest = pins.filter((pin) => key(pin) !== key(fullName));
  return rest.length < pins.length ? rest : [...pins, fullName];
}
