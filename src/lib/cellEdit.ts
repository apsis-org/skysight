import type {
  AppError,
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

/** Shown instead of the reason why a value can't be changed, until the latest choices tell its ID. */
const NOT_READ_YET = "Loading…";

/** Marks IDs made up for values whose real ID isn't known yet. */
const ROW_ID_PREFIX = "row:";

/** What identifies a value in a row (rows don't have node IDs). */
function rowKey(field: EditField, value: EditValue): string {
  return field === "project" ? (value.url ?? "") : value.name;
}

/** Values of a field as shown in the row, with made-up IDs. */
function rowValues(
  item: Pick<Item, "labels" | "assignees" | "projects">,
  field: EditField,
): EditValue[] {
  const value = (key: string, name: string, rest: Partial<EditValue>): EditValue => ({
    id: `${ROW_ID_PREFIX}${key}`,
    name,
    color: null,
    avatarUrl: null,
    url: null,
    ...rest,
  });
  switch (field) {
    case "labels":
      return item.labels.map(({ name, color }) => value(name, name, { color }));
    case "assignees":
      return item.assignees.map(({ login, avatarUrl }) => value(login, login, { avatarUrl }));
    case "project":
      return item.projects.map(({ title, url }) => value(url, title, { url }));
  }
}

function compareNames(a: EditChoice, b: EditChoice): number {
  const [x, y] = [a.value.name.toLowerCase(), b.value.name.toLowerCase()];
  return x < y ? -1 : x > y ? 1 : 0;
}

/**
 * The choices to show before the latest ones arrive: the values remembered from an earlier read, selected as the row shows.
 * Sorted like the ones the Rust side returns. Values of the row that aren't remembered can't be changed yet.
 */
export function choicesFromRow(
  item: Pick<Item, "labels" | "assignees" | "projects">,
  field: EditField,
  remembered: readonly EditValue[],
): EditChoice[] {
  const known = new Map(remembered.map((value) => [rowKey(field, value), value]));
  const current = rowValues(item, field);
  const has = new Set(current.map((value) => rowKey(field, value)));
  const selected = current.map((value): EditChoice => {
    const found = known.get(rowKey(field, value));
    return { value: found ?? value, selected: true, locked: found ? null : NOT_READ_YET };
  });
  const others = remembered
    .filter((value) => !has.has(rowKey(field, value)))
    .map((value): EditChoice => ({ value, selected: false, locked: null }));
  return [...selected.sort(compareNames), ...others.sort(compareNames)];
}

/**
 * The latest choices in the order they are already shown in, so that nothing moves under the pointer.
 * Values that no longer exist are left out, and new ones go to the end.
 */
export function refreshChoices(
  shown: readonly EditChoice[],
  latest: readonly EditChoice[],
  field: EditField,
): EditChoice[] {
  const byId = new Map(latest.map((choice) => [choice.value.id, choice]));
  const byKey = new Map(latest.map((choice) => [rowKey(field, choice.value), choice]));
  const kept = shown.flatMap(({ value }) => {
    const found = value.id.startsWith(ROW_ID_PREFIX)
      ? byKey.get(rowKey(field, value))
      : byId.get(value.id);
    return found ? [found] : [];
  });
  const keptIds = new Set(kept.map((choice) => choice.value.id));
  return [...kept, ...latest.filter((choice) => !keptIds.has(choice.value.id))];
}

/** Values checked (`true`) or unchecked (`false`) by hand, by ID. The others follow the choices. */
export type Touched = ReadonlyMap<string, boolean>;

/** Nothing checked or unchecked. */
export const UNTOUCHED: Touched = new Map();

/** Checks or unchecks a choice. Putting it back the way it was makes it untouched again. */
export function toggleChoice(touched: Touched, { value, selected }: EditChoice): Touched {
  const next = new Map(touched);
  const checked = !(touched.get(value.id) ?? selected);
  if (checked === selected) next.delete(value.id);
  else next.set(value.id, checked);
  return next;
}

/** Forgets what `choices` already say, and what can't be changed or no longer exists. */
export function pruneTouched(touched: Touched, choices: readonly EditChoice[]): Touched {
  return new Map(
    choices.flatMap(({ value, selected, locked }) => {
      const checked = touched.get(value.id);
      return checked === undefined || checked === selected || locked !== null
        ? []
        : [[value.id, checked] as const];
    }),
  );
}

/** IDs of the choices shown as checked. */
export function checkedIds(choices: readonly EditChoice[], touched: Touched): Set<string> {
  return new Set(
    choices
      .filter(({ value, selected }) => touched.get(value.id) ?? selected)
      .map(({ value }) => value.id),
  );
}

/**
 * The part of a change that still has to be made according to the latest choices. Without this, undoing the change would
 * also take back values the item already had.
 */
export function remainingDelta(delta: Delta, latest: readonly EditChoice[]): Delta {
  const added = new Set(delta.add.map((value) => value.id));
  const removed = new Set(delta.remove.map((value) => value.id));
  const open = latest.filter((choice) => choice.locked === null);
  return {
    add: open.filter((c) => !c.selected && added.has(c.value.id)).map((c) => c.value),
    remove: open.filter((c) => c.selected && removed.has(c.value.id)).map((c) => c.value),
  };
}

/**
 * Says which values of a change can't be added or removed according to the latest choices, and why. `null` if there are none.
 * An archived value counts even though the item already has it, since the row doesn't show it.
 */
export function refusedReason(delta: Delta, latest: readonly EditChoice[]): string | null {
  const byId = new Map(latest.map((choice) => [choice.value.id, choice]));
  const reasons = [
    ...delta.add.flatMap((value) => {
      const choice = byId.get(value.id);
      const reason = choice ? choice.locked : "no longer available";
      return reason === null ? [] : [`${emojify(value.name)} can't be added (${reason})`];
    }),
    ...delta.remove.flatMap((value) => {
      const choice = byId.get(value.id);
      return choice?.selected && choice.locked !== null
        ? [`${emojify(value.name)} can't be removed (${choice.locked})`]
        : [];
    }),
  ];
  return reasons.length > 0 ? reasons.join(", ") : null;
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

/** A change that was closed but isn't registered on the Rust side yet. */
export type PendingEdit = {
  id: number;
  item: Pick<Item, "id">;
  field: EditField;
  delta: Delta;
};

/** Lays changes that aren't registered yet over the rows, oldest first. Other rows are returned as is. */
export function applyPending<T extends Pick<Item, "id" | "labels" | "assignees" | "projects">>(
  items: T[],
  pending: readonly PendingEdit[],
): T[] {
  if (pending.length === 0) return items;
  return items.map((item) => pending.reduce((row, edit) => previewEdit(row, edit), item));
}

/**
 * The row to edit after `currentId`: the next one in `order` that is still in `items` and whose `field` can be changed.
 * `order` is how the rows were sorted when editing started, since changes may move them.
 */
export function nextEditable<
  T extends Pick<Item, "id" | "canLabel" | "canAssign" | "isPullRequest">,
>(order: readonly string[], currentId: string, items: readonly T[], field: EditField): T | null {
  const current = order.indexOf(currentId);
  if (current < 0) return null;
  const byId = new Map(items.map((item) => [item.id, item]));
  for (const id of order.slice(current + 1)) {
    const item = byId.get(id);
    if (item && editableField(item, field) !== null) return item;
  }
  return null;
}

/** Says which change wasn't sent because of `error`, like the Rust side. Errors with their own instructions are kept as they are. */
export function editFailure(error: AppError, field: EditField, reference: string): AppError {
  if (
    error.kind === "ghNotFound" ||
    error.kind === "notLoggedIn" ||
    error.kind === "missingProjectScope" ||
    error.kind === "bodyChanged"
  )
    return error;
  return {
    kind: "edit",
    message: `Could not change the ${FIELD_NOUN[field]} of ${reference}: ${error.message}`,
  };
}

/** A field of an item. */
export type Cell = { itemId: string; field: EditField };

/** Whether `error` is about a change that wasn't saved, so the value went back. */
export function isEditFailure(error: AppError): boolean {
  return error.kind === "edit" || error.kind === "missingProjectScope";
}

/**
 * The error to go on showing when `cell` is changed. A change to `failed` that wasn't saved stays explained until that cell is
 * changed again, since it may have failed while another cell was being edited.
 */
export function errorAfterEdit(
  error: AppError | null,
  failed: Cell | null,
  cell: Cell,
): AppError | null {
  if (error === null || !isEditFailure(error)) return null;
  const again = failed?.itemId === cell.itemId && failed.field === cell.field;
  return again ? null : error;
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
