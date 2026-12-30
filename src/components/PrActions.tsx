import { useEffect, useRef, useState } from "react";
import type { AppError, MergeMethod, PrAction, PrStatus_Serialize as PrStatus } from "../bindings";
import { useLatest } from "../hooks/useLatest";
import { errorMessage, loadErrorMessage } from "../lib/errorMessage";
import { focusDetail } from "../lib/focusTargets";
import {
  MERGE_METHOD_LABEL,
  initialMergeMethod,
  mergeBlocker,
  mergeWarning,
} from "../lib/prActions";
import { StateIcon } from "./Icons";

/**
 * Buttons that merge, close or reopen the PR in the detail panel. Those you have no permission for are left out.
 * Merging and closing ask first: merging can't be undone, and closing is seen by everyone on the PR.
 * Remounted for each PR (`key`).
 */
export function PrActions({
  status,
  loadError,
  checking,
  baseRef,
  sending,
  error,
  onRun,
  onRecheck,
  onOpenInGitHub,
}: {
  /** `null` until first read. */
  status: PrStatus | null;
  /** Why the status could not be read. */
  loadError: AppError | null;
  /** Whether the status is about to be read again. */
  checking: boolean;
  baseRef: string | null;
  /** What is being sent for this PR (including a comment). */
  sending: PrAction["kind"] | null;
  /** Why the last merge, close or reopen failed. */
  error: AppError | null;
  onRun: (action: PrAction) => Promise<void>;
  onRecheck: () => void;
  onOpenInGitHub: () => void;
}) {
  /** What is being asked about. */
  const [asked, setAsked] = useState<"merge" | "close" | null>(null);
  /** The latest commit when the PR was shown, or that the user has confirmed since. Only this one is merged. */
  const [seenHeadOid, setSeenHeadOid] = useState<string | null>(null);
  /** The method chosen here. `null` until one is. */
  const [chosen, setChosen] = useState<MergeMethod | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const mergeRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  const mergeable = status !== null && status.canMerge && status.mergeability === "ready";
  // Updated during render rather than in an effect (React's recommendation).
  if (status && seenHeadOid === null) setSeenHeadOid(status.headOid);
  const hasNewCommits = status !== null && seenHeadOid !== null && status.headOid !== seenHeadOid;
  const canAsk = mergeable && !hasNewCommits;
  const stillPossible = asked === "merge" ? canAsk : status !== null && status.canClose;
  // Ask again rather than bringing the question (and the focus) back once it is possible again.
  if (asked && !stillPossible) setAsked(null);
  const confirming = stillPossible ? asked : null;
  const busy = sending !== null;

  useEffect(() => {
    if (confirming) cancelRef.current?.focus();
  }, [confirming]);

  // The focused button may have been removed or disabled. Keep the focus in the panel, so its keys still work.
  const previous = useRef({ confirming, busy });
  useEffect(() => {
    const ended =
      (previous.current.confirming !== null && confirming === null) ||
      (previous.current.busy && !busy);
    previous.current = { confirming, busy };
    if (ended && document.activeElement === document.body) focusDetail();
  }, [confirming, busy]);

  /** Once it is shown (and enabled) again. */
  const focusMerge = () => setTimeout(() => mergeRef.current?.focus());
  const cancel = useLatest(() => {
    const button = asked === "close" ? closeRef : mergeRef;
    setAsked(null);
    setTimeout(() => button.current?.focus());
  });
  const cancelable = confirming !== null && !busy;
  // Listen on the document, so it works wherever the focus is, and comes before the window-wide Esc (close the panel).
  useEffect(() => {
    if (!cancelable) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      event.preventDefault();
      cancel.current();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [cancelable, cancel]);

  const failure = loadError && (
    <p className="pr-actions-note error-text" role="alert">
      {loadErrorMessage(loadError)}{" "}
      <button type="button" className="picker-link" onClick={onRecheck}>
        Try again
      </button>
    </p>
  );
  if (!status) return failure && <section className="pr-actions">{failure}</section>;

  const { canMerge, canClose, canReopen, mergeability } = status;
  if (!canMerge && !canClose && !canReopen && !failure && !error) return null;

  const method =
    chosen && status.mergeMethods.includes(chosen) ? chosen : initialMergeMethod(status);
  const blocker = canMerge ? mergeBlocker(status, checking) : null;
  const warning = mergeable ? mergeWarning(status) : null;
  const cancelButton = (
    <button
      ref={cancelRef}
      type="button"
      className="picker-button"
      aria-disabled={busy}
      onClick={() => {
        if (!busy) cancel.current();
      }}
    >
      Cancel
    </button>
  );

  return (
    <section className="pr-actions" aria-label="Actions">
      {confirming === "merge" ? (
        <div className="pr-actions-row" role="group" aria-label="Confirm the merge">
          <span className="pr-actions-question">
            Merge into {baseRef ? <code className="detail-ref-name">{baseRef}</code> : "the base"}?
          </span>
          {status.mergeMethods.length > 1 && (
            <select
              className="pr-actions-method"
              aria-label="Merge method"
              value={method}
              disabled={busy}
              onChange={(event) => setChosen(event.target.value as MergeMethod)}
            >
              {status.mergeMethods.map((m) => (
                <option key={m} value={m}>
                  {MERGE_METHOD_LABEL[m]}
                </option>
              ))}
            </select>
          )}
          <span className="pr-actions-row">
            {cancelButton}
            <button
              type="button"
              className="picker-button merge"
              aria-disabled={busy}
              onClick={(event) => {
                // The second click of a double click on the button that asked doesn't confirm.
                if (busy || seenHeadOid === null || event.detail > 1) return;
                void onRun({ kind: "merge", method, headOid: seenHeadOid }).then(() =>
                  setAsked(null),
                );
              }}
            >
              {sending === "merge"
                ? "Merging…"
                : status.mergeMethods.length > 1
                  ? "Merge"
                  : MERGE_METHOD_LABEL[method]}
            </button>
          </span>
        </div>
      ) : confirming === "close" ? (
        <div className="pr-actions-row" role="group" aria-label="Confirm closing">
          <span className="pr-actions-question">Close this PR without merging?</span>
          <span className="pr-actions-row">
            {cancelButton}
            <button
              type="button"
              className="picker-button danger"
              aria-disabled={busy}
              onClick={(event) => {
                if (busy || event.detail > 1) return;
                void onRun({ kind: "close" }).then(() => setAsked(null));
              }}
            >
              {sending === "close" ? "Closing…" : "Close PR"}
            </button>
          </span>
        </div>
      ) : (
        (canMerge || canClose || canReopen) && (
          <div className="pr-actions-row">
            {canMerge && mergeability !== "queue" && (
              <button
                ref={mergeRef}
                type="button"
                className="picker-button merge"
                disabled={!canAsk}
                aria-disabled={busy}
                aria-describedby={!canAsk ? "pr-merge-blocker" : undefined}
                onClick={() => {
                  if (!busy) setAsked("merge");
                }}
              >
                <StateIcon isPullRequest tone="merged" />
                Merge…
              </button>
            )}
            {canReopen && (
              <button
                type="button"
                className="picker-button"
                aria-disabled={busy}
                onClick={() => {
                  if (!busy) void onRun({ kind: "reopen" });
                }}
              >
                {sending === "reopen" ? "Reopening…" : "Reopen"}
              </button>
            )}
            {canClose && (
              <button
                ref={closeRef}
                type="button"
                className="picker-button pr-actions-close"
                aria-disabled={busy}
                onClick={() => {
                  if (!busy) setAsked("close");
                }}
              >
                Close PR…
              </button>
            )}
          </div>
        )
      )}

      {blocker && confirming !== "close" && (
        <p className="pr-actions-note" id="pr-merge-blocker">
          {blocker}
          {(mergeability === "unknown" || mergeability === "blocked") && !checking && (
            <>
              {" "}
              <button type="button" className="picker-link" onClick={onRecheck}>
                Check again
              </button>
            </>
          )}
          {mergeability === "queue" && (
            <>
              {" "}
              <button type="button" className="picker-link" onClick={onOpenInGitHub}>
                Open in GitHub
              </button>
            </>
          )}
        </p>
      )}
      {mergeable && hasNewCommits && confirming !== "close" && (
        <p className="pr-actions-note warning" id="pr-merge-blocker" role="status">
          New commits were pushed after this PR was shown. Review them before merging.{" "}
          <button
            type="button"
            className="picker-link"
            onClick={() => {
              setSeenHeadOid(status.headOid);
              focusMerge();
            }}
          >
            I reviewed them
          </button>
        </p>
      )}
      {warning && confirming !== "close" && <p className="pr-actions-note warning">{warning}</p>}
      {failure}
      {error && (
        <p className="detail-error" role="alert">
          {errorMessage(error)}
        </p>
      )}
    </section>
  );
}
