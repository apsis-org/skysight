import type { Item_Serialize as Item } from "../bindings";
import { checksInfo } from "./checks";
import { type ColumnId, DEFAULT_ORDER } from "./columns";
import { linkedRef } from "./linked";
import { repoName } from "./repoTree";

export type SortDirection = "asc" | "desc";

/** Sort chosen by clicking a column header. `null` means unsorted (newest update first). */
export type SortState = { column: ColumnId; direction: SortDirection } | null;

/** Value used for sorting. `null` means the row has no value; such rows go last regardless of direction. */
type SortKey = number | string | null;

/** Number and date columns. The first click sorts largest (newest) first. */
const NUMERIC_COLUMNS: ReadonlySet<ColumnId> = new Set([
  "number",
  "changes",
  "comments",
  "created",
  "updated",
]);

/** Direction for the first click on a column header. */
export function firstDirection(column: ColumnId): SortDirection {
  return NUMERIC_COLUMNS.has(column) ? "desc" : "asc";
}

/** Sort after clicking the header of `column`. Cycles first click → reversed → cleared. */
export function nextSort(current: SortState, column: ColumnId): SortState {
  const first = firstDirection(column);
  if (current?.column !== column) return { column, direction: first };
  if (current.direction === first) return { column, direction: first === "asc" ? "desc" : "asc" };
  return null;
}

function joined(values: readonly string[]): string | null {
  return values.length > 0 ? values.join(" ") : null;
}

function sortKey(item: Item, column: ColumnId): SortKey {
  switch (column) {
    case "number":
      return item.number;
    case "status":
      return joined([
        ...(item.isDraft ? ["Draft"] : []),
        ...(item.reviewDecision ? [item.reviewDecision] : []),
        ...item.tags,
      ]);
    case "checks":
      // The first click (ascending) orders failing → running → passing. Rows without CI go last.
      return checksInfo(item.checks)?.rank ?? null;
    case "repository":
      // Compared by the name shown in the column (owner omitted).
      return repoName(item.repository);
    case "title":
      return item.title;
    case "labels":
      return joined(item.labels.map((l) => l.name));
    case "linked":
      return joined(item.linked.map((l) => linkedRef(l, item.repository)));
    case "author":
      // Deleted users are treated as ghost, as in the display.
      return item.author?.login ?? "ghost";
    case "assignees":
      return joined(item.assignees.map((p) => p.login));
    case "reviewers":
      return joined(item.reviewers.map((r) => r.name));
    case "milestone":
      return item.milestone;
    case "project":
      return joined(item.projects.map((p) => p.title));
    case "branch":
      return item.baseRef && item.headRef ? `${item.baseRef} ← ${item.headRef}` : null;
    case "changes":
      return item.additions === null && item.deletions === null
        ? null
        : (item.additions ?? 0) + (item.deletions ?? 0);
    case "comments":
      return item.commentCount;
    case "created":
    case "updated": {
      const time = Date.parse(column === "created" ? item.createdAt : item.updatedAt);
      return Number.isNaN(time) ? null : time;
    }
  }
}

/** String comparison. Case-insensitive, with numeric parts compared as numbers (`v2` < `v10`). */
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function compareKeys(a: SortKey, b: SortKey): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  return collator.compare(String(a), String(b));
}

/**
 * Rows sorted by `sort`. Rows without a value go last regardless of direction, and
 * rows with equal values keep their original order (newest update first). If `sort` is `null`, the original order is kept.
 */
export function sortItems<T extends Item>(items: readonly T[], sort: SortState): T[] {
  if (!sort) return [...items];
  const sign = sort.direction === "asc" ? 1 : -1;
  return items
    .map((item, index) => ({ item, index, key: sortKey(item, sort.column) }))
    .sort((a, b) => {
      if (a.key === null || b.key === null) {
        if (a.key === b.key) return a.index - b.index;
        return a.key === null ? 1 : -1;
      }
      return sign * compareKeys(a.key, b.key) || a.index - b.index;
    })
    .map(({ item }) => item);
}

/** Reads the saved sort. Malformed values and unknown columns are treated as unsorted. */
export function parseSort(json: string | null): SortState {
  if (!json) return null;
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { column, direction } = value as Record<string, unknown>;
  if (typeof column !== "string" || !(DEFAULT_ORDER as readonly string[]).includes(column)) {
    return null;
  }
  if (direction !== "asc" && direction !== "desc") return null;
  return { column: column as ColumnId, direction };
}
