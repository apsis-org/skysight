import {
  type CSSProperties,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type AppError,
  type Delta_Serialize as Delta,
  type EditField,
  type Item_Serialize as Item,
  type ItemKind,
  type SectionData_Serialize as SectionData,
  type SectionSummary_Serialize as SectionSummary,
  type Status_Serialize as Status,
  type ViewSummary_Serialize as ViewSummary,
  commands,
} from "./bindings";
import { type CellEdit, CellEditor } from "./components/CellEditor";
import { ColumnMenu } from "./components/ColumnMenu";
import { ChevronIcon, PlusIcon, RefreshIcon } from "./components/Icons";
import { ColumnFilter } from "./components/ColumnFilter";
import { DetailPanel } from "./components/DetailPanel";
import { ItemRow, hasStatus } from "./components/ItemRow";
import { ListHeader } from "./components/ListHeader";
import { NewIssueDialog } from "./components/NewIssueDialog";
import { type PickerTarget, RepoPicker } from "./components/RepoPicker";
import { RepoSidebar } from "./components/RepoSidebar";
import { SectionTabs } from "./components/SectionTabs";
import { ShortcutsMenu } from "./components/ShortcutsMenu";
import { TabMenu } from "./components/TabMenu";
import { UndoToast } from "./components/UndoToast";
import { ViewBar } from "./components/ViewBar";
import { useColumnSettings } from "./hooks/useColumnSettings";
import { useFocusWrap } from "./hooks/useFocusWrap";
import { useKeyboard } from "./hooks/useKeyboard";
import { useLatest } from "./hooks/useLatest";
import { useNow } from "./hooks/useNow";
import { useSkysight } from "./hooks/useSkysight";
import {
  EMPTY_DELTA,
  editableField,
  indexAfterRemoval,
  isEditFailure,
  nextEditable,
  previewEdit,
} from "./lib/cellEdit";
import type { ChoicesResult } from "./lib/choiceCache";
import {
  type ColumnId,
  type ColumnWidths,
  columnWidth,
  gridTemplate,
  visibleColumns,
} from "./lib/columns";
import { errorMessage } from "./lib/errorMessage";
import { focusDetail, focusSidebar, isInDetail } from "./lib/focusTargets";
import { moveFromRemoved, moveSelection } from "./lib/keyboard";
import {
  type ColumnFilters,
  FILTER_COLUMNS,
  filterOptions,
  matchesFilters,
} from "./lib/columnFilter";
import {
  type RepoFilter,
  buildRepoTree,
  matchesFilter,
  parseRepoFilter,
  resolveFilter,
} from "./lib/repoTree";
import { parseRepoPins, toggleRepoPin } from "./lib/repoPins";
import { sortItems } from "./lib/sort";
import { readOwnerStorage, writeOwnerStorage } from "./lib/storage";
import { matchesTitle, numberQuery, sortByNumber } from "./lib/titleFilter";
import { isConfigured } from "./lib/views";
import "./App.css";

/** How long the pointer stays on a cell before its choices are loaded ahead (ms), so that just passing over cells loads nothing. */
const HOVER_MS = 150;

/** The row whose editor opens next ("Next" was pressed). */
type Advance = Pick<CellEdit, "field" | "order"> & { itemId: string };

const KIND_LABEL: Record<ItemKind, string> = { issues: "issues", prs: "PRs" };

/**
 * Where the sidebar selection is stored (WebView localStorage). Each tab (owner) gets its own key
 * with a lowercase `:<owner>` suffix, shared by issues, PRs, and all views of the tab.
 */
const REPO_FILTER_KEY = "skysight.repoFilter";

/** Where the pinned repositories are stored (WebView localStorage), per tab like `REPO_FILTER_KEY`. */
const PINNED_REPOS_KEY = "skysight.pinnedRepos";

/** No column filters applied. */
const NO_SELECTION: ReadonlySet<string> = new Set();

/** Pin the left columns (number and title) if they are at most this fraction of the table width (if too wide, other columns become invisible). */
const PIN_START_RATIO = 0.8;
/** Also pin Updated if, including the right-pinned Updated, the pinned columns are at most this fraction of the table width. */
const PIN_END_RATIO = 0.9;
/**
 * When the user hasn't resized the title column, make it wide enough to fit the longest title without truncation.
 * Capped at the default width and this fraction of the table width (so number, title, and Updated can be pinned even in a narrow window
 * and other columns remain visible).
 */
const TITLE_FLEX_RATIO = 0.5;
/** Minimum width of the title column (px). */
const TITLE_FLEX_MIN = 280;
/**
 * Minimum visible width (px) left for the column right of the title (labels, etc.). Even when the title widens,
 * the first marker of the next column (labels) stays visible without truncation (same as the label column's default width).
 */
const NEXT_COLUMN_MIN = 168;
/** Added to the width of the title text (15px bold): the cell's left/right padding plus rounding slack (px). */
const TITLE_CELL_PADDING = 16;
/** Added to the text width of a leading title tag (11px bold): left/right padding and border (px; `.badge`). */
const TAG_CHROME = 14;
/** Gap between tags, and between the tag slot and the title (px; the gap of `.row .cell-title`). */
const TAG_GAP = 6;
/**
 * Minimum width of the Updated column (px) when columns are hidden to the right. Fits the "+N →" box left of the "Updated" name
 * (so it doesn't overlap the neighboring column's header or content).
 */
const UPDATED_WITH_HINT = 128;
/** Width of the direction arrow added when sorting by Updated (px), so the column name isn't truncated. */
const SORT_ICON_WIDTH = 16;
/** Width of one extra digit (px; monospace 11px), added when the hidden column count may reach 2 digits. */
const HINT_DIGIT_WIDTH = 8;
/** Right padding of a row (px; padding-right of .row in CSS). */
const ROW_END_PADDING = 10;
/**
 * A column partly hidden under the right-pinned Updated is shown fitted to its visible width if that width is at least this;
 * if narrower, the whole column is hidden and counted in "+N →" (so headers and markers don't appear cut off midway).
 */
const EDGE_MIN_VISIBLE = 64;
/** The label column is hidden unless there's room for the first label and "+N" without truncation. */
const EDGE_MIN_VISIBLE_LABELS = 120;
/** Date columns are hidden unless there's room for the date (`26.09.21`) without truncation (same as the column's minimum width). */
const EDGE_MIN_VISIBLE_TIME = 72;

/** Width needed to show a partly visible column fitted to its visible width. */
function edgeMinVisible(id: ColumnId): number {
  if (id === "labels") return EDGE_MIN_VISIBLE_LABELS;
  if (id === "created" || id === "updated") return EDGE_MIN_VISIBLE_TIME;
  return EDGE_MIN_VISIBLE;
}

/** Canvas for measuring text width (never drawn). */
let measureContext: CanvasRenderingContext2D | null | undefined;

/**
 * Width (px) of the title cell's content. Both are 0 if measurement fails.
 * - `tagSlot`: width of the leading tag slot. Matches the widest tag set so every row has the same width
 *   (so titles start at the same position even when tag lengths differ per row). 0 if no row has tags.
 * - `content`: the widest combined width of the tag slot and the title in 15px bold, the same as row titles.
 */
