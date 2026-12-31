import type {
  AppError,
  EditChoice_Serialize as EditChoice,
  EditField,
  EditValue_Serialize as EditValue,
  Item_Serialize as Item,
} from "../bindings";

/** The choices read for a cell, or why they could not be read. */
export type ChoicesResult =
  | { status: "ok"; data: EditChoice[] }
  | { status: "error"; error: AppError };

type Target = Pick<Item, "id" | "repository">;

/** What shares the same choices: a repository for labels and assignees, and its owner for projects. */
function scopeOf(item: Target, field: EditField): string {
  const place = field === "project" ? item.repository.split("/")[0] : item.repository;
  return `${field}:${place?.toLowerCase()}`;
}

function cellOf(item: Pick<Item, "id">, field: EditField): string {
  return `${field}:${item.id}`;
}

/**
 * Remembers what can be chosen for a field, so that the cell editor opens without waiting for GitHub from the second time on.
 * Which values an item has isn't remembered. Kept only in memory.
 */
export function createChoiceCache(
  load: (itemId: string, field: EditField) => Promise<ChoicesResult>,
) {
  /** By scope. */
  const remembered = new Map<string, readonly EditValue[]>();
  /** Scopes that failed to load ahead. Not tried again until opening an editor succeeds, so hovering doesn't repeat the failure. */
  const failed = new Set<string>();
  /** Reads in progress, by cell. */
  const reads = new Map<string, Promise<ChoicesResult>>();
  /** Number of reads in progress, by scope. */
  const loading = new Map<string, number>();
  /** What reads of a cell have to wait for, by cell. */
  const holds = new Map<string, Promise<void>>();

  const loadScope = async (item: Target, field: EditField): Promise<ChoicesResult> => {
    const scope = scopeOf(item, field);
    loading.set(scope, (loading.get(scope) ?? 0) + 1);
    let result: ChoicesResult;
    try {
      result = await load(item.id, field);
    } catch (e) {
      result = { status: "error", error: { kind: "unexpected", message: String(e) } };
    }
    const left = (loading.get(scope) ?? 1) - 1;
    if (left > 0) loading.set(scope, left);
    else loading.delete(scope);
    if (result.status === "ok") {
      failed.delete(scope);
      remembered.set(
        scope,
        result.data.filter((choice) => choice.locked === null).map((choice) => choice.value),
      );
    } else {
      remembered.delete(scope);
    }
    return result;
  };

  /** Starts a read, or joins the one in progress for the same cell. */
  const start = (item: Target, field: EditField): Promise<ChoicesResult> => {
    const cell = cellOf(item, field);
    const current = reads.get(cell);
    if (current) return current;
    const reading = loadScope(item, field).finally(() => {
      if (reads.get(cell) === reading) reads.delete(cell);
    });
    reads.set(cell, reading);
    return reading;
  };

  return {
    /** Values that can be chosen, as of the last read. `null` if they haven't been read yet, or the last read failed. */
    remembered: (item: Target, field: EditField): readonly EditValue[] | null =>
      remembered.get(scopeOf(item, field)) ?? null,

    /** Reads the latest choices of a cell, after what it is held for. Never rejects. */
    read: (item: Target, field: EditField): Promise<ChoicesResult> => {
      const held = holds.get(cellOf(item, field));
      return held ? held.then(() => start(item, field)) : start(item, field);
    },

    /** Loads the choices ahead, unless they are remembered, being loaded, or failed to load ahead before. */
    prefetch: (item: Target, field: EditField): void => {
      const scope = scopeOf(item, field);
      if (remembered.has(scope) || loading.has(scope) || failed.has(scope)) return;
      void start(item, field).then((result) => {
        if (result.status === "error") failed.add(scope);
      });
    },

    /** Makes later reads of a cell wait for `work`, which changes its values, and not join a read started before it finished. */
    hold: (item: Pick<Item, "id">, field: EditField, work: Promise<unknown>): void => {
      const cell = cellOf(item, field);
      const held = Promise.allSettled([holds.get(cell), work]).then(() => {
        reads.delete(cell);
        if (holds.get(cell) === held) holds.delete(cell);
      });
      holds.set(cell, held);
    },
  };
}
