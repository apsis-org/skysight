import { useEffect, useRef, useState } from "react";
import {
  ALWAYS_VISIBLE,
  type ColumnId,
  WRAPPABLE,
  columnInList,
  orderedColumns,
} from "../lib/columns";
import { ColumnsIcon } from "./Icons";

/** Label for the wrap toggle in the menu. */
const WRAP_LABEL: Partial<Record<ColumnId, string>> = {
  title: "Wrap titles",
  labels: "Wrap labels",
};

/**
 * Menu for choosing which columns to show, in their current order. Below that, choose whether long titles and labels wrap.
 * Columns that don't appear in the current list (`isPrList`), such as PR-only columns in the issue list, are omitted.
 * Closes on outside click or Esc.
 */
export function ColumnMenu({
  hidden,
  wrapped,
  order,
  isPrList,
  onToggle,
  onToggleWrap,
  onResetOrder,
}: {
  hidden: ReadonlySet<ColumnId>;
  wrapped: ReadonlySet<ColumnId>;
  order: readonly ColumnId[];
  isPrList: boolean;
  onToggle: (id: ColumnId) => void;
  onToggleWrap: (id: ColumnId) => void;
  onResetOrder: () => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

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
      // Return focus that was inside the closed menu to the button that opened it.
      buttonRef.current?.focus();
    };
    // Listen in the capture phase (header buttons and resize handles stop propagation, so listening
    // after it finished meant clicking another filter button didn't close this one).
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div className="column-menu" ref={ref}>
      <button
        ref={buttonRef}
        type="button"
        className="toolbar-button icon-button"
        aria-expanded={open}
        aria-haspopup="true"
        aria-label="Choose columns"
        onClick={() => setOpen((prev) => !prev)}
        title="Choose columns"
      >
        <ColumnsIcon />
      </button>
      {open && (
        <div className="menu" role="group" aria-label="Columns to show">
          {orderedColumns(order)
            .filter((column) => columnInList(column, isPrList))
            .map((column) => {
              const locked = column.id === ALWAYS_VISIBLE;
              return (
                <label key={column.id} className="menu-item">
                  <input
                    type="checkbox"
                    checked={locked || !hidden.has(column.id)}
                    disabled={locked}
                    onChange={() => onToggle(column.id)}
                  />
                  {column.menuLabel}
                </label>
              );
            })}
          <hr className="menu-separator" />
          {WRAPPABLE.map((id) => (
            <label key={id} className="menu-item">
              <input type="checkbox" checked={wrapped.has(id)} onChange={() => onToggleWrap(id)} />
              {WRAP_LABEL[id]}
            </label>
          ))}
          <hr className="menu-separator" />
          <button type="button" className="menu-action" onClick={onResetOrder}>
            Reset column order
          </button>
        </div>
      )}
    </div>
  );
}
