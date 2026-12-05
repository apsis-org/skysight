import { type PointerEvent, type ReactNode, useRef, useState } from "react";
import { type Column, type ColumnId, type ColumnWidths, columnWidth } from "../lib/columns";
import type { SortState } from "../lib/sort";
import { CommentIcon, SortIcon } from "./Icons";

const DIRECTION_LABEL = { asc: "ascending", desc: "descending" } as const;

/** Width change per keyboard step (px). */
const KEY_STEP = 16;
/** Start a column reorder drag after moving this far (to distinguish from a click). */
const DRAG_THRESHOLD = 4;
/** Auto-scroll horizontally while dragging within this distance of the table edge. */
const AUTO_SCROLL_EDGE = 40;
const AUTO_SCROLL_STEP = 16;

/**
 * Resize handle at a column's right edge. Drag to resize; double-click to reset to the default width.
 * Not a Tab stop (Shift+←→ on a column name resizes), to reduce the number of Tabs needed to reach the table.
 */
function ColumnResizer({
  column,
  width,
  onResize,
  onReset,
}: {
  column: Column;
  width: number;
  onResize: (id: ColumnId, width: number, persist: boolean) => void;
  onReset: (id: ColumnId) => void;
}) {
  const drag = useRef<{ startX: number; startWidth: number } | null>(null);

  const finish = (event: PointerEvent<HTMLSpanElement>) => {
    if (!drag.current) return;
    const { startX, startWidth } = drag.current;
    drag.current = null;
    event.currentTarget.releasePointerCapture(event.pointerId);
    onResize(column.id, startWidth + event.clientX - startX, true);
  };

  return (
    <span
      role="separator"
      aria-orientation="vertical"
      aria-label={`${column.label} column width (drag to resize, double-click to reset)`}
      aria-valuenow={width}
      aria-valuemin={column.minWidth}
      aria-valuemax={column.maxWidth}
      tabIndex={-1}
      className="col-resizer"
      onPointerDown={(event) => {
        // Don't start a column reorder drag, and prevent text selection while dragging.
        event.stopPropagation();
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { startX: event.clientX, startWidth: width };
      }}
      onPointerMove={(event) => {
        if (!drag.current) return;
        const { startX, startWidth } = drag.current;
        onResize(column.id, startWidth + event.clientX - startX, false);
      }}
      onPointerUp={finish}
      onPointerCancel={finish}
      onDoubleClick={() => onReset(column.id)}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        onResize(column.id, width + (event.key === "ArrowRight" ? KEY_STEP : -KEY_STEP), true);
      }}
    />
  );
}

/**
 * Count and direction of columns hidden to the left / right ("+3 →", "← +2"). Clicking scrolls that way.
 * Pointer events aren't passed to the header cell, so it doesn't start a column reorder drag.
 */
function ScrollHint({
  className,
  count,
  side,
  onPress,
  children,
}: {
  className: string;
  count: number;
  side: "left" | "right";
  onPress?: () => void;
  children: ReactNode;
}) {
  const label = `Scroll to ${count} more ${count === 1 ? "column" : "columns"} on the ${side}`;
  return (
    <button
      type="button"
      className={className}
      aria-label={label}
      title={label}
      onPointerDown={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        // Don't pass Enter to the window-wide handler that opens the selected row (press it as a button).
        if (event.key === "Enter" || event.key === " ") event.stopPropagation();
      }}
      onClick={onPress}
    >
      {children}
    </button>
  );
}

/** Reorder drag state. `beforeId` is the drop position (before that column; `null` means the end). */
type Reordering = { id: ColumnId; beforeId: ColumnId | null };

/**
 * Column header row of the list. Column widths use the same grid definition as all rows, so columns line up.
 * Clicking a column name sorts rows by that column, dragging reorders columns,
 * and dragging the handle at the right edge resizes.
 * With the keyboard, the header row has a single Tab stop (roving tabindex).
 * ←→ / Home / End move between column names, Enter / Space sorts, and Shift+←→ resizes.
 */