function measureTitleCell(items: readonly Pick<Item, "title" | "tags">[]): {
  tagSlot: number;
  content: number;
} {
  if (measureContext === undefined)
    measureContext = document.createElement("canvas").getContext("2d");
  const context = measureContext;
  if (!context || items.length === 0) return { tagSlot: 0, content: 0 };
  const family =
    getComputedStyle(document.documentElement).getPropertyValue("--font-ui").trim() || "sans-serif";
  context.font = `600 11px ${family}`;
  const tagSlot = Math.ceil(
    Math.max(
      ...items.map((item) =>
        item.tags.reduce(
          (sum, tag, i) =>
            sum + (i > 0 ? TAG_GAP : 0) + context.measureText(tag).width + TAG_CHROME,
          0,
        ),
      ),
    ),
  );
  context.font = `600 15px ${family}`;
  const title = Math.max(...items.map((item) => context.measureText(item.title).width));
  return { tagSlot, content: (tagSlot > 0 ? tagSlot + TAG_GAP : 0) + title };
}

/** Switches between issues and PRs. */
function KindSwitch({
  kind,
  onKindChange,
}: {
  kind: ItemKind;
  onKindChange: (kind: ItemKind) => void;
}) {
  return (
    <div
      className="kind-switch"
      role="group"
      aria-label="Item type (press i for issues, p for PRs)"
    >
      {(["issues", "prs"] as const).map((k) => (
        <button
          key={k}
          type="button"
          aria-pressed={kind === k}
          className={kind === k ? "selected" : undefined}
          onClick={() => onKindChange(k)}
        >
          {k === "issues" ? "Issues" : "PRs"}
        </button>
      ))}
    </div>
  );
}

/**
 * The list for the current view. Filter, selection, and search state live here,
 * and reset to their initial state when the tab, kind, or view changes (`key` changes).
 * Only the sidebar selection, pinned repositories, and column settings (useColumnSettings) are reloaded from the values saved per tab.
 */
