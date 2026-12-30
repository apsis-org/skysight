import { useEffect, useState } from "react";
import {
  type AppError,
  type Item_Serialize as Item,
  type PrStatus_Serialize as PrStatus,
  commands,
} from "../bindings";
import { isMergeabilityPending } from "../lib/prActions";

/** Don't fetch while moving quickly through rows with j / k; fetch once it settles (ms). */
const FETCH_DELAY = 150;
/** Waits before reading again while GitHub works out whether a PR can be merged (ms). It starts doing so when first asked. */
const RECHECK_AFTER: readonly number[] = [1000, 2000, 4000];

/** Latest status of each PR (memory only), shown until it is read again. */
const known = new Map<string, PrStatus>();

/** Remember a status, unless a newer one is known (a read right after a change may not show the change yet). */
export function rememberPrStatus(id: string, status: PrStatus): void {
  const previous = known.get(id);
  if (!previous || status.updatedAt >= previous.updatedAt) known.set(id, status);
}

type Loaded = { key: string; error: AppError | null; settled: boolean };

/**
 * Read the state of the PR shown in the detail panel, and what can be done with it. Read again when another row is shown,
 * when the row changes (checks finish without changing its updated time) or leaves the list (e.g. a merge that seemed to
 * have failed went through), and when `reloads` changes. `status` is `null` for issues and until first read.
 * `checking` is whether it is about to be read (again).
 */
export function usePrStatus(
  {
    id,
    updatedAt,
    checks,
    reviewDecision,
    isPullRequest,
  }: Pick<Item, "id" | "updatedAt" | "checks" | "reviewDecision" | "isPullRequest">,
  isListed: boolean,
  reloads: number,
): { status: PrStatus | null; error: AppError | null; checking: boolean } {
  const key = `${id}@${updatedAt}/${checks}/${reviewDecision}/${isListed}#${reloads}`;
  const [loaded, setLoaded] = useState<Loaded>({ key: "", error: null, settled: false });

  useEffect(() => {
    if (!isPullRequest) return;
    let cancelled = false;
    let timer: number;
    const load = (delay: number, rechecks: readonly number[]) => {
      timer = window.setTimeout(async () => {
        const result = await commands.getPrStatus(id);
        if (cancelled) return;
        if (result.status === "error") {
          setLoaded({ key, error: result.error, settled: true });
          return;
        }
        rememberPrStatus(id, result.data);
        const [next, ...rest] = rechecks;
        const again = next !== undefined && isMergeabilityPending(result.data);
        // Always a new object, so what was remembered is shown.
        setLoaded({ key, error: null, settled: !again });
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
    status: isPullRequest ? (known.get(id) ?? null) : null,
    error: current?.error ?? null,
    checking: !current?.settled,
  };
}
