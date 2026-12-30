import type { AppError, PrAction } from "../bindings";
import { errorMessage } from "../lib/errorMessage";
import { focusDetail } from "../lib/focusTargets";
import { commentAction } from "../lib/prActions";
import { updatePrWork } from "../lib/prWork";

/** Field for commenting on the PR in the detail panel, below the conversation. What is typed is kept per PR (`prWork`). */
export function CommentForm({
  id,
  draft,
  allowed,
  sending,
  error,
  onRun,
}: {
  /** ID of the PR. */
  id: string;
  draft: string;
  /** Whether you can comment. The field is also shown without it if something was typed, so that it isn't lost. */
  allowed: boolean;
  /** What is being sent for this PR (including a merge, close or reopen). */
  sending: PrAction["kind"] | null;
  /** Why the last comment failed. */
  error: AppError | null;
  onRun: (action: PrAction) => Promise<void>;
}) {
  const action = commentAction(draft);
  const canSend = allowed && action !== null && sending === null;
  const send = () => {
    if (canSend) void onRun(action);
  };

  return (
    <section className="comment-form" aria-label="Add a comment">
      <textarea
        className="new-issue-body"
        aria-label="Comment"
        placeholder="Comment (Markdown)"
        value={draft}
        readOnly={sending === "comment"}
        onChange={(event) => updatePrWork(id, { draft: event.target.value })}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter" && event.metaKey) {
            event.preventDefault();
            send();
          } else if (event.key === "Escape") {
            event.preventDefault();
            focusDetail();
          }
        }}
      />
      {error && (
        <p className="detail-error" role="alert">
          {errorMessage(error)}
        </p>
      )}
      {/* Not `disabled`, which would take the focus away once the comment is sent. */}
      <button
        type="button"
        className="picker-button"
        aria-disabled={!canSend}
        title="Send (⌘Enter)"
        onClick={send}
      >
        {sending === "comment" ? "Sending…" : "Comment"}
      </button>
    </section>
  );
}
