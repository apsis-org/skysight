/** Default sidebar width (px). */
export const DEFAULT_SIDEBAR_WIDTH = 240;
/** Minimum sidebar width (px). */
export const MIN_SIDEBAR_WIDTH = 160;
/**
 * Padding added to the maximum width (px). At the exact width where names and counts just stop overlapping, the longest
 * name's row looks cramped, so leave a gap.
 */
export const SIDEBAR_FIT_SPACE = 24;

/** Computes the maximum width from the measured width at which no name overlaps its count. */
export function fitSidebarWidth(measured: number): number {
  return Math.ceil(measured + SIDEBAR_FIT_SPACE);
}

/**
 * Clamps the sidebar width between the minimum and `max` and rounds it to an integer.
 * `max` is the measured width at which every repository name and count is visible without overlap; `null` if not measured yet.
 */
export function clampSidebarWidth(width: number, max: number | null): number {
  const upper = max === null ? Number.POSITIVE_INFINITY : Math.max(MIN_SIDEBAR_WIDTH, max);
  const value = Number.isFinite(width) ? width : DEFAULT_SIDEBAR_WIDTH;
  return Math.round(Math.min(upper, Math.max(MIN_SIDEBAR_WIDTH, value)));
}

/** Reads the saved sidebar width. `null` (use the default width) if missing or malformed. */
export function parseSidebarWidth(json: string | null): number | null {
  if (!json) return null;
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return clampSidebarWidth(value, null);
}
