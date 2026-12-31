import { useState } from "react";
import type { AppError, MergeMethod, PrAction, PrStatus_Serialize as PrStatus } from "../bindings";
import { useConfirmation } from "../hooks/useConfirmation";
import { errorMessage, loadErrorMessage } from "../lib/errorMessage";
import {
  MERGE_METHOD_LABEL,
  initialMergeMethod,
  mergeBlocker,
  mergeWarning,
} from "../lib/prActions";
import type { Sending } from "../lib/prWork";
import { StateIcon } from "./Icons";

/** Tells that what can be done with the issue / PR could not be read. */
export function StatusLoadError({ error, onRecheck }: { error: AppError; onRecheck: () => void }) {
  return (
    <p className="pr-actions-note error-text" role="alert">
      {loadErrorMessage(error)}{" "}
      <button type="button" className="picker-link" onClick={onRecheck}>
        Try again
      </button>
    </p>
  );
}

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
  /** What is being sent for this PR (including a comment or the body). */
  sending: Sending | null;
  /** Why the last merge, close or reopen failed. */
  error: AppError | null;
  onRun: (action: PrAction) => Promise<void>;
  onRecheck: () => void;
  onOpenInGitHub: () => void;
}) {
  /** The latest commit when the PR was shown, or that the user has confirmed since. Only this one is merged. */
  const [seenHeadOid, setSeenHeadOid] = useState<string | null>(null);
  /** The method chosen here. `null` until one is. */
  const [chosen, setChosen] = useState<MergeMethod | null>(null);

  const mergeable = status !== null && status.canMerge && status.mergeability === "ready";
  // Updated during render rather than in an effect (React's recommendation).
  if (status && seenHeadOid === null) setSeenHeadOid(status.headOid);
  const hasNewCommits = status !== null && seenHeadOid !== null && status.headOid !== seenHeadOid;
  const canAsk = mergeable && !hasNewCommits;
  const busy = sending !== null;
  const { confirming, focusAskButton, askProps, cancelProps, confirmProps } = useConfirmation<
    "merge" | "close"
  >(busy, (question) => (question === "merge" ? canAsk : status !== null && status.canClose));

  const failure = loadError && <StatusLoadError error={loadError} onRecheck={onRecheck} />;
  if (!status) return failure && <section className="pr-actions">{failure}</section>;

  const { canMerge, canClose, canReopen, mergeability } = status;
  if (!canMerge && !canClose && !canReopen && !failure && !error) return null;

  const method =
    chosen && status.mergeMethods.includes(chosen) ? chosen : initialMergeMethod(status);
  const blocker = canMerge ? mergeBlocker(status, checking) : null;
  const warning = mergeable ? mergeWarning(status) : null;
  const cancelButton = (
    <button type="button" className="picker-button" {...cancelProps}>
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
              {...confirmProps(seenHeadOid !== null, async () => {
                if (seenHeadOid !== null)
                  await onRun({ kind: "merge", method, headOid: seenHeadOid });
              })}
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
              {...confirmProps(true, () => onRun({ kind: "close" }))}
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
                type="button"
                className="picker-button merge"
                disabled={!canAsk}
                aria-describedby={!canAsk ? "pr-merge-blocker" : undefined}
                {...askProps("merge")}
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
                type="button"
                className="picker-button pr-actions-close"
                {...askProps("close")}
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
              focusAskButton("merge");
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
