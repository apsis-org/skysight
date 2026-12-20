import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  type AppError,
  type Delta_Serialize as Delta,
  type EditChoice_Serialize as EditChoice,
  type EditField,
  type ItemKind,
  type Item_Serialize as Item,
  commands,
} from "../bindings";
import { useLatest } from "../hooks/useLatest";
import { FIELD_NOUN, diffChoices, searchChoices } from "../lib/cellEdit";
import { errorMessage } from "../lib/errorMessage";
import { Avatar } from "./Avatar";
import { ExternalIcon } from "./Icons";
import { LabelChip } from "./LabelList";

/** Popover width (px). */
const POPOVER_WIDTH = 280;
/** Maximum popover height (px). */
const POPOVER_HEIGHT = 400;
/** Opens above the cell when there is less room than this below it (px) and more above. */
const MIN_ROOM_BELOW = 260;
/** Margin from the viewport edge (px). */
const EDGE = 8;
/** Gap between the cell and the popover (px). */
const GAP = 4;
/** Choices shown at once. Organizations can have thousands of people; typing narrows them down. */
const MAX_SHOWN = 200;

const TEXT: Record<EditField, { find: string; none: string; noMatch: string }> = {
  labels: {
    find: "Find a label",
    none: "This repository has no labels.",
    noMatch: "No matching labels.",
  },
  assignees: {
    find: "Find a person",
    none: "Nobody can be assigned.",
    noMatch: "No matching people.",
  },
  project: {
    find: "Find a project",
    none: "There are no open projects you can change.",
    noMatch: "No matching projects.",
  },
};

/** The cell being changed. */
export type CellEdit = {
  /** Tab and list the row is in. */
  owner: string;
  kind: ItemKind;
  item: Item;
  field: EditField;
  /** The cell. It may leave the screen while the editor is open (e.g. when a refresh removes the row). */
  anchor: HTMLElement;
  /** What has been changed so far. Shown in the list, but sent only when the editor closes. */
  delta: Delta;
};

/** Placed next to the cell: below it, or above when there isn't enough room. */
function place(anchor: HTMLElement) {
  const rect = anchor.getBoundingClientRect();
  const left = Math.max(EDGE, Math.min(rect.left, window.innerWidth - POPOVER_WIDTH - EDGE));
  const below = window.innerHeight - rect.bottom - GAP - EDGE;
  const above = rect.top - GAP - EDGE;
  return below >= MIN_ROOM_BELOW || below >= above
    ? { left, top: rect.bottom + GAP, maxHeight: Math.min(below, POPOVER_HEIGHT) }
    : {
        left,
        bottom: window.innerHeight - rect.top + GAP,
        maxHeight: Math.min(above, POPOVER_HEIGHT),
      };
}

/**
 * Popover for changing the labels, assignees, or projects of a row. Rendered outside the list, so it stays open when the row disappears.
 * `onChange` receives what differs from the values read on opening, each time a choice is checked or unchecked.
 * However it is closed (outside click, the cell itself, Esc, window resize), `onClose` receives what changed.
 */
