import { useId, useState } from "react";
import type {
  AppError,
  CloseReason,
  IssueAction,
  IssueCandidate,
  IssueStatus_Serialize as IssueStatus,
} from "../bindings";
import { useConfirmation } from "../hooks/useConfirmation";
import { errorMessage } from "../lib/errorMessage";
import { CLOSE_REASON_LABEL, closeReason } from "../lib/issueActions";
import type { Sending } from "../lib/prWork";
import { IssueField } from "./IssueField";
import { StatusLoadError } from "./PrActions";

/**
 * Buttons that close or reopen the issue in the detail panel. Those you have no permission for are left out.
 * Closing asks first, along with the reason. Remounted for each issue (`key`).
 */
export function IssueActions({
  id,
  repository,
  status,
  loadError,
  sending,
  error,
  onRun,
  onRecheck,
}: {
  id: string;
  /** Repository of the issue (`owner/name`). */
  repository: string;
  /** `null` until first read. */
  status: IssueStatus | null;
  /** Why the status could not be read. */
  loadError: AppError | null;
  /** What is being sent for this issue (including a comment or the body). */
  sending: Sending | null;
  /** Why the last close or reopen failed. */
  error: AppError | null;
  onRun: (action: IssueAction) => Promise<void>;
  onRecheck: () => void;
}) {
  const labelId = useId();
  const [kind, setKind] = useState<CloseReason["kind"]>("completed");
  /** The issue this one duplicates. Kept while another reason is chosen. */
  const [original, setOriginal] = useState<IssueCandidate | null>(null);
  const busy = sending !== null;
  const { confirming, askProps, cancelProps, confirmProps } = useConfirmation<"close">(
    busy,
    () => status !== null && status.canClose,
  );

  // Start over once it is closed, in case it is reopened and closed again.
  if (status && !status.canClose && (kind !== "completed" || original !== null)) {
    setKind("completed");
    setOriginal(null);
  }

  const failure = loadError && <StatusLoadError error={loadError} onRecheck={onRecheck} />;
  if (!status) return failure && <section className="pr-actions">{failure}</section>;

  const { canClose, canReopen } = status;
  if (!canClose && !canReopen && !failure && !error) return null;
  const reason = closeReason(kind, original);

  return (
    <section className="pr-actions" aria-label="Actions">
      {confirming ? (
        <div className="pr-actions-row" role="group" aria-label="Confirm closing">
          <span className="pr-actions-question">Close this issue as</span>
          <select
            className="pr-actions-method"
            aria-label="Reason"
            value={kind}
            disabled={busy}
            onChange={(event) => setKind(event.target.value as CloseReason["kind"])}
          >
            {Object.entries(CLOSE_REASON_LABEL).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          {kind === "duplicate" && (
            <div className="issue-field">
              <span id={labelId}>of</span>
              <IssueField
                labelId={labelId}
                id={id}
                repository={repository}
                value={original}
                disabled={busy}
                onChange={setOriginal}
              />
            </div>
          )}
          <span className="pr-actions-row">
            <button type="button" className="picker-button" {...cancelProps}>
              Cancel
            </button>
            <button
              type="button"
              className="picker-button danger"
              title={reason ? undefined : "Choose the original issue first"}
              {...confirmProps(reason !== null, async () => {
                if (reason) await onRun({ kind: "close", reason });
              })}
            >
              {sending === "close" ? "Closing…" : "Close issue"}
            </button>
          </span>
        </div>
      ) : (
        (canClose || canReopen) && (
          <div className="pr-actions-row">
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
              <button type="button" className="picker-button" {...askProps("close")}>
                Close issue…
              </button>
            )}
          </div>
        )
      )}
      {failure}
      {error && (
        <p className="detail-error" role="alert">
          {errorMessage(error)}
        </p>
      )}
    </section>
  );
}
