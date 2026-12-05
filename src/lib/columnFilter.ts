import type { Label, Person, Project, Reviewer } from "../bindings";

/** Columns that can be filtered with the funnel button in the header row. */
export type FilterColumn = "labels" | "author" | "assignees" | "reviewers" | "project";

/** Filterable columns (in storage and processing order, not header order). */
export const FILTER_COLUMNS: readonly FilterColumn[] = [
  "labels",
  "author",
  "assignees",
  "reviewers",
  "project",
];

/**
 * Value for the Project column meaning "not in any project" (to find issues someone forgot to add).
 * Starts with a control character that normally never appears in a name, so it can't collide with a project name. The UI shows `NO_PROJECT_LABEL`.
 */
export const NO_PROJECT = "\u0000no-project";
export const NO_PROJECT_LABEL = "No project";

/** Name shown for the option in the UI. */
export function filterOptionLabel(name: string): string {
  return name === NO_PROJECT ? NO_PROJECT_LABEL : name;
}

/** Values selected per column (label, login, or team names). Columns with nothing selected are omitted or empty. */
export type ColumnFilters = Partial<Record<FilterColumn, ReadonlySet<string>>>;

/**
 * A filter option. `count` is the number of rows that have the value.
 * Labels have `color` and people have `avatarUrl` (the other one is `null`).
 */
export type FilterOption = {
  name: string;
  count: number;
  color: string | null;
  avatarUrl: string | null;
};

/** Row shape used for filtering (only the filterable columns of Item). */
export type FilterableItem = {
  labels: readonly Label[];
  author?: Person | null;
  assignees: readonly Person[];
  reviewers: readonly Reviewer[];
  projects: readonly Project[];
};

/** Color for a label whose color is unknown (one that disappeared from the list after being selected). GitHub's default gray. */
const UNKNOWN_COLOR = "ededed";

type Value = { name: string; color: string | null; avatarUrl: string | null };

/** The row's values for the column. With no author (deleted user), uses ghost, as the display does. */
function valuesOf(item: FilterableItem, column: FilterColumn): Value[] {
  switch (column) {
    case "labels":
      return item.labels.map((l) => ({ name: l.name, color: l.color, avatarUrl: null }));
    case "author":
      return [
        {
          name: item.author?.login ?? "ghost",
          color: null,
          avatarUrl: item.author?.avatarUrl ?? null,
        },
      ];
    case "assignees":
      return item.assignees.map((p) => ({
        name: p.login,
        color: null,
        avatarUrl: p.avatarUrl ?? null,
      }));
    case "reviewers":
      return item.reviewers.map((r) => ({
        name: r.name,
        color: null,
        avatarUrl: r.avatarUrl ?? null,
      }));
    case "project":
      if (item.projects.length === 0) return [{ name: NO_PROJECT, color: null, avatarUrl: null }];
      return item.projects.map((p) => ({ name: p.title, color: null, avatarUrl: null }));
  }
}

/**
 * Whether a row matches one column's filter. It matches if it has any one of the selected values.
 * With nothing selected, everything matches. Names are case-sensitive.
 */
export function matchesColumn(
  item: FilterableItem,
  column: FilterColumn,
  selected: ReadonlySet<string> | undefined,
): boolean {
  if (!selected || selected.size === 0) return true;
  return valuesOf(item, column).some((value) => selected.has(value.name));
}

/** Whether a row matches every column's filter (columns are combined with AND). Ignores the `except` column. */
export function matchesFilters(
  item: FilterableItem,
  filters: ColumnFilters,
  except?: FilterColumn,
): boolean {
  return FILTER_COLUMNS.every(
    (column) => column === except || matchesColumn(item, column, filters[column]),
  );
}

/**
 * Filter options for `column`. Lists the values found in `items` by name, with the number of rows that have each.
 * Selected values missing from `items` are kept with a count of 0 so they can be cleared. "No project" goes first.
 */
export function filterOptions(
  items: readonly FilterableItem[],
  column: FilterColumn,
  selected: ReadonlySet<string>,
): FilterOption[] {
  const options = new Map<string, FilterOption>();
  for (const item of items) {
    // Count a row once even if it has the same value more than once.
    const seen = new Set<string>();
    for (const value of valuesOf(item, column)) {
      if (seen.has(value.name)) continue;
      seen.add(value.name);
      const option = options.get(value.name);
      if (option) option.count += 1;
      else options.set(value.name, { ...value, count: 1 });
    }
  }
  for (const name of selected) {
    if (options.has(name)) continue;
    const color = column === "labels" ? UNKNOWN_COLOR : null;
    options.set(name, { name, count: 0, color, avatarUrl: null });
  }
  return [...options.values()].sort(
    (a, b) =>
      Number(b.name === NO_PROJECT) - Number(a.name === NO_PROJECT) || a.name.localeCompare(b.name),
  );
}

/** Filters options by name, case-insensitively. */
export function searchFilterOptions(
  options: readonly FilterOption[],
  query: string,
): readonly FilterOption[] {
  const q = query.trim().toLowerCase();
  if (!q) return options;
  return options.filter((option) => filterOptionLabel(option.name).toLowerCase().includes(q));
}

/** Reads a saved filter. Drops malformed values, unknown columns, and non-string values. */
export function parseFilters(json: string | null): ColumnFilters {
  if (!json) return {};
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return {};
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const filters: ColumnFilters = {};
  for (const column of FILTER_COLUMNS) {
    const names = (value as Record<string, unknown>)[column];
    if (!Array.isArray(names)) continue;
    const valid = names.filter((name): name is string => typeof name === "string" && name !== "");
    if (valid.length > 0) filters[column] = new Set(valid);
  }
  return filters;
}

/** Shape to save (an array of names per column; columns with nothing selected are omitted). */
export function serializeFilters(filters: ColumnFilters): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const column of FILTER_COLUMNS) {
    const selected = filters[column];
    if (selected && selected.size > 0) out[column] = [...selected];
  }
  return out;
}
