import type { AppError, ItemBody_Serialize as ItemBody } from "../bindings";
import type { ActionKind } from "./prActions";

/** What is sent to GitHub from the detail panel: an action, or the edited body. */
export type Sending = ActionKind | "body";

/** An edit of the body of an issue or a PR. */
export type BodyDraft = {
  /** Markdown being written. */
  draft: string;
  /** The body when editing started, or the one on GitHub that was chosen to be overwritten. */
  base: Pick<ItemBody, "body" | "updatedAt">;
  /** Bodies sent without learning whether they were saved. Finding one of them on GitHub is no conflict. */
  sent: readonly string[];
};

/** What is being done with an issue or a PR in the detail panel. */
export type PrWork = {
  /** Comment being written. */
  draft: string;
  /** `null` while the body isn't being edited (a body being emptied has an empty draft). */
  bodyEdit: BodyDraft | null;
  /** What is being sent to GitHub. Nothing else can be sent for the issue / PR meanwhile. */
  sending: Sending | null;
  /** Why the last action failed. */
  failure: { action: ActionKind; error: AppError } | null;
  /** Why the body could not be saved. */
  bodyFailure: AppError | null;
  /** The body from before it was saved, if the saved one could not be read. `null` once another one was read. */
  replacedBody: string | null;
};

const NOTHING: PrWork = {
  draft: "",
  bodyEdit: null,
  sending: null,
  failure: null,
  bodyFailure: null,
  replacedBody: null,
};

/**
 * Kept per issue / PR and outside the components (in memory only), so a comment or a body being written, and an action that
 * hasn't finished, are still there after moving to another row, view, or tab and back.
 */
const works = new Map<string, PrWork>();
const listeners = new Set<() => void>();

export function getPrWork(id: string): PrWork {
  return works.get(id) ?? NOTHING;
}

export function updatePrWork(id: string, change: Partial<PrWork>): void {
  const next = { ...getPrWork(id), ...change };
  if (
    next.draft === "" &&
    next.bodyEdit === null &&
    next.sending === null &&
    next.failure === null &&
    next.bodyFailure === null &&
    next.replacedBody === null
  )
    works.delete(id);
  else works.set(id, next);
  for (const listener of listeners) listener();
}

/** Calls `listener` on every update. Returns a function that stops it. */
export function subscribePrWork(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** With the line breaks of a text field. GitHub's own editor saves CRLF. */
function withFieldBreaks(body: string): string {
  return body.replace(/\r\n?/g, "\n");
}

/** Start editing a body. */
export function startBodyEdit({ body, updatedAt }: ItemBody): BodyDraft {
  return { draft: withFieldBreaks(body), base: { body, updatedAt }, sent: [] };
}

/** The edit after saving it failed. Keeps what was sent if it may have been saved anyway. */
export function afterFailedSave(edit: BodyDraft, error: AppError): BodyDraft {
  return error.kind === "outcomeUnknown" || error.kind === "unchanged"
    ? { ...edit, sent: [...edit.sent, edit.draft] }
    : edit;
}

/** Whether two bodies are the same, apart from line breaks and white space at the end, as when saving. */
export function isSameBody(a: string, b: string): boolean {
  return withFieldBreaks(a).trimEnd() === withFieldBreaks(b).trimEnd();
}

/** Whether there is something to save. */
export function isBodyChanged({ draft, base }: BodyDraft): boolean {
  return !isSameBody(draft, base.body);
}
