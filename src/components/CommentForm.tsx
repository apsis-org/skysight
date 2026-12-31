import type { AppError } from "../bindings";
import { errorMessage } from "../lib/errorMessage";
import { focusDetail } from "../lib/focusTargets";
import { type CommentAction, commentAction } from "../lib/prActions";
import { type Sending, updatePrWork } from "../lib/prWork";
import { MarkdownField } from "./MarkdownField";

/** Field for commenting on the issue or PR in the detail panel, below the conversation. What is typed is kept per issue / PR (`prWork`). */
export function CommentForm({
  id,
  repository,
  draft,
  allowed,
  sending,
  error,
  onRun,
  onOpenUrl,
}: {
  /** ID of the issue / PR. */
  id: string;
  /** Repository of the issue / PR (`owner/name`). */
  repository: string;
  draft: string;
  /** Whether you can comment. The field is also shown without it if something was typed, so that it isn't lost. */
  allowed: boolean;
  /** What is being sent for this issue / PR (including a merge, close or reopen, and the body). */
  sending: Sending | null;
  /** Why the last comment failed. */
  error: AppError | null;
  onRun: (action: CommentAction) => Promise<void>;
  /** Open a github.com URL in the browser. */
  onOpenUrl: (url: string) => void;
}) {
  const action = commentAction(draft);
  const canSend = allowed && action !== null && sending === null;
  const send = () => {
    if (canSend) void onRun(action);
  };

  return (
    <section className="comment-form" aria-label="Add a comment">
      <MarkdownField
        ariaLabel="Comment"
        placeholder="Comment (Markdown)"
        value={draft}
        readOnly={sending === "comment"}
        repository={repository}
        onOpenUrl={onOpenUrl}
        onChange={(value) => updatePrWork(id, { draft: value })}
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
