import { useEffect, useState } from "react";
import {
  type AppError,
  type IssueStatus_Serialize as IssueStatus,
  type Item_Serialize as Item,
  type PrStatus_Serialize as PrStatus,
  commands,
} from "../bindings";
import { isMergeabilityPending } from "../lib/prActions";

/** Don't fetch while moving quickly through rows with j / k; fetch once it settles (ms). */
const FETCH_DELAY = 150;
/** Waits before reading again while GitHub works out whether a PR can be merged (ms). It starts doing so when first asked. */
const RECHECK_AFTER: readonly number[] = [1000, 2000, 4000];

/** Latest status of each PR and issue (memory only), shown until it is read again. */
const knownPrs = new Map<string, PrStatus>();
const knownIssues = new Map<string, IssueStatus>();

/** Remember a status, unless a newer one is known (a read right after a change may not show the change yet). */
function remember<S extends { updatedAt: string }>(
  known: Map<string, S>,
  id: string,
  status: S,
): void {
  const previous = known.get(id);
  if (!previous || status.updatedAt >= previous.updatedAt) known.set(id, status);
}

export function rememberPrStatus(id: string, status: PrStatus): void {
  remember(knownPrs, id, status);
}

export function rememberIssueStatus(id: string, status: IssueStatus): void {
  remember(knownIssues, id, status);
}

/** Read the status and remember it. `pending` is whether it has to be read again because GitHub hasn't worked it out. */
async function read(
  id: string,
  isPullRequest: boolean,
): Promise<{ error: AppError | null; pending: boolean }> {
  if (isPullRequest) {
    const result = await commands.getPrStatus(id);
    if (result.status === "error") return { error: result.error, pending: false };
    rememberPrStatus(id, result.data);
    return { error: null, pending: isMergeabilityPending(result.data) };
  }
  const result = await commands.getIssueStatus(id);
  if (result.status === "error") return { error: result.error, pending: false };
  rememberIssueStatus(id, result.data);
  return { error: null, pending: false };
}

type Loaded = { key: string; error: AppError | null; settled: boolean };

/**
 * Read the state of the issue / PR shown in the detail panel, and what can be done with it. Read again when another row is
 * shown, when the row changes (checks finish without changing its updated time) or leaves the list (e.g. a merge that
 * seemed to have failed went through), and when `reloads` changes. `prStatus` is `null` for issues, `issueStatus` for PRs,
 * and both until first read. `checking` is whether it is about to be read (again).
 */
export function useItemStatus(
  {
    id,
    updatedAt,
    checks,
    reviewDecision,
    isPullRequest,
  }: Pick<Item, "id" | "updatedAt" | "checks" | "reviewDecision" | "isPullRequest">,
  isListed: boolean,
  reloads: number,
): {
  prStatus: PrStatus | null;
  issueStatus: IssueStatus | null;
  error: AppError | null;
  checking: boolean;
} {
  const key = `${id}@${updatedAt}/${checks}/${reviewDecision}/${isListed}#${reloads}`;
  const [loaded, setLoaded] = useState<Loaded>({ key: "", error: null, settled: false });

  useEffect(() => {
    let cancelled = false;
    let timer: number;
    const load = (delay: number, rechecks: readonly number[]) => {
      timer = window.setTimeout(async () => {
        const { error, pending } = await read(id, isPullRequest);
        if (cancelled) return;
        const [next, ...rest] = rechecks;
        const again = next !== undefined && pending;
        // Always a new object, so what was remembered is shown.
        setLoaded({ key, error, settled: !again });
        if (again) load(next, rest);
      }, delay);
    };
    load(FETCH_DELAY, RECHECK_AFTER);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [key, id, isPullRequest]);

  const current = loaded.key === key ? loaded : null;
  return {
    prStatus: isPullRequest ? (knownPrs.get(id) ?? null) : null,
    issueStatus: isPullRequest ? null : (knownIssues.get(id) ?? null),
    error: current?.error ?? null,
    checking: !current?.settled,
  };
}