function SectionPane({
  owner,
  data,
  views,
  activeView,
  refocusViewRef,
  kind,
  now,
  refreshing,
  keyboardEnabled,
  editing,
  advance,
  onEditCell,
  onAdvance,
  onNextItem,
  onPrefetchChoices,
  onKindChange,
  onStepSection,
  onSelectView,
  onEditView,
  onAddView,
  onNewIssue,
  onRefresh,
  onError,
}: {
  /** Owner of the tab. The sidebar selection, pinned repositories, and column settings are saved per tab. */
  owner: string;
  data: SectionData | null;
  /** Views of the tab for `kind`. */
  views: readonly ViewSummary[];
  activeView: ViewSummary;
  refocusViewRef: RefObject<boolean>;
  kind: ItemKind;
  now: Date;
  refreshing: boolean;
  /** While a dialog or the cell editor is open, the list's keyboard shortcuts are disabled. */
  keyboardEnabled: boolean;
  /** The cell whose editor is open, with the changes made so far. */
  editing: CellEdit | null;
  /** The row to open the editor of, as soon as the change to the previous one is drawn. */
  advance: Advance | null;
  onEditCell: (edit: CellEdit) => void;
  /** Called with `null` once `advance` is handled, whether or not there was a cell to open. */
  onAdvance: (advance: Advance | null) => void;
  /** Tells which row "Next" goes to while an editor is open (`null` if there is none). */
  onNextItem: (item: Item | null) => void;
  /** The pointer stays on a cell that can be changed. */
  onPrefetchChoices: (item: Item, field: EditField) => void;
  onKindChange: (kind: ItemKind) => void;
  onStepSection: (delta: 1 | -1) => void;
  onSelectView: (name: string) => void;
  onEditView: () => void;
  onAddView: () => void;
  /** Opens the dialog for creating an issue, starting with this repository (`owner/name`; `null` if not narrowed to one). */
  onNewIssue: (repository: string | null) => void;
  onRefresh: () => void;
  onError: (error: AppError) => void;
}) {
  /** What the user last selected in the sidebar. `null` if nothing has been selected in this tab yet. */
  const [savedFilter, setSavedFilter] = useState<RepoFilter | null>(() =>
    parseRepoFilter(readOwnerStorage(REPO_FILTER_KEY, owner)),
  );
  /** Shown instead while `savedFilter` has no rows. Never saved, so the user's selection comes back with its rows. */
  const [substituteFilter, setSubstituteFilter] = useState<RepoFilter | null>(null);
  /** Repositories pinned to the top of the sidebar, in the order they were pinned. */
  const [pinnedRepos, setPinnedRepos] = useState<readonly string[]>(() =>
    parseRepoPins(readOwnerStorage(PINNED_REPOS_KEY, owner)),
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** Whether the detail panel for the selected row is open. While open, its content follows the selected row. */
  const [detailOpen, setDetailOpen] = useState(false);
  /** Title filter. `null` means the search field is closed. */
  const [search, setSearch] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  /** Selected with j / k, so move focus to the selected row (keeping the focus ring and selection styling in one place). */
  const focusSelected = useRef(false);
  /** Visible width of the table. Used to decide whether to pin columns. */
  const [listWidth, setListWidth] = useState(0);
  /** Number of columns hidden to the right that become visible on horizontal scroll (shown as "+N →" inside the pinned Updated). */
  const [moreEnd, setMoreEnd] = useState(0);
  /** Number of columns hidden under the left-pinned title (shown as "← +N" right of the title column name). */
  const [moreStart, setMoreStart] = useState(0);
  /** The column partly visible at the right edge, and whether to hide it (when the visible width is insufficient). */
  const [edgeColumn, setEdgeColumn] = useState<ColumnId | null>(null);
  const [edgeHidden, setEdgeHidden] = useState(false);
  const columnSettings = useColumnSettings(owner);
  /**
   * Column filters (labels, author, assignees, reviewers). Within a column, rows match any of the selected values;
   * across columns, filters are combined with AND. Applied on top of the view's own conditions, and cleared on switching views.
   */
  const { filters, setFilter: setColumnFilter } = columnSettings;

  const items = useMemo(() => data?.items ?? [], [data]);
  const tree = useMemo(
    () => buildRepoTree(items, data?.repoOrder, pinnedRepos),
    [items, data, pinnedRepos],
  );
  // If the saved owner/repository has no rows, show the top repository until it has some again.
  const activeFilter = useMemo(
    () => resolveFilter(tree, savedFilter, substituteFilter),
    [tree, savedFilter, substituteFilter],
  );
  // Remember the substitute during render (like selectedForNumber below), so it stays when a refresh changes the order.
  // The "all" returned for an empty list is not a substitute.
  const nextSubstitute = tree.length === 0 || activeFilter === savedFilter ? null : activeFilter;
  if (nextSubstitute !== substituteFilter) setSubstituteFilter(nextSubstitute);
  /** Select in the sidebar. The only place that changes the saved selection. */
  const selectFilter = (next: RepoFilter) => {
    setSavedFilter(next);
    writeOwnerStorage(REPO_FILTER_KEY, owner, next);
  };
  const togglePin = (fullName: string) => {
    const next = toggleRepoPin(pinnedRepos, fullName);
    setPinnedRepos(next);
    writeOwnerStorage(PINNED_REPOS_KEY, owner, next);
  };
  // Decide from all rows in the section so columns don't appear or disappear with filtering.
  const showStatus = useMemo(() => items.some(hasStatus), [items]);
  const columns = useMemo(
    () => visibleColumns(showStatus, columnSettings.hidden, kind === "prs", columnSettings.order),
    [showStatus, columnSettings.hidden, kind, columnSettings.order],
  );
  const columnIds = useMemo(() => columns.map((c) => c.id), [columns]);
  // Rows filtered by repository and title. Label options are collected from these rows.
  const filteredItems = useMemo(
    () =>
      items.filter((item) => matchesFilter(item, activeFilter) && matchesTitle(item, search ?? "")),
    [items, activeFilter, search],
  );
  // While a column is hidden, its clear button isn't visible, so don't filter by that column.
  const activeFilters = useMemo<ColumnFilters>(
    () =>
      Object.fromEntries(
        FILTER_COLUMNS.filter((column) => columnIds.includes(column)).map((column) => [
          column,
          filters[column] ?? NO_SELECTION,
        ]),
      ),
    [filters, columnIds],
  );
  const filtering = Object.values(activeFilters).some((selected) => selected.size > 0);
  // Each column's options and counts are collected from rows that pass the other columns' filters (so options that would yield 0 rows are visible).
  const filterChoices = useMemo(
    () =>
      Object.fromEntries(
        FILTER_COLUMNS.map((column) => [
          column,
          filterOptions(
            filteredItems.filter((item) => matchesFilters(item, activeFilters, column)),
            column,
            filters[column] ?? NO_SELECTION,
          ),
        ]),
      ),
    [filteredItems, activeFilters, filters],
  );
  // While the sorted column is hidden (e.g. viewing a PR-only column in the issue list),
  // you can't see which column is sorting, so use the original order (most recently updated first).
  const sort =
    columnSettings.sort && columnIds.includes(columnSettings.sort.column)
      ? columnSettings.sort
      : null;
  // While searching by `#number`, closeness to the typed number (sortByNumber) takes priority over column sorting.
  const searchedNumber = numberQuery(search ?? "");
  const visibleItems = useMemo(() => {
    const matched = filteredItems.filter((item) => matchesFilters(item, activeFilters));
    return searchedNumber !== null ? sortByNumber(matched) : sortItems(matched, sort);
  }, [filteredItems, activeFilters, sort, searchedNumber]);
  // `visibleItems` as drawn: the row being edited shows the changes made so far.
  // Applied after filtering and sorting, so the row stays where it is until the editor closes.
  const shownItems = useMemo(
    () => visibleItems.map((item) => previewEdit(item, editing)),
    [visibleItems, editing],
  );
  // Unless narrowed to a single repository (All, or an owner spanning multiple repositories),
  // show the repository name before the title so rows from different repositories can be told apart.
  const showRepo =
    activeFilter.kind === "all"
      ? tree.reduce((sum, owner) => sum + owner.repos.length, 0) > 1
      : activeFilter.kind === "owner" &&
        (tree.find((owner) => owner.owner === activeFilter.owner)?.repos.length ?? 0) > 1;
  // When the typed number changes, select the first row (the one matching the typed number). Enter returns to the list; Enter again opens it.
  // If the list refreshes while the number stays the same, don't change the row reselected with j / k.
  // Update by comparing with the previous number during render rather than in an effect (React's recommendation; avoids an extra render).
  const [selectedForNumber, setSelectedForNumber] = useState<string | null>(null);
  if (searchedNumber !== selectedForNumber) {
    setSelectedForNumber(searchedNumber);
    if (searchedNumber !== null) setSelectedId(visibleItems[0]?.id ?? null);
  }
  const selectedIndex = visibleItems.findIndex((item) => item.id === selectedId);

  /**
   * The selected issue / PR, if it was merged, closed or reopened in the detail panel, and where its row is. When the row
   * disappears, the panel keeps showing it until another row is selected, so that what was closed can be reopened. Forgotten
   * when the row is only hidden by a filter: the panel closes then, and must not open by itself once the row disappears.
   */
  const [changedItem, setChangedItem] = useState<{ item: Item; index: number } | null>(null);
  if (changedItem) {
    // Updated during render, like selectedForNumber above.
    const row = visibleItems[selectedIndex];
    if (changedItem.item.id !== selectedId) setChangedItem(null);
    else if (row) {
      if (row !== changedItem.item || selectedIndex !== changedItem.index)
        setChangedItem({ item: row, index: selectedIndex });
    } else if (items.some((item) => item.id === selectedId)) setChangedItem(null);
  }
  /** `changedItem` once its row has disappeared. */
  const removedItem = selectedIndex < 0 && changedItem?.item.id === selectedId ? changedItem : null;

  // Width that fits the longest title. Measured over all rows in the section so the column width doesn't shift with filtering.
  // If it can't be measured, no cap (decided by the fraction of the table width).
  // The tag slot is also measured over all rows in the section so its width doesn't shift with filtering.
  const titleCell = useMemo(() => measureTitleCell(items), [items]);
  const titleFit =
    titleCell.content > 0 ? Math.ceil(titleCell.content + TITLE_CELL_PADDING) : Infinity;
  const hasTags = useMemo(() => items.some((item) => item.tags.length > 0), [items]);
  // Width of Updated when columns are hidden to the right (fits "+N →", the column name, and the direction arrow when sorting).
  // The N in "+N →" can grow up to the number of columns excluding the pinned ones (number, title, Updated).
  const hintDigits = String(Math.max(1, columns.length - 3)).length;
  const updatedHint =
    UPDATED_WITH_HINT +
    (hintDigits - 1) * HINT_DIGIT_WIDTH +
    (sort?.column === "updated" ? SORT_ICON_WIDTH : 0);
  // Unless resized, the title column is wide enough for the longest title (capped at the default width and half the table width).
  const widths = useMemo<ColumnWidths>(() => {
    if (columnSettings.widths.title !== undefined || listWidth <= 0) return columnSettings.widths;
    const fallback = columnWidth({}, "title");
    // From the width excluding columns left of the title and the right-pinned Updated, leave room for the next column.
    const saved = columnSettings.widths;
    const titleAt = columns.findIndex((c) => c.id === "title");
    const before = columns.slice(0, titleAt).reduce((sum, c) => sum + columnWidth(saved, c.id), 0);
    const after = columns.slice(titleAt + 1);
    const updated = after.some((c) => c.id === "updated")
      ? Math.max(columnWidth(saved, "updated"), updatedHint)
      : 0;
    // Width up to just before Updated. If leaving NEXT_COLUMN_MIN for the next column would make the title narrower than its minimum
    // (narrow window), move the next column into "+N →" and widen the title up to Updated, prioritizing the full text.
    const fill = listWidth - before - updated;
    const room = after.some((c) => c.id !== "updated") ? fill - NEXT_COLUMN_MIN : Infinity;
    const flex =
      room >= TITLE_FLEX_MIN
        ? Math.min(Math.round(listWidth * TITLE_FLEX_RATIO), titleFit, room)
        : Math.min(titleFit, fill);
    return {
      ...columnSettings.widths,
      title: Math.min(fallback, Math.max(TITLE_FLEX_MIN, flex)),
    };
  }, [columnSettings.widths, listWidth, titleFit, columns, updatedHint]);

  // So you can tell which row it is while scrolling horizontally, pin the number and title to the left and Updated to the right.
  // The column order doesn't change. Don't pin when the pinned columns are too wide relative to the table width.
  const baseWidthOf = (id: ColumnId) => columnWidth(widths, id);
  const titleIndex = columnIds.indexOf("title");
  const numberIndex = columnIds.indexOf("number");
  const pinNumber = numberIndex >= 0 && numberIndex < titleIndex;
  const startWidth = baseWidthOf("title") + (pinNumber ? baseWidthOf("number") : 0);
  const pinStart = listWidth > 0 && startWidth <= listWidth * PIN_START_RATIO;
  // When the table doesn't fit in the visible width, widen Updated to fit "+N →" inside the column.
  const updatedWithHint = Math.max(baseWidthOf("updated"), updatedHint);
  const pinEnd =
    listWidth > 0 &&
    columnIds.includes("updated") &&
    (pinStart ? startWidth : 0) + updatedWithHint <= listWidth * PIN_END_RATIO;
  const tableWidth = columns.reduce((sum, c) => sum + baseWidthOf(c.id), 0) + ROW_END_PADDING;
  const overflows = listWidth > 0 && tableWidth > listWidth;
  const layoutWidths = useMemo<ColumnWidths>(
    () => (pinEnd && overflows ? { ...widths, updated: updatedWithHint } : widths),
    [pinEnd, overflows, widths, updatedWithHint],
  );
  const widthOf = (id: ColumnId) => columnWidth(layoutWidths, id);
  const gridColumns = gridTemplate(columns, layoutWidths);
  const tableStyle = {
    "--grid-columns": gridColumns,
    "--pin-title-left": `${pinNumber ? widthOf("number") : 0}px`,
    "--tag-slot": `${titleCell.tagSlot}px`,
  } as CSSProperties;
  // The shadows at pinned-column boundaries are drawn once each on the frame outside the table (so per-row shadows don't look like boxes or vertical stripes).
  const frameStyle = {
    "--pin-start-width": `${(pinNumber ? widthOf("number") : 0) + widthOf("title")}px`,
    "--pin-end-width": `${widthOf("updated")}px`,
  } as CSSProperties;
  const listClass = [
    "list",
    pinStart ? "pin-start" : "",
    pinStart && pinNumber ? "pin-number" : "",
    pinEnd ? "pin-end" : "",
    columnSettings.wrapped.has("title") ? "wrap-title" : "",
    columnSettings.wrapped.has("labels") ? "wrap-labels" : "",
  ]
    .filter(Boolean)
    .join(" ");

  /**
   * Write the horizontal scroll position to attributes to toggle the pinned-column shadows (without re-rendering).
   * Also check the number of columns hidden left/right and the column partly visible at the right edge (re-render only when they change).
   * The visible width of the partly visible column goes into the CSS variable --edge-clip (its header and content are fitted to this width).
   */
  const updateScrollEdges = useCallback(() => {
    const list = listRef.current;
    if (!list) return;
    const scrolledStart = list.scrollLeft > 0;
    const moreEndColumns = list.scrollLeft + list.clientWidth < list.scrollWidth - 1;
    list.dataset.scrolledStart = String(scrolledStart);
    list.dataset.moreEnd = String(moreEndColumns);
    // Pinned-column shadows (drawn on the frame outside the table). Pull the right shadow inward by the vertical scrollbar width.
    const frame = list.parentElement;
    if (frame) {
      frame.dataset.shadowStart = String(list.classList.contains("pin-start") && scrolledStart);
      frame.dataset.shadowEnd = String(list.classList.contains("pin-end") && moreEndColumns);
      frame.style.setProperty("--scrollbar", `${list.offsetWidth - list.clientWidth}px`);
      // Shadows extend only as far as the rows (so vertical lines don't extend into empty space when rows don't fill the height).
      // The bottom of the table content (header row, all rows, the 0-items text) as seen at the current vertical scroll position.
      const last = list.lastElementChild;
      const contentBottom = last instanceof HTMLElement ? last.offsetTop + last.offsetHeight : 0;
      const shadowHeight = Math.min(contentBottom - list.scrollTop, list.clientHeight);
      frame.style.setProperty("--shadow-height", `${Math.max(0, shadowHeight)}px`);
    }
    const header = list.querySelector<HTMLElement>(".list-header");
    const pinned = (className: string, selector: string) =>
      list.classList.contains(className)
        ? (header?.querySelector<HTMLElement>(selector) ?? null)
        : null;
    const pinnedEnd = pinned("pin-end", ".cell-updated");
    const pinnedTitle = pinned("pin-start", ".cell-title");
    const pinnedNumber = pinned("pin-number", ".cell-number");
    const endEdge = (pinnedEnd ?? list).getBoundingClientRect()[pinnedEnd ? "left" : "right"];
    const startEdge =
      pinnedTitle && list.scrollLeft > 0 ? pinnedTitle.getBoundingClientRect().right : -Infinity;
    let hiddenEnd = 0;
    let hiddenStart = 0;
    let edge: { id: ColumnId; visible: number; hidden: boolean } | null = null;
    for (const cell of header?.querySelectorAll<HTMLElement>("[data-column]") ?? []) {
      if (cell === pinnedEnd || cell === pinnedTitle || cell === pinnedNumber) continue;
      // Partly visible columns are drawn narrowed, so the right edge is computed from the left edge and the column width (data-width).
      const left = cell.getBoundingClientRect().left;
      const right = left + Number(cell.dataset.width ?? 0);
      if ((left + right) / 2 < startEdge) {
        // A column at least half hidden under the left title.
        hiddenStart++;
      } else if (left >= endEdge - 0.5) {
        hiddenEnd++;
      } else if (right > endEdge + 0.5) {
        const id = cell.dataset.column as ColumnId;
        const min = edgeMinVisible(id);
        edge = { id, visible: Math.floor(endEdge - left), hidden: endEdge - left < min };
        if (edge.hidden) hiddenEnd++;
      }
    }
    if (edge) list.style.setProperty("--edge-clip", `${edge.visible}px`);
    setEdgeColumn(edge?.id ?? null);
    setEdgeHidden(edge?.hidden ?? false);
    setMoreEnd(hiddenEnd);
    setMoreStart(hiddenStart);
  }, []);

  /** When "+N →" / "← +N" is clicked, scroll right (left) so the hidden columns become visible. */
  const scrollColumns = useCallback((direction: 1 | -1) => {
    const list = listRef.current;
    if (!list) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    list.scrollBy({
      left: direction * list.clientWidth * 0.6,
      behavior: reduce ? "auto" : "smooth",
    });
  }, []);

  const hasList = items.length > 0;
  // Measure widths before paint so the table isn't briefly visible before columns are pinned.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    setListWidth(list.clientWidth);
    const observer = new ResizeObserver(() => {
      setListWidth(list.clientWidth);
      updateScrollEdges();
    });
    observer.observe(list);
    // When the number or height of rows changes, the shadow height (as far as the rows go) changes.
    const body = list.querySelector(".list-body");
    if (body) observer.observe(body);
    return () => observer.disconnect();
  }, [hasList, updateScrollEdges]);

  // When column widths, order, or pinning change, whether more columns remain to the right changes.
  useEffect(() => updateScrollEdges(), [updateScrollEdges, gridColumns, listClass]);

  // Keep the selected row visible. When selected with j / k, also move focus to that row.
  useEffect(() => {
    if (selectedIndex < 0) return;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-index="${selectedIndex}"]`);
    row?.scrollIntoView({ block: "nearest" });
    if (focusSelected.current) {
      focusSelected.current = false;
      row?.querySelector<HTMLElement>(".row")?.focus({ preventScroll: true });
    }
  }, [selectedIndex]);

  /** When number search starts from a digit key, put the input's cursor at the end (so more digits can be typed). */
  const caretToEnd = useRef(false);

  useEffect(() => {
    if (search === null) return;
    const input = searchRef.current;
    input?.focus();
    if (input && caretToEnd.current) {
      caretToEnd.current = false;
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }, [search]);

  // The handlers passed to every row are kept stable, so that moving the selection doesn't redraw all rows (ItemRow is memoized).
  /** Open `url` (a github.com URL) in the browser. */
  const openUrl = useCallback(
    async (url: string) => {
      const result = await commands.openUrl(url);
      if (result.status === "error") onError(result.error);
    },
    [onError],
  );

  /** Select `item`'s row and open `url` in the browser (defaults to the row's URL; for a Linked marker, the linked item's URL). */
  const open = useCallback(
    (item: Item, url = item.url) => {
      setSelectedId(item.id);
      void openUrl(url);
    },
    [openUrl],
  );

  /** Select `item`'s row and open the detail panel. */
  const openDetail = useCallback((item: Item) => {
    setSelectedId(item.id);
    setDetailOpen(true);
  }, []);

  const visibleItemsRef = useLatest(visibleItems);
  /** Select `item`'s row and open the editor of one of its cells. `order` is given while going through the rows with "Next". */
  const editCell = useCallback(
    (item: Item, field: EditField, anchor: HTMLElement, order?: readonly string[]) => {
      setSelectedId(item.id);
      onEditCell({
        owner,
        kind,
        item,
        field,
        anchor,
        delta: EMPTY_DELTA,
        order: order ?? visibleItemsRef.current.map((i) => i.id),
        reads: 0,
      });
    },
    [onEditCell, owner, kind, visibleItemsRef],
  );

  const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hoverCell = useCallback(
    (item: Item, field: EditField | null) => {
      clearTimeout(hoverTimer.current);
      if (field === null) return;
      hoverTimer.current = setTimeout(() => onPrefetchChoices(item, field), HOVER_MS);
    },
    [onPrefetchChoices],
  );
  useEffect(() => () => clearTimeout(hoverTimer.current), []);

  const editingOrder = editing?.order;
  const editingItemId = editing?.item.id;
  const editingField = editing?.field;
  const nextItem = useMemo(
    () =>
      editingOrder && editingItemId !== undefined && editingField
        ? nextEditable(editingOrder, editingItemId, visibleItems, editingField)
        : null,
    [editingOrder, editingItemId, editingField, visibleItems],
  );
  // The editor is outside this component. Told before paint, so the button never shows a row that is gone.
  useLayoutEffect(() => {
    onNextItem(nextItem);
    return () => onNextItem(null);
  }, [nextItem, onNextItem]);

  // "Next" was pressed: the list is already drawn with the change just made, so open the editor where the row is now.
  useLayoutEffect(() => {
    if (!advance) return;
    onAdvance(null);
    const { itemId, field, order } = advance;
    const item =
      visibleItems.find((i) => i.id === itemId && editableField(i, field) !== null) ??
      nextEditable(order, itemId, visibleItems, field);
    if (!item) return;
    const row = listRef.current?.querySelector<HTMLElement>(
      `[data-index="${visibleItems.indexOf(item)}"]`,
    );
    const anchor = row?.querySelector<HTMLElement>(`.cell-edit[data-field="${field}"]`);
    if (!row || !anchor) return;
    // Rows outside the visible area aren't laid out. Lay this one out now, since the editor is placed next to its cell.
    row.style.setProperty("content-visibility", "visible");
    row.scrollIntoView({ block: "nearest" });
    editCell(item, field, anchor, order);
  }, [advance, onAdvance, visibleItems, editCell]);

  const selectItem = useCallback((item: Item) => setSelectedId(item.id), []);

  /** The row shown in the detail panel (the selected row; closes if filtering removes it from the list, unless it is `removedItem`). */
  const detailItem = detailOpen ? (shownItems[selectedIndex] ?? removedItem?.item ?? null) : null;

  /** Move focus to the list's selected row (or the first row if none) (when → is pressed in the sidebar). */
  const focusList = () => {
    // If the selected row disappeared, go to the one that took its place.
    const index =
      selectedIndex >= 0
        ? selectedIndex
        : removedItem
          ? indexAfterRemoval(removedItem.index, visibleItems.length)
          : 0;
    const item = visibleItems[index];
    if (!item) return;
    if (index === selectedIndex) {
      listRef.current
        ?.querySelector<HTMLElement>(`[data-index="${index}"] .row`)
        ?.focus({ preventScroll: true });
    } else {
      focusSelected.current = true;
      setSelectedId(item.id);
    }
  };

  /** The row whose cell was edited last, and where it is. */
  const editedRow = useRef<{ id: string; index: number } | null>(null);
  // Going on to the next row counts as editing, so focus and selection aren't restored in between.
  const editingId = editing?.item.id ?? advance?.itemId ?? null;
  const wasEditing = useRef(false);
  const focusListRef = useLatest(focusList);
  useEffect(() => {
    if (editingId !== null) {
      wasEditing.current = true;
    } else if (wasEditing.current) {
      wasEditing.current = false;
      focusListRef.current();
      // Closed by pressing outside: the press itself then takes focus away from the row, so give it back afterwards
      // (unless another control was pressed).
      const timer = setTimeout(() => {
        if (document.activeElement === document.body) focusListRef.current();
      });
      return () => clearTimeout(timer);
    }
  }, [editingId, focusListRef]);

  // The change may make the edited row leave the view. Then select the row that took its place, so j / k continue from there.
  useEffect(() => {
    if (editingId !== null && editedRow.current?.id !== editingId) {
      editedRow.current = { id: editingId, index: 0 };
    }
    const edited = editedRow.current;
    if (!edited) return;
    if (edited.id !== selectedId) {
      editedRow.current = null;
    } else if (selectedIndex >= 0) {
      edited.index = selectedIndex;
    } else if (removedItem) {
      // It left because of what was done in the detail panel, which stays open.
      editedRow.current = null;
    } else if (editingId === null) {
      editedRow.current = null;
      // Don't take focus from another control.
      focusSelected.current = document.activeElement === document.body;
      setSelectedId(visibleItems[indexAfterRemoval(edited.index, visibleItems.length)]?.id ?? null);
    }
  }, [editingId, selectedId, selectedIndex, visibleItems, removedItem]);

  const newIssue = () => onNewIssue(activeFilter.kind === "repo" ? activeFilter.fullName : null);

  useKeyboard((action) => {
    switch (action.kind) {
      case "move": {
        const next = removedItem
          ? moveFromRemoved(removedItem.index, action.delta, visibleItems.length)
          : moveSelection(selectedIndex, action.delta, visibleItems.length);
        if (next >= 0 && next === selectedIndex) {
          // Even when stopped at the end, move focus to the selected row (so no ring stays on another control).
          listRef.current
            ?.querySelector<HTMLElement>(`[data-index="${next}"] .row`)
            ?.focus({ preventScroll: true });
          break;
        }
        focusSelected.current = true;
        setSelectedId(visibleItems[next]?.id ?? null);
        break;
      }
      case "openDetail": {
        const item = visibleItems[selectedIndex] ?? removedItem?.item;
        if (!item) break;
        // If the detail panel already shows this row, pressing Enter again opens GitHub.
        if (detailItem?.id === item.id) open(item);
        else openDetail(item);
        break;
      }
      case "openInBrowser": {
        const item = visibleItems[selectedIndex] ?? detailItem;
        if (item) open(item);
        break;
      }
      case "dismiss":
        // Close the detail panel if open; otherwise clear the filter.
        if (detailItem) {
          // If focus is inside the panel, return it to the list's selected row before closing (so focus isn't lost).
          if (isInDetail(document.activeElement)) focusList();
          setDetailOpen(false);
        } else setSearch(null);
        break;
      case "setItemKind":
        if (action.itemKind !== kind) onKindChange(action.itemKind);
        break;
      case "focusSidebar":
        // While the detail panel is open, ← doesn't move to the sidebar.
        if (!detailItem) focusSidebar();
        break;
      case "stepSection":
        onStepSection(action.delta);
        break;
      case "refresh":
        onRefresh();
        break;
      case "newIssue":
        if (kind === "issues") newIssue();
        break;
      case "search":
        if (search === null) setSearch("");
        else searchRef.current?.focus();
        break;
      case "clearSearch":
        setSearch(null);
        break;
      case "searchNumber":
        // Pressing a digit while operating the list starts a number search from that digit (replacing the current query).
        caretToEnd.current = true;
        if (search === `#${action.digit}`) {
          // The effect above doesn't run if the value doesn't change, so restore focus here.
          caretToEnd.current = false;
          const input = searchRef.current;
          input?.focus();
          input?.setSelectionRange(input.value.length, input.value.length);
        } else {
          setSearch(`#${action.digit}`);
        }
        break;
    }
  }, keyboardEnabled);

  const sectionError = data?.error && !isConnectionError(data.error) ? data.error : null;

  return (
    <>
      <header className="toolbar">
        <KindSwitch kind={kind} onKindChange={onKindChange} />
        <ViewBar
          views={views}
          activeName={activeView.view.name}
          kind={kind}
          refocusRef={refocusViewRef}
          onSelect={onSelectView}
          onEdit={onEditView}
          onAdd={onAddView}
        />
        {search !== null && (
          <input
            ref={searchRef}
            className="search"
            type="search"
            placeholder="Filter by title or #number"
            aria-label="Filter by title or #number"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              // ⌘+Backspace clears the contents and closes (in full screen, macOS receives Esc first and exiting
              // full screen takes priority, so provide another key that also works inside the field).
              if (e.key === "Escape" || (e.key === "Backspace" && e.metaKey)) {
                e.preventDefault();
                setSearch(null);
              } else if (e.key === "Enter" || e.key === "ArrowDown") {
                // Return to the list's keyboard shortcuts.
                e.preventDefault();
                focusSelected.current = true;
                setSelectedId(visibleItems[0]?.id ?? null);
                e.currentTarget.blur();
              }
            }}
          />
        )}
        <span className="spacer" />
        {kind === "issues" && (
          <button
            type="button"
            className="toolbar-button new-issue-button"
            title="New issue (n)"
            onClick={newIssue}
          >
            <PlusIcon />
            New issue
          </button>
        )}
        <ColumnMenu
          hidden={columnSettings.hidden}
          wrapped={columnSettings.wrapped}
          order={columnSettings.order}
          isPrList={kind === "prs"}
          onToggle={columnSettings.toggleColumn}
          onToggleWrap={columnSettings.toggleWrap}
          onResetOrder={columnSettings.resetOrder}
        />
        <button
          type="button"
          className="refresh icon-button"
          onClick={onRefresh}
          disabled={refreshing}
          aria-label={refreshing ? "Refreshing" : "Refresh"}
          title={refreshing ? "Refreshing…" : "Refresh (r)"}
        >
          <RefreshIcon spinning={refreshing} />
        </button>
      </header>

      {sectionError && (
        <p className="error" role="alert">
          {errorMessage(sectionError)}
        </p>
      )}

      {data?.truncated && (
        <p className="notice">
          GitHub returns only the 1,000 most recently updated {KIND_LABEL[kind]} per search, so
          older ones may be missing from this view.
        </p>
      )}

      <div className="body">
        {/* Nebula glow (decorative; dark only). */}
        <div className="nebula" aria-hidden="true" />
        {items.length > 0 && (
          <RepoSidebar
            tree={tree}
            total={items.length}
            filter={activeFilter}
            onSelect={selectFilter}
            onTogglePin={togglePin}
            onFocusList={focusList}
          />
        )}

        {/* Table. Even with 0 items after filtering, keep the header (with the button that clears the label filter). */}
        {items.length > 0 && (
          <div className="list-pane">
            <div className="list-frame" style={frameStyle}>
              <div
                className={listClass}
                ref={listRef}
                style={tableStyle}
                onScroll={updateScrollEdges}
                onKeyDown={(e) => {
                  // While the detail panel is open, ←→ pressed on a row doesn't scroll the table horizontally
                  // (stopping it here would also stop the window-wide ← shortcut that moves to the sidebar).
                  // → moves into the detail panel (so ↑↓ can scroll inside the panel).
                  if (
                    detailItem &&
                    !e.shiftKey &&
                    (e.key === "ArrowLeft" || e.key === "ArrowRight") &&
                    e.target instanceof Element &&
                    e.target.closest(".row")
                  ) {
                    e.preventDefault();
                    if (e.key === "ArrowRight") focusDetail();
                  }
                }}
              >
                <ListHeader
                  columns={columns}
                  widths={layoutWidths}
                  sort={sort}
                  onResize={columnSettings.setWidth}
                  onReset={columnSettings.resetWidth}
                  onReorder={columnSettings.reorder}
                  onSort={columnSettings.toggleSort}
                  moreEnd={moreEnd}
                  onMoreEnd={() => scrollColumns(1)}
                  moreStart={moreStart}
                  onMoreStart={() => scrollColumns(-1)}
                  edgeColumn={edgeColumn}
                  edgeHidden={edgeHidden}
                  actions={Object.fromEntries(
                    FILTER_COLUMNS.map((column) => [
                      column,
                      <ColumnFilter
                        key={column}
                        column={column}
                        options={filterChoices[column] ?? []}
                        selected={filters[column] ?? NO_SELECTION}
                        onChange={(selected) => setColumnFilter(column, selected)}
                      />,
                    ]),
                  )}
                />
                <ul className="list-body">
                  {shownItems.map((item, index) => (
                    <ItemRow
                      key={item.id}
                      item={item}
                      index={index}
                      selected={index === selectedIndex}
                      tabbable={index === (selectedIndex >= 0 ? selectedIndex : 0)}
                      columns={columnIds}
                      edgeColumn={edgeColumn}
                      edgeHidden={edgeHidden}
                      wrapLabels={columnSettings.wrapped.has("labels")}
                      showRepo={showRepo}
                      now={now}
                      onSelect={selectItem}
                      onOpen={openDetail}
                      onOpenLinked={open}
                      onEdit={editCell}
                      onHoverCell={hoverCell}
                      editingField={editing?.item.id === item.id ? editing.field : null}
                      tagSlot={hasTags}
                    />
                  ))}
                </ul>
                {visibleItems.length === 0 && (
                  <p className="empty empty-match">
                    {search?.trim() && !filtering ? (
                      <>
                        No {KIND_LABEL[kind]} match “{search}”. Press <kbd>c</kbd> to clear the
                        filter.
                      </>
                    ) : (
                      `No ${KIND_LABEL[kind]} match the current filters.`
                    )}
                  </p>
                )}
              </div>
            </div>
          </div>
        )}

        {detailItem && (
          <DetailPanel
            owner={owner}
            item={detailItem}
            isListed={!removedItem}
            now={now}
            onClose={() => {
              if (isInDetail(document.activeElement)) focusList();
              setDetailOpen(false);
            }}
            onOpenUrl={(url) => void openUrl(url)}
            onFocusList={focusList}
            onChangeState={() => {
              const row = visibleItems[selectedIndex];
              if (row) setChangedItem({ item: row, index: selectedIndex });
            }}
          />
        )}

        {!data && <p className="empty">Loading…</p>}
        {data && items.length === 0 && data.fetchedCount > 0 && (
          <div className="empty clear-sky">
            <p className="clear-sky-title">Nothing matches this view</p>
            <p className="clear-sky-text">
              None of the {data.fetchedCount.toLocaleString()} open {KIND_LABEL[kind]} fetched match
              its labels, people{kind === "issues" ? ", and projects" : ""}.
            </p>
            <button type="button" className="picker-button" onClick={onEditView}>
              Edit view
            </button>
          </div>
        )}
        {data && items.length === 0 && data.fetchedCount === 0 && (
          <div className="empty clear-sky">
            <p className="clear-sky-title">Clear sky</p>
            <p className="clear-sky-text">No open {KIND_LABEL[kind]}.</p>
          </div>
        )}
      </div>
    </>
  );
}

