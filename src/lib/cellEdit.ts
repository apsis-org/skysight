import type {
  Delta_Serialize as Delta,
  EditChoice_Serialize as EditChoice,
  EditField,
  EditValue_Serialize as EditValue,
  Item_Serialize as Item,
} from "../bindings";
import type { ColumnId } from "./columns";
import { emojify } from "./emoji";

/** Color shown for a label whose color is unknown (GitHub's default). */
const DEFAULT_LABEL_COLOR = "ededed";

/** Names of the fields in sentences. */
export const FIELD_NOUN: Record<EditField, string> = {
  labels: "labels",
  assignees: "assignees",
  project: "projects",
};

/**
 * The field that clicking `column` changes, or `null` if the cell can't be changed.
 * Permission for projects differs per project, so that column is always editable and the editor offers only what can be changed.
 */
export function editableField(
  item: Pick<Item, "canLabel" | "canAssign" | "isPullRequest">,
  column: ColumnId,
): EditField | null {
  if (column === "labels") return item.canLabel ? column : null;
  if (column === "assignees") return item.canAssign ? column : null;
  if (column === "project") return item.isPullRequest ? null : column;
  return null;
}

/** What changed between the choices as they were read and the checked IDs. Values that can't be changed are left out. */
export function diffChoices(choices: readonly EditChoice[], checked: ReadonlySet<string>): Delta {
  const changed = choices.filter(
    (c) => c.locked === null && c.selected !== checked.has(c.value.id),
  );
  return {
    add: changed.filter((c) => !c.selected).map((c) => c.value),
    remove: changed.filter((c) => c.selected).map((c) => c.value),
  };
}

/** No changes. */
export const EMPTY_DELTA: Delta = { add: [], remove: [] };

export function isEmptyDelta(delta: Delta): boolean {
  return delta.add.length === 0 && delta.remove.length === 0;
}

function patch<T>(
  list: readonly T[],
  delta: Delta,
  key: (entry: T) => string,
  make: (value: EditValue) => T,
): T[] {
  const removed = new Set(delta.remove.map((value) => key(make(value))));
  const kept = list.filter((entry) => !removed.has(key(entry)));
  const present = new Set(kept.map(key));
  return [...kept, ...delta.add.map(make).filter((entry) => !present.has(key(entry)))];
}

/** The row after a change. Values the change doesn't mention are kept. */
export function applyDelta<T extends Pick<Item, "labels" | "assignees" | "projects">>(
  item: T,
  field: EditField,
  delta: Delta,
): T {
  switch (field) {
    case "labels":
      return {
        ...item,
        labels: patch(
          item.labels,
          delta,
          (label) => label.name,
          (value) => ({ name: value.name, color: value.color ?? DEFAULT_LABEL_COLOR }),
        ),
      };
    case "assignees":
      return {
        ...item,
        assignees: patch(
          item.assignees,
          delta,
          (person) => person.login,
          (value) => ({ login: value.name, avatarUrl: value.avatarUrl }),
        ),
      };
    case "project":
      return {
        ...item,
        projects: patch(
          item.projects,
          delta,
          (project) => project.url,
          (value) => ({ title: value.name, url: value.url ?? "" }),
        ),
      };
  }
}

/** The row as shown while `edit` is open: with the changes made so far, though they aren't sent yet. Other rows are returned as is. */
export function previewEdit<T extends Pick<Item, "id" | "labels" | "assignees" | "projects">>(
  item: T,
  edit: { item: Pick<Item, "id">; field: EditField; delta: Delta } | null,
): T {
  if (edit === null || edit.item.id !== item.id || isEmptyDelta(edit.delta)) return item;
  return applyDelta(item, edit.field, edit.delta);
}

/** Narrows choices down by name, case-insensitively. Label emoji codes match as shown. */
export function searchChoices(
  choices: readonly EditChoice[],
  query: string,
): readonly EditChoice[] {
  const q = query.trim().toLowerCase();
  if (!q) return choices;
  return choices.filter(({ value }) => emojify(value.name).toLowerCase().includes(q));
}

/** The row to select after the row at `index` disappeared: the one now in its place (`-1` if none are left). */
export function indexAfterRemoval(index: number, length: number): number {
  return Math.min(index, length - 1);
}
