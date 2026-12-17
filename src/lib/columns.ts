/** List columns. */
export type ColumnId =
  | "number"
  | "status"
  | "checks"
  | "repository"
  | "title"
  | "labels"
  | "linked"
  | "author"
  | "assignees"
  | "reviewers"
  | "milestone"
  | "project"
  | "branch"
  | "changes"
  | "comments"
  | "created"
  | "updated";

export type Column = {
  id: ColumnId;
  /** Header text. */
  label: string;
  /** Name in the menu for choosing visible columns. */
  menuLabel: string;
  /** Default width (px). */
  defaultWidth: number;
  /** Minimum width when resizing by dragging (px). */
  minWidth: number;
  /** Maximum width when resizing by dragging (px). Keeps a column from growing far beyond its content and pushing others out. */
  maxWidth: number;
  /**
   * Alignment of the header and content. Numbers and line counts (digits that should line up) go right; the short-value columns
   * from Linked to Updated (linked numbers, avatars, milestone, comment count, date) are centered; everything else goes left.
   */
  align: "start" | "center" | "end";
  /** Shown only in the PR list. */
  prOnly: boolean;
  /** Shown only in the issue list. */
  issueOnly: boolean;
};

const column = (
  id: ColumnId,
  label: string,
  defaultWidth: number,
  minWidth: number,
  maxWidth: number,
  options: {
    menuLabel?: string;
    align?: Column["align"];
    prOnly?: boolean;
    issueOnly?: boolean;
  } = {},
): Column => ({
  id,
  label,
  menuLabel: options.menuLabel ?? label,
  defaultWidth,
  minWidth,
  maxWidth,
  align: options.align ?? "start",
  prOnly: options.prOnly ?? false,
  issueOnly: options.issueOnly ?? false,
});

/** Maximum width of the Title column (px). Other columns each get a maximum suited to their content. */
export const MAX_COLUMN_WIDTH = 1600;

/*
 * Default widths are close to the minimum that fits the header (11px monospace capitals) and content without truncation,
 * so other columns stay visible to the right of the title even in a 1000px-wide window.
 * Maximums are the width that fits the content snugly plus some slack (so a column never becomes mostly empty space).
 */
export const COLUMNS: readonly Column[] = [
  // A truncated number can read as a different number, so the minimum also fits "#" and 5 digits (12px monospace).
  column("number", "#", 64, 56, 96, { menuLabel: "Number", align: "end" }),
  // PR review state and draft. The state is shown in short form (full name in the title). Nothing to show for issues.
  column("status", "Status", 132, 48, 200, { prOnly: true }),
  // CI status of the PR's latest commit (Passing / Failing / Running). Default fits the header and the sort arrow.
  column("checks", "Checks", 84, 48, 140, { align: "center", prOnly: true }),
  // Name of the repository the row belongs to (owner omitted: each tab is one owner). Placed right before Title.
  column("repository", "Repository", 132, 64, 320),
  column("title", "Title", 440, 120, MAX_COLUMN_WIDTH),
  // Fits the first label (up to 160px) and "+N". The filter button sits to the right of the header.
  column("labels", "Labels", 168, 64, 480),
  // Shows closing PRs in the issue list and closed issues in the PR list.
  column("linked", "Linked", 72, 48, 200, { align: "center" }),
  // People columns default to a width that fits the header and the filter button (30px) without truncation.
  column("author", "Author", 92, 40, 160, { align: "center" }),
  column("assignees", "Assignees", 116, 40, 280, { align: "center" }),
  column("reviewers", "Reviewers", 116, 40, 280, {
    align: "center",
    prOnly: true,
  }),
  column("milestone", "Milestone", 88, 60, 240, { align: "center" }),
  // Name of the GitHub Projects project the issue belongs to. Not fetched for PRs, so shown only in the issue list.
  // Default fits the header and the filter button without truncation.
  column("project", "Project", 132, 64, 320, { issueOnly: true }),
  column("branch", "Branch", 168, 80, 400, { prOnly: true }),
  column("changes", "Changes", 84, 56, 140, {
    align: "end",
    prOnly: true,
  }),
  // The header is just an icon, so center both the header and the count.
  column("comments", "Comments", 48, 40, 96, { align: "center" }),
  // Dates 30+ days ago are shown as a date (`26.09.21`). Default fits the header with its sort arrow.
  // A truncated date can be misread, so the minimum also fits a date (saved narrower widths are widened too).
  column("created", "Created", 80, 72, 140, { align: "center" }),
  column("updated", "Updated", 80, 72, 140, { align: "center" }),
];

/** Default column order. */
export const DEFAULT_ORDER: readonly ColumnId[] = COLUMNS.map((c) => c.id);

/** Columns that cannot be hidden (so it's always clear what you're looking at). */
export const ALWAYS_VISIBLE: ColumnId = "title";

/** Column widths changed by dragging. Unchanged columns are omitted. */
export type ColumnWidths = Partial<Record<ColumnId, number>>;

function findColumn(id: ColumnId): Column | undefined {
  return COLUMNS.find((c) => c.id === id);
}

/** Column alignment (shared by the header row and every row). */
export function columnAlign(id: ColumnId): Column["align"] {
  return findColumn(id)?.align ?? "start";
}