/** A tab that has views, but none for the kind being shown. */
function NoViewsPane({
  kind,
  keyboardEnabled,
  onKindChange,
  onStepSection,
  onAddView,
}: {
  kind: ItemKind;
  keyboardEnabled: boolean;
  onKindChange: (kind: ItemKind) => void;
  onStepSection: (delta: 1 | -1) => void;
  onAddView: () => void;
}) {
  useKeyboard((action) => {
    if (action.kind === "stepSection") onStepSection(action.delta);
    else if (action.kind === "setItemKind") onKindChange(action.itemKind);
  }, keyboardEnabled);

  return (
    <>
      <header className="toolbar">
        <KindSwitch kind={kind} onKindChange={onKindChange} />
      </header>
      <div className="body">
        <div className="nebula" aria-hidden="true" />
        <div className="empty clear-sky">
          <p className="clear-sky-title">No {kind === "issues" ? "issue" : "PR"} views</p>
          <p className="clear-sky-text">
            Create a view to choose which {KIND_LABEL[kind]} to show here. None are fetched until
            then.
          </p>
          <button type="button" className="picker-button primary" onClick={onAddView}>
            New view
          </button>
        </div>
      </div>
    </>
  );
}

/** Stars of the not-yet-observed constellation drawn to the right of the onboarding screen (coordinates in a 400×400 viewBox). */
const UNOBSERVED_STARS: readonly [number, number][] = [
  [118, 160],
  [184, 112],
  [266, 150],
  [292, 236],
  [206, 276],
  [132, 246],
];

