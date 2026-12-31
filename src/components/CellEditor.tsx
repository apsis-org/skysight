import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type {
  AppError,
  Delta_Serialize as Delta,
  EditChoice_Serialize as EditChoice,
  EditField,
  EditValue_Serialize as EditValue,
  ItemKind,
  Item_Serialize as Item,
} from "../bindings";
import { useLatest } from "../hooks/useLatest";
import {
  EMPTY_DELTA,
  FIELD_NOUN,
  type Touched,
  UNTOUCHED,
  checkedIds,
  choicesFromRow,
  diffChoices,
  pruneTouched,
  refreshChoices,
  searchChoices,
  toggleChoice,
} from "../lib/cellEdit";
import type { ChoicesResult } from "../lib/choiceCache";
import { errorMessage } from "../lib/errorMessage";
import { CHOICE_TEXT, ChoiceName, MAX_SHOWN } from "./ChoiceName";
import { ExternalIcon } from "./Icons";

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

/** Rows of the list. Pressing one only closes the editor. */
const LIST_ROW = ".list-body .row";
/** Message with "Undo", which works without closing the editor. */
const UNDO_TOAST = ".undo-toast";

const isOn = (target: EventTarget | null, selector: string) =>
  target instanceof Element && target.closest(selector) !== null;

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
  /** IDs of the rows in the order they had when the first cell was opened. "Next" goes through them. */
  order: readonly string[];
  /** Incrementing this reads the latest choices again (after undoing a change to this cell). */
  reads: number;
};

type State = {
  /** `null` until there is something to choose from. */
  choices: readonly EditChoice[] | null;
  touched: Touched;
};

function changesOf({ choices, touched }: State): Delta {
  return choices ? diffChoices(choices, checkedIds(choices, touched)) : EMPTY_DELTA;
}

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
 * Opens with the remembered choices, if any, and lays the latest ones over them once read.
 * `onChange` receives what differs from the values the item has, each time a choice is checked or unchecked or the latest ones arrive.
 * However it is closed (outside click, the cell itself, Esc, window resize, or "Next"), `onClose` or `onNext` receives what changed,
 * along with the latest choices, which may still be loading.
 */
