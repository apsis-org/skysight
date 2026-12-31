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

/**
 * Storage key for a tab (owner). Lowercase, since the owner is spelled as in the config file until GitHub's spelling is known.
 */
function ownerKey(key: string, owner: string): string {
  return `${key}:${owner.toLowerCase()}`;
}

/** Reads a value saved per tab (owner). Values saved before keys were lowercase are found whatever the case of their owner. */
export function readOwnerStorage(key: string, owner: string): string | null {
  const wanted = ownerKey(key, owner);
  const saved = readStorage(wanted) ?? readStorage(`${key}:${owner}`);
  if (saved !== null) return saved;
  try {
    const older = Object.keys(window.localStorage).find(
      (name) => name.startsWith(`${key}:`) && name.toLowerCase() === wanted.toLowerCase(),
    );
    return older === undefined ? null : readStorage(older);
  } catch {
    return null;
  }
}

/** Saves a value per tab (owner), read back with `readOwnerStorage`. */
export function writeOwnerStorage(key: string, owner: string, value: unknown) {
  writeStorage(ownerKey(key, owner), value);
}

/** Saves as JSON. Even if saving fails, the change still applies to the current view. */
export function writeStorage(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Even if saving fails, the change still applies to the current view.
  }
}