/**
 * Illustration on the right half of the onboarding screen. Dotted stars and lines (a constellation not yet observed) inside a dotted ring (a finder's field of view).
 * Decorative, so it isn't read aloud.
 */
function UnobservedChart() {
  const [cx, cy] = [200, 200];
  return (
    <svg className="setup-chart" viewBox="0 0 400 400" aria-hidden="true" focusable="false">
      <circle className="setup-chart-ring" cx={cx} cy={cy} r={186} />
      <circle className="setup-chart-ring faint" cx={cx} cy={cy} r={124} />
      {[0, 90, 180, 270].map((angle) => {
        const rad = (angle * Math.PI) / 180;
        return (
          <line
            key={angle}
            className="setup-chart-tick"
            x1={cx + Math.cos(rad) * 192}
            y1={cy + Math.sin(rad) * 192}
            x2={cx + Math.cos(rad) * 172}
            y2={cy + Math.sin(rad) * 172}
          />
        );
      })}
      <polyline
        className="setup-chart-line"
        points={UNOBSERVED_STARS.map(([x, y]) => `${x},${y}`).join(" ")}
      />
      {UNOBSERVED_STARS.map(([x, y]) => (
        <circle key={`${x}-${y}`} className="setup-chart-star" cx={x} cy={y} r={9} />
      ))}
    </svg>
  );
}

