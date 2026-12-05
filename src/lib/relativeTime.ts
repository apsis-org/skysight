const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Formats an update time as a short relative value (e.g. `10m`, `3h`, `5d`). 30+ days ago becomes a date (`26.01.02`).
 * To keep the column narrow, dates use a 2-digit year separated by "." (the font is monospace, so the separator doesn't change the width).
 * Dates use the local time of the Mac showing them.
 */
export function relativeTime(iso: string, now: Date): string {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return "";
  const seconds = Math.max(0, Math.floor((now.getTime() - then.getTime()) / 1000));

  if (seconds < MINUTE) return "now";
  if (seconds < HOUR) return `${Math.floor(seconds / MINUTE)}m`;
  if (seconds < DAY) return `${Math.floor(seconds / HOUR)}h`;
  if (seconds < 30 * DAY) return `${Math.floor(seconds / DAY)}d`;

  const y = String(then.getFullYear() % 100).padStart(2, "0");
  const m = String(then.getMonth() + 1).padStart(2, "0");
  const d = String(then.getDate()).padStart(2, "0");
  return `${y}.${m}.${d}`;
}

/**
 * Relative time for use in a sentence (e.g. `3h ago`, `just now`, `on 26.01.02`). Used for "opened 3h ago" in the detail panel.
 */
export function relativeAgo(iso: string, now: Date): string {
  const short = relativeTime(iso, now);
  if (short === "") return "";
  if (short === "now") return "just now";
  return /^\d+[mhd]$/.test(short) ? `${short} ago` : `on ${short}`;
}
