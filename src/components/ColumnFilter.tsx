import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  type FilterColumn,
  type FilterOption,
  NO_PROJECT,
  filterOptionLabel,
  searchFilterOptions,
} from "../lib/columnFilter";
import { Avatar } from "./Avatar";
import { FilterIcon } from "./Icons";
import { LabelChip } from "./LabelList";

/** Popover width (px). */
const POPOVER_WIDTH = 260;
/** Margin from the viewport edge (px). */
const EDGE = 8;

/** Per-column wording. `noun` names the button and list, `find` is the search field, `none` is for no candidates. */
const TEXT: Record<FilterColumn, { noun: string; find: string; none: string; noMatch: string }> = {
  labels: {
    noun: "label",
    find: "Find a label",
    none: "No items have labels.",
    noMatch: "No matching labels.",
  },
  author: {
    noun: "author",
    find: "Find an author",
    none: "No authors.",
    noMatch: "No matching authors.",
  },
  assignees: {
    noun: "assignee",
    find: "Find an assignee",
    none: "No items have assignees.",
    noMatch: "No matching assignees.",
  },
  reviewers: {
    noun: "reviewer",
    find: "Find a reviewer",
    none: "No items have reviewers.",
    noMatch: "No matching reviewers.",
  },
  project: {
    noun: "project",
    find: "Find a project",
    none: "No items.",
    noMatch: "No matching projects.",
  },
};

/**
 * Button in the column header that filters by that column's values (labels, author, assignees, reviewers, projects).
 * Clicking opens a list of values; only rows with any of the checked values are shown.
 * The list would be clipped inside the scrolling table, so it is portaled to `body` and fixed on screen.
 * Closes on outside click, Esc, table scroll, or window resize.
 */
export function ColumnFilter({
  column,
  options,
  selected,
  onChange,
}: {
  column: FilterColumn;
  options: readonly FilterOption[];
  selected: ReadonlySet<string>;
  onChange: (next: ReadonlySet<string>) => void;
}) {
  const text = TEXT[column];
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const close = () => {
    setOpen(false);
    setQuery("");
  };

  // When opened, place it below the button (shift left if it overflows to the right).
  useLayoutEffect(() => {
    if (!open || !buttonRef.current) {
      setPosition(null);
      return;
    }
    const rect = buttonRef.current.getBoundingClientRect();
    const left = Math.max(EDGE, Math.min(rect.left, window.innerWidth - POPOVER_WIDTH - EDGE));
    setPosition({ top: rect.bottom + 4, left });
  }, [open]);

  useEffect(() => {
    if (position) searchRef.current?.focus();
  }, [position]);

  useEffect(() => {
    if (!open) return;
    const inside = (target: EventTarget | null) =>
      target instanceof Node &&
      (popoverRef.current?.contains(target) || buttonRef.current?.contains(target));
    const onPointerDown = (event: PointerEvent) => {
      if (!inside(event.target)) close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      // Mark as handled so it doesn't also trigger the list's Esc (clear filters).
      event.preventDefault();
      close();
      buttonRef.current?.focus();
    };
    // Close when the table scrolls, since it would drift from the button (scrolling the list itself is excluded).
    const onScroll = (event: Event) => {
      if (!inside(event.target)) close();
    };
    // Listen in the capture phase (header buttons and resize handles stop propagation, so listening
    // after it finished meant clicking another filter button didn't close this one).
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  const toggle = (name: string) => {
    const next = new Set(selected);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    onChange(next);
  };

  const shown = searchFilterOptions(options, query);
  const active = selected.size > 0;
  const label = active
    ? `Filter by ${text.noun} (${selected.size} selected)`
    : `Filter by ${text.noun}`;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`th-action${active ? " active" : ""}`}
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={label}
        // Don't start a column reorder drag.
        onPointerDown={(event) => event.stopPropagation()}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <FilterIcon />
        {active && <span className="th-action-count">{selected.size}</span>}
      </button>
      {open &&
        position &&
        createPortal(
          <div
            ref={popoverRef}
            className="column-filter"
            role="dialog"
            aria-label={`Filter by ${text.noun}`}
            style={{
              top: position.top,
              left: position.left,
              width: POPOVER_WIDTH,
              maxHeight: window.innerHeight - position.top - EDGE,
            }}
          >
            <input
              ref={searchRef}
              className="column-filter-search"
              type="search"
              placeholder={text.find}
              aria-label={text.find}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <div className="column-filter-options">
              {shown.map((option) => (
                <label key={option.name} className="menu-item column-filter-item">
                  <input
                    type="checkbox"
                    checked={selected.has(option.name)}
                    onChange={() => toggle(option.name)}
                  />
                  {option.color !== null ? (
                    <LabelChip label={{ name: option.name, color: option.color }} />
                  ) : column === "project" ? (
                    <span
                      className={`column-filter-name${option.name === NO_PROJECT ? " column-filter-none" : ""}`}
                    >
                      {filterOptionLabel(option.name)}
                    </span>
                  ) : (
                    <span className="column-filter-person">
                      <Avatar login={option.name} url={option.avatarUrl} title="" />
                      <span className="column-filter-name">{option.name}</span>
                    </span>
                  )}
                  <span className="column-filter-count">{option.count}</span>
                </label>
              ))}
              {shown.length === 0 && (
                <p className="column-filter-empty">
                  {options.length === 0 ? text.none : text.noMatch}
                </p>
              )}
            </div>
            <hr className="menu-separator" />
            <button
              type="button"
              className="menu-action"
              disabled={!active}
              onClick={() => onChange(new Set())}
            >
              Clear selection
            </button>
          </div>,
          document.body,
        )}
    </>
  );
}
