/** Keyboard actions. */
export type KeyAction =
  | { kind: "move"; delta: 1 | -1 }
  | { kind: "openDetail" }
  | { kind: "openInBrowser" }
  | { kind: "dismiss" }
  | { kind: "setItemKind"; itemKind: "issues" | "prs" }
  | { kind: "focusSidebar" }
  | { kind: "stepSection"; delta: 1 | -1 }
  | { kind: "refresh" }
  | { kind: "newIssue" }
  | { kind: "search" }
  | { kind: "clearSearch" }
  | { kind: "searchNumber"; digit: string };

/** The parts of a key press used to decide its action. */
export type KeyInput = {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  /** Whether an IME composition (e.g. Japanese input) is in progress. Keys pressed during composition are not treated as actions. */
  isComposing: boolean;
};

/**
 * Maps a pressed key to an action. Returns `null` if nothing is bound.
 * Keys combined with ⌘, Ctrl, or Option are ignored and left to the OS and app's standard shortcuts.
 */
export function keyToAction(input: KeyInput): KeyAction | null {
  if (input.metaKey || input.ctrlKey || input.altKey || input.isComposing) return null;

  switch (input.key) {
    case "j":
    case "ArrowDown":
      return { kind: "move", delta: 1 };
    case "k":
    case "ArrowUp":
      return { kind: "move", delta: -1 };
    case "Enter":
      return { kind: "openDetail" };
    case "o":
      return { kind: "openInBrowser" };
    case "i":
      return { kind: "setItemKind", itemKind: "issues" };
    case "p":
      return { kind: "setItemKind", itemKind: "prs" };
    case "r":
      return { kind: "refresh" };
    case "n":
      return { kind: "newIssue" };
    case "/":
      return { kind: "search" };
    case "c":
      // Clears the filter even from the list. In full screen macOS takes Esc first to exit full screen, so c works too.
      return { kind: "clearSearch" };
    case "Escape":
      // Closes the detail panel if open; otherwise clears the filter.
      return { kind: "dismiss" };
    case "Tab":
      return { kind: "stepSection", delta: input.shiftKey ? -1 : 1 };
    case "ArrowLeft":
      // Moves from a list row to the sidebar (→ comes back from the sidebar). Shift+← is ignored since it's used for column resizing and such.
      if (input.shiftKey) return null;
      return { kind: "focusSidebar" };
  }
  // Issue numbers never start with 0, so 1–9 start a number search.
  if (/^[1-9]$/.test(input.key)) return { kind: "searchNumber", digit: input.key };
  return null;
}

/**
 * The selected row's position moved by `delta`, stopping at the ends.
 * With nothing selected yet (`-1`), down selects the first row and up selects the last.
 */
export function moveSelection(current: number, delta: 1 | -1, length: number): number {
  if (length === 0) return -1;
  if (current < 0 || current >= length) return delta > 0 ? 0 : length - 1;
  return Math.min(length - 1, Math.max(0, current + delta));
}

/** Like `moveSelection`, when the selected row disappeared from `index`: down selects the row that took its place, up the one above. */
export function moveFromRemoved(index: number, delta: 1 | -1, length: number): number {
  if (length === 0) return -1;
  return Math.min(length - 1, Math.max(0, delta > 0 ? index : index - 1));
}

/** The position `delta` away from `current`, wrapping around past the ends (for tab switching). */
export function cycleIndex(current: number, delta: 1 | -1, length: number): number {
  if (length === 0) return -1;
  if (current < 0 || current >= length) return delta > 0 ? 0 : length - 1;
  return (current + delta + length) % length;
}