export function CellEditor({
  edit,
  onChange,
  onClose,
  onOpenUrl,
}: {
  edit: CellEdit;
  onChange: (delta: Delta) => void;
  onClose: (delta: Delta) => void;
  onOpenUrl: (url: string) => void;
}) {
  const { item, field, anchor } = edit;
  const text = TEXT[field];
  const [position] = useState(() => place(anchor));
  const [choices, setChoices] = useState<readonly EditChoice[] | null>(null);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<AppError | null>(null);
  const [query, setQuery] = useState("");
  const popoverRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => searchRef.current?.focus(), []);

  useEffect(() => {
    let active = true;
    void commands.getEditChoices(item.id, field).then((result) => {
      if (!active) return;
      if (result.status === "error") {
        setError(result.error);
        return;
      }
      setChoices(result.data);
      setChecked(new Set(result.data.filter((c) => c.selected).map((c) => c.value.id)));
    });
    return () => {
      active = false;
    };
  }, [item.id, field]);

  const close = useLatest(() => onClose(diffChoices(choices ?? [], checked)));

  useEffect(() => {
    const inside = (target: EventTarget | null) =>
      target instanceof Node && popoverRef.current?.contains(target);
    const onAnchor = (target: EventTarget | null) =>
      target instanceof Node && anchor.contains(target);
    const onPointerDown = (event: PointerEvent) => {
      if (!inside(event.target) && !onAnchor(event.target)) close.current();
    };
    // Clicking the cell again closes the editor instead of opening it anew.
    const onClick = (event: MouseEvent) => {
      if (!onAnchor(event.target)) return;
      event.stopPropagation();
      close.current();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      close.current();
    };
    // Keep the list still, so the editor stays next to its cell.
    const onWheel = (event: WheelEvent) => {
      if (!inside(event.target)) event.preventDefault();
    };
    const onResize = () => close.current();
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("wheel", onWheel);
      window.removeEventListener("resize", onResize);
    };
  }, [anchor, close]);

  const toggle = (id: string) => {
    const next = new Set(checked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setChecked(next);
    onChange(diffChoices(choices ?? [], next));
  };

  const openLink = (title: string, url: string) => (
    <button
      type="button"
      className="cell-editor-link"
      aria-label={`Open ${title} on GitHub`}
      title="Open on GitHub"
      onClick={() => onOpenUrl(url)}
    >
      <ExternalIcon />
    </button>
  );

  const matching = searchChoices(choices ?? [], query);
  const shown = matching.slice(0, MAX_SHOWN);

  return createPortal(
    <div
      ref={popoverRef}
      className="column-filter"
      role="dialog"
      aria-label={`Change ${FIELD_NOUN[field]} of #${item.number}`}
      style={{ ...position, width: POPOVER_WIDTH }}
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
        {error && (
          <p className="cell-editor-error" role="alert">
            {errorMessage(error)}
          </p>
        )}
        {/* Projects can still be opened when they can't be changed. */}
        {error &&
          field === "project" &&
          item.projects.map((project) => (
            <div key={project.url} className="cell-editor-option">
              <span className="menu-item column-filter-item">
                <span className="column-filter-name">{project.title}</span>
              </span>
              {openLink(project.title, project.url)}
            </div>
          ))}
        {!error && !choices && <p className="column-filter-empty">Loading…</p>}
        {shown.map(({ value, locked }) => (
          <div key={value.id} className="cell-editor-option">
            <label className="menu-item column-filter-item">
              <input
                type="checkbox"
                checked={checked.has(value.id)}
                disabled={locked !== null}
                onChange={() => toggle(value.id)}
              />
              {field === "labels" ? (
                <LabelChip label={{ name: value.name, color: value.color ?? "ededed" }} />
              ) : field === "assignees" ? (
                <span className="column-filter-person">
                  <Avatar login={value.name} url={value.avatarUrl} title="" />
                  <span className="column-filter-name">{value.name}</span>
                </span>
              ) : (
                <span className="column-filter-name">{value.name}</span>
              )}
              {locked !== null && <span className="column-filter-count">{locked}</span>}
            </label>
            {value.url !== null && openLink(value.name, value.url)}
          </div>
        ))}
        {choices && matching.length === 0 && (
          <p className="column-filter-empty">{choices.length === 0 ? text.none : text.noMatch}</p>
        )}
        {matching.length > shown.length && (
          <p className="column-filter-empty">
            {matching.length - shown.length} more. Type to narrow them down.
          </p>
        )}
      </div>
      {/* Always there with the choices, so that checking one doesn't move anything. */}
      {choices && choices.length > 0 && (
        <p className="cell-editor-note">Changes are sent to GitHub when you close this.</p>
      )}
    </div>,
    document.body,
  );
}
