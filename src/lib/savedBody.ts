import type { ItemBody_Serialize as ItemBody } from "../bindings";

/**
 * Bodies saved here that the detail read from GitHub may not show yet, per issue / PR (memory only). A read right after
 * saving may still return the body from before.
 */
const saved = new Map<string, ItemBody>();

/** Show a body that was just saved without waiting for the detail to be read again. */
export function rememberSavedBody(id: string, body: ItemBody): void {
  saved.set(id, body);
}

/** The detail with the body saved here, if it was read before the body was saved. */
export function withSavedBody<D extends ItemBody>(id: string, detail: D): D {
  const body = saved.get(id);
  return body && detail.updatedAt < body.updatedAt ? { ...detail, ...body } : detail;
}

/** Forget the body once the detail just read is no older. It may have been changed on GitHub since. */
export function settleSavedBody(id: string, detail: Pick<ItemBody, "updatedAt">): void {
  const body = saved.get(id);
  if (body && detail.updatedAt >= body.updatedAt) saved.delete(id);
}
