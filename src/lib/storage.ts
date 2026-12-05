/**
 * Reads and writes the WebView's localStorage (only display settings such as column settings and tab order are stored).
 * Never throws when storage is unavailable (e.g. in private mode), so the change still applies to the current view.
 */
export function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Saves as JSON. Even if saving fails, the change still applies to the current view. */
export function writeStorage(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Even if saving fails, the change still applies to the current view.
  }
}