/** A tab whose repositories haven't been chosen yet. Nothing is fetched until they are chosen. */
function SetupPane({
  section,
  keyboardEnabled,
  onStepSection,
  onChoose,
  onHide,
}: {
  section: SectionSummary;
  keyboardEnabled: boolean;
  onStepSection: (delta: 1 | -1) => void;
  onChoose: () => void;
  onHide: () => void;
}) {
  useKeyboard((action) => {
    if (action.kind === "stepSection") onStepSection(action.delta);
  }, keyboardEnabled);

  return (
    <div className="setup">
      <UnobservedChart />
      <p className="setup-eyebrow">{section.isViewer ? "Account" : "Organization"} · Not set up</p>
      <h2 className="setup-title">{section.title}</h2>
      <p className="setup-text">
        No repositories are selected for this {section.isViewer ? "account" : "organization"}.
        Choose the repositories and the issues / PRs to fetch. Nothing is fetched until then.
      </p>
      <div className="setup-actions">
        <button type="button" className="picker-button primary" onClick={onChoose}>
          Choose repositories
        </button>
        <button
          type="button"
          className="picker-button"
          onClick={onHide}
          title="Hide this tab. You can show it again from the menu at the right end of the tabs"
        >
          Hide this tab
        </button>
      </div>
    </div>
  );
}