/** Clamps a column width to the column's allowed range. Falls back to the default width if not a number. */
export function clampWidth(id: ColumnId, width: number): number {
  const column = findColumn(id);
  if (!column) return width;
  if (!Number.isFinite(width)) return column.defaultWidth;
  return Math.round(Math.min(column.maxWidth, Math.max(column.minWidth, width)));
}

/** The column's current width (default width if unchanged). */
export function columnWidth(widths: ColumnWidths, id: ColumnId): number {
  const saved = widths[id];
  return saved === undefined ? (findColumn(id)?.defaultWidth ?? 0) : clampWidth(id, saved);
}

/** Columns arranged in `order`. */
export function orderedColumns(order: readonly ColumnId[]): Column[] {
  return order.flatMap((id) => findColumn(id) ?? []);
}

/**
 * Order with column `id` moved before column `beforeId`. Moves it to the end if `beforeId` is `null`.
 * `order` includes hidden columns too (their positions are unchanged).
 */
export function moveColumn(
  order: readonly ColumnId[],
  id: ColumnId,
  beforeId: ColumnId | null,
): ColumnId[] {
  if (id === beforeId || !order.includes(id)) return [...order];
  const rest = order.filter((c) => c !== id);
  const at = beforeId === null ? rest.length : rest.indexOf(beforeId);
  if (at < 0) return [...order];
  rest.splice(at, 0, id);
  return rest;
}

/**
 * Reconciles a saved order with the current columns. Drops unknown columns and duplicates.
 * Columns missing from the order (e.g. added later) go after the column that precedes them in the default order.
 */
export function normalizeOrder(saved: readonly unknown[]): ColumnId[] {
  const known = new Set<string>(DEFAULT_ORDER);
  const order: ColumnId[] = [];
  for (const id of saved) {
    if (typeof id === "string" && known.has(id) && !order.includes(id as ColumnId)) {
      order.push(id as ColumnId);
    }
  }
  DEFAULT_ORDER.forEach((id, index) => {
    if (order.includes(id)) return;
    const previous = DEFAULT_ORDER.slice(0, index)
      .reverse()
      .find((p) => order.includes(p));
    order.splice(previous === undefined ? 0 : order.indexOf(previous) + 1, 0, id);
  });
  return order;
}

/** Reads the saved order. Falls back to the default order if malformed. */
export function parseOrder(json: string | null): ColumnId[] {
  if (!json) return [...DEFAULT_ORDER];
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? normalizeOrder(value) : [...DEFAULT_ORDER];
  } catch {
    return [...DEFAULT_ORDER];
  }
}

/** Whether a column is shown for this kind of list. PR-only columns appear only in the PR list (`isPrList`), issue-only columns only in the issue list. */
export function columnInList(column: Column, isPrList: boolean): boolean {
  return isPrList ? !column.issueOnly : !column.prOnly;
}

/**
 * Returns the visible columns in `order`. `hidden` holds the columns the user hid.
 * PR-only columns appear only in the PR list (`isPrList`), issue-only columns only in the issue list.
 * If `showStatus` is false (no row has a status), the Status column is hidden too.
 * If `showRepository` is false (the list spans a single repository), the Repository column is hidden too.
 */
export function visibleColumns(
  showStatus: boolean,
  hidden: ReadonlySet<ColumnId>,
  isPrList: boolean,
  order: readonly ColumnId[] = DEFAULT_ORDER,
  showRepository = true,
): Column[] {
  return orderedColumns(order).filter(
    (c) =>
      c.id === ALWAYS_VISIBLE ||
      (!hidden.has(c.id) &&
        columnInList(c, isPrList) &&
        (showStatus || c.id !== "status") &&
        (showRepository || c.id !== "repository")),
  );
}

/** CSS grid column template shared by the header and all rows (e.g. `64px 520px 280px 72px 72px`). */
export function gridTemplate(columns: readonly Column[], widths: ColumnWidths): string {
  return columns.map((c) => `${columnWidth(widths, c.id)}px`).join(" ");
}

/** Columns whose long content can wrap (Title and Labels). In menu order. */
export const WRAPPABLE: readonly ColumnId[] = ["title", "labels"];

/** Reads the saved wrapped columns. Drops malformed values, unknown columns, and columns that can't wrap. */
export function parseWrapped(json: string | null): Set<ColumnId> {
  if (!json) return new Set();
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return new Set();
  }
  if (!Array.isArray(value)) return new Set();
  return new Set(WRAPPABLE.filter((id) => value.includes(id)));
}

/** Reads the saved hidden columns. Drops malformed values, unknown columns, and columns that can't be hidden. */
export function parseHidden(json: string | null): Set<ColumnId> {
  if (!json) return new Set();
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return new Set();
  }
  if (!Array.isArray(value)) return new Set();
  return new Set(
    COLUMNS.map((c) => c.id).filter((id) => id !== ALWAYS_VISIBLE && value.includes(id)),
  );
}

/** Reads saved widths. Drops malformed values and unknown columns. */
export function parseWidths(json: string | null): ColumnWidths {
  if (!json) return {};
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return {};
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};

  const widths: ColumnWidths = {};
  for (const column of COLUMNS) {
    const width = (value as Record<string, unknown>)[column.id];
    if (typeof width === "number" && Number.isFinite(width)) {
      widths[column.id] = clampWidth(column.id, width);
    }
  }
  return widths;
}