export function CellEditor({
  edit,
  remembered,
  next,
  readChoices,
  onChange,
  onClose,
  onNext,
  onOpenUrl,
}: {
  edit: CellEdit;
  /** Values that could be chosen as of an earlier read. Only used on opening. */
  remembered: readonly EditValue[] | null;
  /** The row "Next" goes to. `null` hides the button. */
  next: Item | null;
  /** Reads the latest choices. Must stay the same between renders. */
  readChoices: (item: Item, field: EditField) => Promise<ChoicesResult>;
  onChange: (delta: Delta) => void;
  onClose: (delta: Delta, reading: Promise<ChoicesResult>) => void;
  onNext: (delta: Delta, reading: Promise<ChoicesResult>) => void;
  onOpenUrl: (url: string) => void;
}) {
  const { item, field, anchor, reads } = edit;
  const text = CHOICE_TEXT[field];
  const [position] = useState(() => place(anchor));
  const [state, setState] = useState<State>(() => ({
    choices: remembered && choicesFromRow(item, field, remembered),
    touched: UNTOUCHED,
  }));
  /** Same as `state`, but up to date even before the next render, for choices that arrive right after a click. */
  const stateRef = useRef(state);
  const [error, setError] = useState<AppError | null>(null);
  const [query, setQuery] = useState("");
  const popoverRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  /** The latest read. */
  const reading = useRef<Promise<ChoicesResult> | null>(null);
  const { choices, touched } = state;

  const onChangeRef = useLatest(onChange);
  const update = useCallback(
    (next: State) => {
      stateRef.current = next;
      setState(next);
      onChangeRef.current(changesOf(next));
    },
    [onChangeRef],
  );

  useEffect(() => searchRef.current?.focus(), []);

  useEffect(() => {
    let active = true;
    const current = readChoices(item, field);
    reading.current = current;
    void current.then((result) => {
      if (!active) return;
      const { choices, touched } = stateRef.current;
      if (result.status === "error") {
        setError(result.error);
        update({ choices, touched: UNTOUCHED });
        return;
      }
      setError(null);
      const latest = choices ? refreshChoices(choices, result.data, field) : result.data;
      update({ choices: latest, touched: pruneTouched(touched, latest) });
    });
    return () => {
      active = false;
    };
  }, [item, field, reads, readChoices, update]);

  /** Hands over what changed. The latest choices may still be loading. */
  const finish = (done: typeof onClose) =>
    done(changesOf(stateRef.current), reading.current ?? readChoices(item, field));
  const close = useLatest(() => finish(onClose));

  useEffect(() => {
    const inside = (target: EventTarget | null) =>
      target instanceof Node && popoverRef.current?.contains(target);
    const onAnchor = (target: EventTarget | null) =>
      target instanceof Node && anchor.contains(target);
    /** Whether the button went down on a row. The editor then closes when the click ends, so the click doesn't reach the row. */
    let pressedRow = false;
    const onPointerDown = (event: PointerEvent) => {
      const { target } = event;
      // On macOS, Control+click opens the context menu and no click follows, so close right away.
      pressedRow = event.button === 0 && !event.ctrlKey && isOn(target, LIST_ROW);
      if (pressedRow || inside(target) || onAnchor(target) || isOn(target, UNDO_TOAST)) return;
      close.current();
    };
    // Focusing a row would select it.
    const onMouseDown = (event: MouseEvent) => {
      if (isOn(event.target, `${LIST_ROW}, ${UNDO_TOAST}`)) event.preventDefault();
    };
    const onClick = (event: MouseEvent) => {
      if (!pressedRow || inside(event.target)) return;
      pressedRow = false;
      // Another cell that can be changed opens its own editor. The cell itself doesn't open anew.
      if (onAnchor(event.target) || !isOn(event.target, ".cell-edit")) event.stopPropagation();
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
    document.addEventListener("mousedown", onMouseDown, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("mousedown", onMouseDown, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("wheel", onWheel);
      window.removeEventListener("resize", onResize);
    };
  }, [anchor, close]);

  const toggle = (choice: EditChoice) => {
    const { choices, touched } = stateRef.current;
    update({ choices, touched: toggleChoice(touched, choice) });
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
  const checked = checkedIds(shown, touched);
  const loading = choices === null && error === null;
  const hasChoices = choices !== null && choices.length > 0;

  return createPortal(
    <div
      ref={popoverRef}
      className="column-filter"
      role="dialog"
      aria-label={`Change ${FIELD_NOUN[field]} of #${item.number}`}
      // Already as tall as with choices while loading, so that clicking where they will be doesn't press what is behind.
      style={{ ...position, width: POPOVER_WIDTH, height: loading ? POPOVER_HEIGHT : undefined }}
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
          !choices &&
          field === "project" &&
          item.projects.map((project) => (
            <div key={project.url} className="cell-editor-option">
              <span className="menu-item column-filter-item">
                <span className="column-filter-name">{project.title}</span>
              </span>
              {openLink(project.title, project.url)}
            </div>
          ))}
        {loading && <p className="column-filter-empty">Loading…</p>}
        {shown.map((choice) => {
          const { value, locked } = choice;
          return (
            <div key={value.id} className="cell-editor-option">
              <label className="menu-item column-filter-item">
                <input
                  type="checkbox"
                  checked={checked.has(value.id)}
                  disabled={locked !== null || error !== null}
                  onChange={() => toggle(choice)}
                />
                <ChoiceName field={field} value={value} />
                {locked !== null && !error && <span className="column-filter-count">{locked}</span>}
              </label>
              {value.url !== null && openLink(value.name, value.url)}
            </div>
          );
        })}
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
      {(hasChoices || next) && (
        <div className="cell-editor-footer">
          {hasChoices && !error && (
            <p className="cell-editor-note">Changes are sent to GitHub when you close this.</p>
          )}
          {next && (
            <button
              type="button"
              className="cell-editor-next"
              title={`Change ${FIELD_NOUN[field]} of #${next.number} ${next.title}`}
              onClick={() => finish(onNext)}
            >
              Next: #{next.number}
            </button>
          )}
        </div>
      )}
    </div>,
    document.body,
  );
}
