import type { AppError } from "../bindings";
import type { ActionKind } from "./prActions";

/** What is being done with an issue or a PR in the detail panel. */
export type PrWork = {
  /** Comment being written. */
  draft: string;
  /** What is being sent to GitHub. Nothing else can be sent for the issue / PR meanwhile. */
  sending: ActionKind | null;
  /** Why the last action failed. */
  failure: { action: ActionKind; error: AppError } | null;
};

const NOTHING: PrWork = { draft: "", sending: null, failure: null };

/**
 * Kept per issue / PR and outside the components (in memory only), so a comment being written, and an action that hasn't finished,
 * are still there after moving to another row, view, or tab and back.
 */
const works = new Map<string, PrWork>();
const listeners = new Set<() => void>();

export function getPrWork(id: string): PrWork {
  return works.get(id) ?? NOTHING;
}

export function updatePrWork(id: string, change: Partial<PrWork>): void {
  const next = { ...getPrWork(id), ...change };
  if (next.draft === "" && next.sending === null && next.failure === null) works.delete(id);
  else works.set(id, next);
  for (const listener of listeners) listener();
}

/** Calls `listener` on every update. Returns a function that stops it. */
export function subscribePrWork(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