export function ListHeader({
  columns,
  widths,
  sort,
  onResize,
  onReset,
  onReorder,
  onSort,
  moreEnd = 0,
  onMoreEnd,
  moreStart = 0,
  onMoreStart,
  edgeColumn = null,
  edgeHidden = false,
  actions,
}: {
  columns: readonly Column[];
  widths: ColumnWidths;
  /** Current row sort. */
  sort: SortState;
  onResize: (id: ColumnId, width: number, persist: boolean) => void;
  onReset: (id: ColumnId) => void;
  onReorder: (id: ColumnId, beforeId: ColumnId | null) => void;
  /** When a column name is clicked (released without dragging). */
  onSort: (id: ColumnId) => void;
  /** Number of columns hidden to the right. Shown as "+N →" left of the pinned Updated header (via CSS, only while pinned). */
  moreEnd?: number;
  /** When "+N →" is clicked (scroll right). */
  onMoreEnd?: () => void;
  /** Number of columns hidden under the left-pinned title. Shown as "← +N" right of the title header. */
  moreStart?: number;
  /** When "← +N" is clicked (scroll left). */
  onMoreStart?: () => void;
  /** Column partially visible at the right edge. Fits the header to the visible width (hidden if `edgeHidden`). */
  edgeColumn?: ColumnId | null;
  edgeHidden?: boolean;
  /** Buttons placed right of the column name (label filter, etc.). */
  actions?: Partial<Record<ColumnId, ReactNode>>;
}) {
  const headerRef = useRef<HTMLDivElement>(null);
  const pending = useRef<{ id: ColumnId; startX: number; active: boolean } | null>(null);
  const [reordering, setReordering] = useState<Reordering | null>(null);
  /** The column name that is a Tab stop. The first column if that column is hidden. */
  const [focusId, setFocusId] = useState<ColumnId | null>(null);
  const tabbableId = columns.some((c) => c.id === focusId) ? focusId : (columns[0]?.id ?? null);

  /** Move focus to column name `id`. */
  const focusColumn = (id: ColumnId) => {
    setFocusId(id);
    headerRef.current?.querySelector<HTMLElement>(`[data-column="${id}"] .th-label`)?.focus();
  };

  /** Determine the drop position from the pointer. Left of a column's center means before that column. */
  const dropTarget = (clientX: number): ColumnId | null => {
    const cells = headerRef.current?.querySelectorAll<HTMLElement>("[data-column]") ?? [];
    for (const cell of cells) {
      const rect = cell.getBoundingClientRect();
      if (clientX < rect.left + rect.width / 2) return cell.dataset.column as ColumnId;
    }
    return null;
  };

  /** When dragged to the table edge, scroll horizontally so further columns can be reached. */
  const autoScroll = (clientX: number) => {
    const container = headerRef.current?.closest<HTMLElement>(".list");
    if (!container) return;
    const rect = container.getBoundingClientRect();
    if (clientX < rect.left + AUTO_SCROLL_EDGE) container.scrollLeft -= AUTO_SCROLL_STEP;
    else if (clientX > rect.right - AUTO_SCROLL_EDGE) container.scrollLeft += AUTO_SCROLL_STEP;
  };

  const endDrag = (event: PointerEvent<HTMLDivElement>, drop: boolean) => {
    const drag = pending.current;
    pending.current = null;
    setReordering(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!drop || !drag) return;
    // Released without moving: treat as a click and sort by that column.
    if (drag.active) onReorder(drag.id, dropTarget(event.clientX));
    else onSort(drag.id);
  };

  const lastId = columns[columns.length - 1]?.id;

  return (
    <div className={`list-header${reordering ? " reordering" : ""}`} ref={headerRef}>
      {columns.map((column) => {
        const dropBefore = reordering !== null && reordering.beforeId === column.id;
        const dropAfter =
          reordering !== null && reordering.beforeId === null && column.id === lastId;
        const action = actions?.[column.id];
        const direction = sort?.column === column.id ? sort.direction : null;
        return (
          <div
            key={column.id}
            data-column={column.id}
            data-width={columnWidth(widths, column.id)}
            className={[
              "th",
              `cell-${column.id}`,
              `align-${column.align}`,
              reordering?.id === column.id ? "dragging" : "",
              dropBefore ? "drop-before" : "",
              dropAfter ? "drop-after" : "",
              action ? "has-action" : "",
              direction ? "sorted" : "",
              column.id === edgeColumn ? (edgeHidden ? "edge-hidden" : "edge-clip") : "",
            ]
              .filter(Boolean)
              .join(" ")}
            title="Click to sort, drag to reorder. Keys: Enter to sort, Shift+←/→ to resize"
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              // In React, events from elements portaled to body (such as the label filter list) also
              // bubble up here. Start reordering only when something visually inside this cell was pressed.
              if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) {
                return;
              }
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
              pending.current = { id: column.id, startX: event.clientX, active: false };
            }}
            onPointerMove={(event) => {
              const drag = pending.current;
              if (!drag) return;
              if (!drag.active && Math.abs(event.clientX - drag.startX) < DRAG_THRESHOLD) return;
              drag.active = true;
              autoScroll(event.clientX);
              setReordering({ id: drag.id, beforeId: dropTarget(event.clientX) });
            }}
            onPointerUp={(event) => endDrag(event, true)}
            onPointerCancel={(event) => endDrag(event, false)}
          >
            {column.id === "updated" && moreEnd > 0 && (
              <ScrollHint className="th-more" count={moreEnd} side="right" onPress={onMoreEnd}>
                +{moreEnd} →
              </ScrollHint>
            )}
            {/* Clicks are handled on the whole header cell (onPointerUp above). This is for keyboard use. */}
            <span
              className="th-label"
              role="button"
              tabIndex={column.id === tabbableId ? 0 : -1}
              aria-label={`Sort by ${column.menuLabel}${direction ? ` (${DIRECTION_LABEL[direction]})` : ""}`}
              aria-keyshortcuts="Enter Space Shift+ArrowLeft Shift+ArrowRight"
              onFocus={() => setFocusId(column.id)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  // Don't pass Enter to the window-wide handler that opens the selected row.
                  event.preventDefault();
                  event.stopPropagation();
                  onSort(column.id);
                  return;
                }
                const index = columns.findIndex((c) => c.id === column.id);
                if (event.shiftKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
                  event.preventDefault();
                  const width = columnWidth(widths, column.id);
                  onResize(
                    column.id,
                    width + (event.key === "ArrowRight" ? KEY_STEP : -KEY_STEP),
                    true,
                  );
                  return;
                }
                let next: Column | undefined;
                if (event.key === "ArrowLeft") next = columns[index - 1];
                else if (event.key === "ArrowRight") next = columns[index + 1];
                else if (event.key === "Home") next = columns[0];
                else if (event.key === "End") next = columns[columns.length - 1];
                else return;
                event.preventDefault();
                if (next) focusColumn(next.id);
              }}
            >
              {/* The Comments column is narrow and its name would be cut off, so use the same bubble icon as rows (name in aria-label). */}
              {column.id === "comments" ? <CommentIcon /> : column.label}
              {direction && <SortIcon direction={direction} />}
            </span>
            {action}
            {column.id === "title" && moreStart > 0 && (
              <ScrollHint className="th-less" count={moreStart} side="left" onPress={onMoreStart}>
                ← +{moreStart}
              </ScrollHint>
            )}
            <ColumnResizer
              column={column}
              width={columnWidth(widths, column.id)}
              onResize={onResize}
              onReset={onReset}
            />
          </div>
        );
      })}
    </div>
  );
}