function isConnectionError(error: AppError): boolean {
  return error.kind === "ghNotFound" || error.kind === "notLoggedIn" || error.kind === "network";
}

/**
 * Auto-refresh intervals (minutes) selectable in the status bar. Must match `POLL_INTERVAL_CHOICES` on the Rust side
 * (the command rejects any other value).
 */
const POLL_INTERVAL_CHOICES = [5, 10, 15, 20, 30, 45, 60];

/** Status display at the bottom of the screen (API usage, auto-refresh interval, etc.). */
function StatusBar({
  status,
  onPollIntervalChange,
  onRestart,
}: {
  status: Status;
  onPollIntervalChange: (minutes: number) => void;
  onRestart: () => void;
}) {
  // If the config file contains a value not among the choices (e.g. 7 minutes), keep it selectable too.
  const intervals = POLL_INTERVAL_CHOICES.includes(status.pollIntervalMinutes)
    ? POLL_INTERVAL_CHOICES
    : [...POLL_INTERVAL_CHOICES, status.pollIntervalMinutes].sort((a, b) => a - b);
  const rateLimit = status.rateLimit;
  const resetAt = rateLimit ? Date.parse(rateLimit.resetAt) : Number.NaN;
  // Show the share used as a meter (grows as it nears the limit; colored when little is left).
  const usedRatio =
    rateLimit && rateLimit.limit > 0
      ? Math.min(1, Math.max(0, 1 - rateLimit.remaining / rateLimit.limit))
      : 0;
  // One rounded value for both the meter and the text, so they always agree.
  const usedPercent = Math.round(usedRatio * 100);
  return (
    <footer className="statusbar">
      {rateLimit && (
        <span
          className="rate"
          title={[
            `${rateLimit.remaining.toLocaleString()} of ${rateLimit.limit.toLocaleString()} points left this hour.`,
            ...(Number.isNaN(resetAt)
              ? []
              : [`Resets at ${new Date(resetAt).toLocaleTimeString()}.`]),
            `${status.totalCost.toLocaleString()} points used since launch.`,
          ].join(" ")}
        >
          <span className={`meter${usedRatio > 0.8 ? " low" : ""}`} aria-hidden="true">
            <span style={{ inlineSize: `${usedPercent}%` }} />
          </span>
          {/* Show only the share used: raw points look like a count of issues / PRs. They are in the tooltip, with the unit. */}
          GitHub API usage {usedPercent}%
          {!Number.isNaN(resetAt) &&
            ` · resets ${new Date(resetAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`}
        </span>
      )}
      {status.slowedDown && <span>Rate limit is low; auto-refresh is slowed down</span>}
      <span className="spacer" />
      <span className="update-ready" role="status">
        {status.updateReady && (
          <>
            Skysight {status.updateReady} is ready
            <button type="button" onClick={onRestart}>
              Restart to update
            </button>
          </>
        )}
      </span>
      <ShortcutsMenu />
      <label className="poll-interval" title={`Saved to ${status.configPath}`}>
        Auto-refresh every
        <span className="poll-interval-select">
          <select
            value={status.pollIntervalMinutes}
            onChange={(event) => onPollIntervalChange(Number(event.target.value))}
          >
            {intervals.map((minutes) => (
              <option key={minutes} value={minutes}>
                {minutes} min
              </option>
            ))}
          </select>
          <ChevronIcon />
        </span>
      </label>
    </footer>
  );
}

