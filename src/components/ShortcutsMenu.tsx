import { Fragment, useEffect, useRef, useState } from "react";
import { isTyping } from "../hooks/useKeyboard";

/**
 * Key bindings shown in the list. Group names say where to press; descriptions stay short.
 * Entries in `keys` are alternative keys (or a "next / prev" pair) for the same action, joined with a faint `/`.
 */
const GROUPS: readonly { title: string; items: readonly { keys: string[]; label: string }[] }[] = [
  {
    title: "Anywhere",
    items: [
      { keys: ["Tab", "⇧ Tab"], label: "Next / previous tab (outside details)" },
      { keys: ["i", "p"], label: "Show issues / PRs" },
      { keys: ["r"], label: "Refresh" },
      { keys: ["?"], label: "Show or hide this list" },
    ],
  },
  {
    title: "List",
    items: [
      { keys: ["j", "k"], label: "Next / previous row" },
      { keys: ["↓", "↑"], label: "Next / previous row" },
      { keys: ["Enter"], label: "Show details (again: open in GitHub)" },
      { keys: ["o"], label: "Open in GitHub" },
      { keys: ["n"], label: "New issue (Issues only)" },
      { keys: ["→"], label: "Go to details (details open)" },
      { keys: ["Esc"], label: "Close details" },
      { keys: ["←"], label: "Go to sidebar (details closed)" },
    ],
  },
  {
    title: "Details",
    items: [
      { keys: ["↓", "↑"], label: "Scroll" },
      { keys: ["←"], label: "Back to list" },
      { keys: ["j", "k"], label: "Next / previous row" },
      { keys: ["Tab", "⇧ Tab"], label: "Next / previous button or field" },
      { keys: ["Enter"], label: "Press the button, or open in GitHub" },
      { keys: ["⌘ Enter"], label: "Send the comment, or save the description" },
      { keys: ["Esc"], label: "Cancel merging / closing, leave a field, or close" },
    ],
  },
  {
    title: "Sidebar",
    items: [
      { keys: ["↓", "↑"], label: "Next / previous repository" },
      { keys: ["⇧ P"], label: "Pin / unpin repository" },
      { keys: ["↑"], label: "Go to tabs (from the top)" },
      { keys: ["→"], label: "Back to list" },
    ],
  },
  {
    title: "Tabs",
    items: [
      { keys: ["→", "←"], label: "Next / previous tab" },
      { keys: ["↓"], label: "Go to sidebar" },
    ],
  },
  {
    title: "Filter",
    items: [
      { keys: ["/"], label: "Filter by title" },
      { keys: ["1–9"], label: "Filter by number" },
      { keys: ["c"], label: "Clear (in the list)" },
      { keys: ["⌘ Delete"], label: "Clear (in the search box)" },
      { keys: ["Esc"], label: "Clear (not in full screen)" },
    ],
  },
];

/** Groups placed in each column (by group name). Split into 2 columns to keep the height down. */
const COLUMNS: readonly (readonly string[])[] = [
  ["Anywhere", "List", "Details"],
  ["Sidebar", "Tabs", "Filter"],
];

/**
 * Status bar button and popup that open the key binding list.
 * Also toggled with `?` (except inside text fields and while a dialog is open). Closes on outside click or Esc.
 */
export function ShortcutsMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  // Toggle with `?`.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "?" || event.defaultPrevented || event.isComposing) return;
      if (event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target)) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      event.preventDefault();
      setOpen((prev) => !prev);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !ref.current?.contains(event.target)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Mark as handled so it doesn't also trigger the list's Esc (clear filters).
      event.preventDefault();
      setOpen(false);
    };
    // Listen in the capture phase (like the other menus, so it closes even if a component stops propagation).
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div className="shortcuts" ref={ref}>
      <button
        type="button"
        className="shortcuts-button"
        aria-expanded={open}
        aria-haspopup="true"
        title="Keyboard shortcuts (?)"
        onClick={() => setOpen((prev) => !prev)}
      >
        Keys <kbd>?</kbd>
      </button>
      {open && (
        <div className="menu shortcuts-menu" role="dialog" aria-label="Keyboard shortcuts">
          {/* Two columns. Each column is a single table so key widths and description start positions line up. */}
          <div className="shortcuts-columns">
            {COLUMNS.map((titles) => (
              <dl key={titles.join("-")} className="shortcuts-list">
                {GROUPS.filter((group) => titles.includes(group.title)).map((group) => (
                  <Fragment key={group.title}>
                    <dt className="shortcuts-title">{group.title}</dt>
                    {group.items.map((item) => (
                      <Fragment key={`${group.title}-${item.keys.join(" ")}-${item.label}`}>
                        <dt className="shortcuts-keys">
                          {item.keys.map((key, index) => (
                            <Fragment key={key}>
                              {index > 0 && <span className="shortcuts-or">/</span>}
                              <kbd>{key}</kbd>
                            </Fragment>
                          ))}
                        </dt>
                        <dd className="shortcuts-label">{item.label}</dd>
                      </Fragment>
                    ))}
                  </Fragment>
                ))}
              </dl>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
