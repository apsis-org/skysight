import { useCallback, useState } from "react";
import {
  type ColumnId,
  type ColumnWidths,
  DEFAULT_ORDER,
  clampWidth,
  moveColumn,
  parseHidden,
  parseOrder,
  parseWidths,
  parseWrapped,
} from "../lib/columns";
import {
  type ColumnFilters,
  type FilterColumn,
  parseFilters,
  serializeFilters,
} from "../lib/columnFilter";
import { type SortState, nextSort, parseSort } from "../lib/sort";
import { readStorage as read, writeStorage as write } from "../lib/storage";

/**
 * Where column settings are stored (WebView localStorage). Issue content is never stored.
 * Each tab (owner) gets its own key with a `:<owner>` suffix (e.g. `skysight.sort:octocat`).
 * The key without a suffix holds the global settings from before per-tab storage. Tabs not yet saved start from it.
 */
const WIDTHS_KEY = "skysight.columnWidths";
const HIDDEN_KEY = "skysight.hiddenColumns";
const ORDER_KEY = "skysight.columnOrder";
const SORT_KEY = "skysight.sort";
const WRAPPED_KEY = "skysight.wrappedColumns";
/** Column filters (labels, author, assignees, reviewers). Not stored before per-tab storage, so there is no global setting. */
const FILTERS_KEY = "skysight.columnFilters";

/** Storage key for each tab (owner). */
function keyOf(key: string, owner: string): string {
  return `${key}:${owner}`;
}

/**
 * Column widths, hidden columns, wrapped columns, order, row sort, and column filters. Stored per tab (`owner`)
 * and persisted across launches. Issues and PRs share the same settings.
 */
export function useColumnSettings(owner: string) {
  /** This tab's settings. If none yet, the global settings from before per-tab storage. */
  const load = (key: string) => read(keyOf(key, owner)) ?? read(key);

  const [widths, setWidths] = useState<ColumnWidths>(() => parseWidths(load(WIDTHS_KEY)));
  const [hidden, setHidden] = useState<ReadonlySet<ColumnId>>(() => parseHidden(load(HIDDEN_KEY)));
  const [wrapped, setWrapped] = useState<ReadonlySet<ColumnId>>(() =>
    parseWrapped(load(WRAPPED_KEY)),
  );
  const [order, setOrder] = useState<readonly ColumnId[]>(() => parseOrder(load(ORDER_KEY)));
  const [sort, setSort] = useState<SortState>(() => parseSort(load(SORT_KEY)));
  const [filters, setFilters] = useState<ColumnFilters>(() =>
    parseFilters(read(keyOf(FILTERS_KEY, owner))),
  );

  /** Change the width. Pass `persist` false mid-drag and save only on release. */
  const setWidth = useCallback(
    (id: ColumnId, width: number, persist: boolean) => {
      setWidths((prev) => {
        const next = { ...prev, [id]: clampWidth(id, width) };
        if (persist) write(keyOf(WIDTHS_KEY, owner), next);
        return next;
      });
    },
    [owner],
  );

  /** Reset to the default width. */
  const resetWidth = useCallback(
    (id: ColumnId) => {
      setWidths((prev) => {
        const next = { ...prev };
        delete next[id];
        write(keyOf(WIDTHS_KEY, owner), next);
        return next;
      });
    },
    [owner],
  );

  /** Toggle a column's visibility. */
  const toggleColumn = useCallback(
    (id: ColumnId) => {
      setHidden((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        write(keyOf(HIDDEN_KEY, owner), [...next]);
        return next;
      });
    },
    [owner],
  );

  /** Toggle whether a column's content wraps. */
  const toggleWrap = useCallback(
    (id: ColumnId) => {
      setWrapped((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        write(keyOf(WRAPPED_KEY, owner), [...next]);
        return next;
      });
    },
    [owner],
  );

  /** Move column `id` before column `beforeId` (`null` means the end). */
  const reorder = useCallback(
    (id: ColumnId, beforeId: ColumnId | null) => {
      setOrder((prev) => {
        const next = moveColumn(prev, id, beforeId);
        write(keyOf(ORDER_KEY, owner), next);
        return next;
      });
    },
    [owner],
  );

  /** Reset to the default order. */
  const resetOrder = useCallback(() => {
    setOrder(DEFAULT_ORDER);
    write(keyOf(ORDER_KEY, owner), DEFAULT_ORDER);
  }, [owner]);

  /** Sort when column `id`'s name is clicked (first click → reversed → cleared). */
  const toggleSort = useCallback(
    (id: ColumnId) => {
      setSort((prev) => {
        const next = nextSort(prev, id);
        write(keyOf(SORT_KEY, owner), next);
        return next;
      });
    },
    [owner],
  );

  /** Change the filter for column `column`. */
  const setFilter = useCallback(
    (column: FilterColumn, selected: ReadonlySet<string>) => {
      setFilters((prev) => {
        const next = { ...prev, [column]: selected };
        write(keyOf(FILTERS_KEY, owner), serializeFilters(next));
        return next;
      });
    },
    [owner],
  );

  return {
    widths,
    hidden,
    wrapped,
    order,
    sort,
    setWidth,
    resetWidth,
    toggleColumn,
    toggleWrap,
    reorder,
    resetOrder,
    toggleSort,
    filters,
    setFilter,
  };
}