export default function App() {
  const sky = useSkysight();
  useFocusWrap();
  const now = useNow(60_000);
  /** The tab whose dialog (setup or view editor) is open, and what it edits. */
  const [picker, setPicker] = useState<{ owner: string; target: PickerTarget } | null>(null);
  const pickerSection = sky.sections?.find((section) => section.id === picker?.owner) ?? null;
  const pickerOpen = picker !== null && pickerSection !== null;
  const refocusViewRef = useRef(false);
  /** The cell being edited, and the list it is in. Kept here so the editor stays open whatever happens to the row. */
  const [cellEdit, setCellEdit] = useState<CellEdit | null>(null);
  /** The row "Next" in the cell editor goes to. */
  const [nextItem, setNextItem] = useState<Item | null>(null);
  /** Set from pressing "Next" until the editor of that row is open. */
  const [advance, setAdvance] = useState<Advance | null>(null);
  /** The tab an issue is being created in, and the repository (`owner/name`) it was opened with. */
  const [newIssue, setNewIssue] = useState<{ owner: string; repository: string | null } | null>(
    null,
  );
  const active = sky.activeSection;
  const activeView = sky.activeView;

  const editView = (view: ViewSummary["view"] | null) => {
    if (!active) return;
    setPicker({
      owner: active.id,
      target: { mode: "view", kind: sky.kind, view, base: activeView?.view ?? null },
    });
  };

  const openUrl = async (url: string) => {
    const result = await commands.openUrl(url);
    if (result.status === "error") sky.setError(result.error);
  };

  /** Closes the cell editor and sends what was changed. */
  const sendEdit = (delta: Delta, reading: Promise<ChoicesResult>) => {
    if (!cellEdit) return;
    // Both update the list in the same render, so the old value doesn't show in between.
    setCellEdit(null);
    const { owner, kind, item, field } = cellEdit;
    sky.editItem(owner, kind, item, field, delta, reading);
  };

  // Show only one app-wide error. Priority: failed changes (otherwise the value would go back without explanation) →
  // settings → connection → other actions.
  const editError = sky.error && isEditFailure(sky.error) ? sky.error : null;
  const banner = editError ?? sky.status?.configError ?? sky.status?.connectionError ?? sky.error;
  const noSections = sky.allSections !== null && sky.allSections.length === 0;
  const allHidden = !noSections && sky.sections !== null && sky.sections.length === 0;

  return (
    <main className="app">
      {sky.allSections && sky.allSections.length > 0 && (
        <div className="tabs-bar">
          <span className="brand" aria-hidden="true">
            {/* Image placed in public/. Importing from src/ inlines small images as data: URIs,
                which CSP img-src 'self' then blocks from displaying. */}
            <img
              className="brand-symbol"
              src="/skysight-symbol-32.png"
              srcSet="/skysight-symbol-32.png 1x, /skysight-symbol-64.png 2x"
              width={18}
              height={18}
              alt=""
            />
            Skysight
          </span>
          <SectionTabs
            sections={sky.sections ?? []}
            activeId={sky.activeId}
            countOf={sky.tabCount}
            onSelect={sky.selectSection}
            onReorder={sky.reorderTabs}
          />
          <TabMenu
            sections={sky.allSections}
            onToggle={(owner, hidden) => void sky.setHidden(owner, hidden)}
          />
        </div>
      )}

      {banner && (
        <p className="error" role="alert">
          {errorMessage(banner)}
          {banner.kind === "config" && sky.status && `（${sky.status.configPath}）`}
        </p>
      )}

      {noSections && (
        <p className="empty">
          Your account and organizations appear here once Skysight connects to GitHub.
        </p>
      )}
      {allHidden && (
        <p className="empty">
          All tabs are hidden. Show them again from the menu at the right end of the tabs.
        </p>
      )}
      {active && !isConfigured(active) && (
        <SetupPane
          key={active.id}
          section={active}
          keyboardEnabled={!pickerOpen && !newIssue}
          onStepSection={sky.stepSection}
          onChoose={() => setPicker({ owner: active.id, target: { mode: "setup" } })}
          onHide={() => void sky.setHidden(active.id, true)}
        />
      )}
      {active && isConfigured(active) && !activeView && (
        <NoViewsPane
          kind={sky.kind}
          keyboardEnabled={!pickerOpen && !newIssue}
          onKindChange={sky.setKind}
          onStepSection={sky.stepSection}
          onAddView={() => editView(null)}
        />
      )}
      {active && activeView && (
        <SectionPane
          // Lowercase, so the list isn't reset when the owner changes to GitHub's spelling after launch.
          key={`${active.id.toLowerCase()}:${sky.kind}:${activeView.view.name}`}
          owner={active.id}
          data={sky.data}
          views={active[sky.kind]}
          activeView={activeView}
          refocusViewRef={refocusViewRef}
          kind={sky.kind}
          now={now}
          refreshing={sky.refreshing}
          keyboardEnabled={!pickerOpen && !newIssue && !cellEdit && !advance}
          editing={cellEdit}
          advance={advance}
          onEditCell={setCellEdit}
          onAdvance={setAdvance}
          onNextItem={setNextItem}
          onPrefetchChoices={sky.prefetchChoices}
          onKindChange={sky.setKind}
          onStepSection={sky.stepSection}
          onSelectView={sky.selectView}
          onEditView={() => editView(activeView.view)}
          onAddView={() => editView(null)}
          onNewIssue={(repository) => setNewIssue({ owner: active.id, repository })}
          onRefresh={() => void sky.refresh()}
          onError={sky.setError}
        />
      )}

      {picker && pickerSection && (
        <RepoPicker
          owner={pickerSection.id}
          isViewer={pickerSection.isViewer}
          target={picker.target}
          viewNames={
            picker.target.mode === "view"
              ? pickerSection[picker.target.kind].map((summary) => summary.view.name)
              : []
          }
          onClose={() => setPicker(null)}
          onSetUp={(selection) => sky.setUpOwner(pickerSection.id, selection)}
          onSaveView={(kind, original, view) =>
            sky.saveView(pickerSection.id, kind, original, view)
          }
          onDeleteView={(kind, name) => sky.deleteView(pickerSection.id, kind, name)}
        />
      )}

      {newIssue && (
        <NewIssueDialog
          owner={newIssue.owner}
          repository={newIssue.repository}
          onCreate={(reference, issue) => sky.createIssue(newIssue.owner, reference, issue)}
          onClose={() => setNewIssue(null)}
          onOpenUrl={(url) => void openUrl(url)}
        />
      )}

      {cellEdit && (
        <CellEditor
          key={`${cellEdit.item.id}:${cellEdit.field}`}
          edit={cellEdit}
          remembered={sky.rememberedChoices(cellEdit.item, cellEdit.field)}
          next={nextItem}
          readChoices={sky.readChoices}
          onChange={(delta) => setCellEdit((prev) => prev && { ...prev, delta })}
          onClose={sendEdit}
          onNext={(delta, reading) => {
            sendEdit(delta, reading);
            if (!nextItem) return;
            setAdvance({ itemId: nextItem.id, field: cellEdit.field, order: cellEdit.order });
          }}
          onOpenUrl={(url) => void openUrl(url)}
        />
      )}

      <UndoToast
        notice={sky.undoNotice}
        onUndo={(change) => {
          const cell = sky.undoNotice?.cell;
          void sky.undoEdit(change, cell);
          // The editor of that cell stays open, so read its choices again.
          setCellEdit((prev) =>
            prev && prev.item.id === cell?.itemId && prev.field === cell.field
              ? { ...prev, reads: prev.reads + 1 }
              : prev,
          );
        }}
        onOpenUrl={(url) => void openUrl(url)}
        onDismiss={sky.dismissUndo}
      />

      {sky.status && (
        <StatusBar
          status={sky.status}
          onPollIntervalChange={(minutes) => void sky.setPollInterval(minutes)}
          onRestart={() => void commands.restartApp()}
        />
      )}
    </main>
  );
}
