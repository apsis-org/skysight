import { type KeyboardEvent, useLayoutEffect, useRef } from "react";
import type { AppError } from "../bindings";
import { useConfirmation } from "../hooks/useConfirmation";
import { errorMessage, loadErrorMessage } from "../lib/errorMessage";
import { focusDetail } from "../lib/focusTargets";
import { type BodyDraft, type Sending, isBodyChanged } from "../lib/prWork";
import { MarkdownField } from "./MarkdownField";

/**
 * Field for editing the body of the issue or PR in the detail panel, in place of the body. What is typed is kept per
 * issue / PR (`prWork`). If the body was changed on GitHub meanwhile, shows that one and offers to overwrite it.
 */
export function BodyForm({
  repository,
  edit,
  allowed,
  sending,
  error,
  latest,
  latestError,
  onChange,
  onSave,
  onOverwrite,
  onClose,
  onReload,
  onOpenUrl,
}: {
  /** Repository of the issue / PR (`owner/name`). */
  repository: string;
  edit: BodyDraft;
  /** Whether you can edit the body. The form is also shown without it, so that what was typed isn't lost. */
  allowed: boolean;
  /** What is being sent for this issue / PR (including a comment, merge, close or reopen). */
  sending: Sending | null;
  /** Why the body could not be saved. */
  error: AppError | null;
  /** The body on GitHub, read after saving failed. `null` until then. */
  latest: BodyDraft["base"] | null;
  /** Why it could not be read. */
  latestError: AppError | null;
  onChange: (draft: string) => void;
  onSave: () => void;
  /** Save even though the body on GitHub is now `latest`. */
  onOverwrite: (latest: BodyDraft["base"]) => void;
  /** Stop editing, discarding what was typed. */
  onClose: () => void;
  /** Read `latest` again. */
  onReload: () => void;
  /** Open a github.com URL in the browser. */
  onOpenUrl: (url: string) => void;
}) {
  const formRef = useRef<HTMLElement>(null);
  const isChanged = isBodyChanged(edit);
  const isConflicting = error?.kind === "bodyChanged";
  const busy = sending !== null;
  const { confirming, askProps, cancelProps, confirmProps } = useConfirmation<"discard">(
    busy,
    () => isChanged,
  );
  const canSave = allowed && !busy && isChanged && !isConflicting;
  const canOverwrite = allowed && !busy && latest !== null;
  const save = () => {
    if (canSave) onSave();
  };

  // Once saved, the form is removed along with the focus. Keep that in the panel, so its keys still work.
  // The cleanup of a layout effect runs before the elements are removed, unlike that of `useEffect`.
  useLayoutEffect(() => {
    const form = formRef.current;
    return () => {
      if (form?.contains(document.activeElement)) focusDetail();
    };
  }, []);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && event.metaKey) {
      event.preventDefault();
      save();
    } else if (event.key === "Escape") {
      event.preventDefault();
      focusDetail();
    }
  };

  const askDiscard = askProps("discard");
  return (
    <section className="body-form" aria-label="Edit the description" ref={formRef}>
      <MarkdownField
        ariaLabel="Description"
        placeholder="Description (Markdown)"
        value={edit.draft}
        readOnly={sending === "body"}
        repository={repository}
        onOpenUrl={onOpenUrl}
        onChange={onChange}
        onKeyDown={onKeyDown}
      />
      {error && (
        <p className="detail-error" role="alert">
          {errorMessage(error)}
        </p>
      )}
      {isConflicting &&
        (latest ? (
          <>
            <p className="picker-note">
              {latest.body.trim() === ""
                ? "It is now empty on GitHub."
                : "This is what is on GitHub now. Overwriting replaces it with yours."}
            </p>
            {latest.body.trim() !== "" && (
              <textarea
                className="new-issue-body"
                aria-label="Description on GitHub"
                value={latest.body}
                readOnly
                onKeyDown={onKeyDown}
              />
            )}
          </>
        ) : latestError ? (
          <p className="picker-note error-text" role="alert">
            {loadErrorMessage(latestError)}{" "}
            <button
              type="button"
              className="picker-link"
              onClick={() => {
                // This button is about to be removed.
                focusDetail();
                onReload();
              }}
            >
              Try again
            </button>
          </p>
        ) : (
          <p className="picker-note" role="status">
            Loading what is on GitHub now…
          </p>
        ))}
      {confirming ? (
        <div className="body-form-row" role="group" aria-label="Confirm discarding">
          <span className="pr-actions-question">Discard your changes?</span>
          <button type="button" className="picker-button" {...cancelProps}>
            Keep editing
          </button>
          <button
            type="button"
            className="picker-button danger"
            {...confirmProps(true, async () => onClose())}
          >
            Discard
          </button>
        </div>
      ) : (
        <div className="body-form-row">
          <button
            type="button"
            className="picker-button"
            {...askDiscard}
            onClick={() => {
              if (isChanged) askDiscard.onClick();
              else if (!busy) onClose();
            }}
          >
            Cancel
          </button>
          {/*
           * Not `disabled`, which would take the focus away while saving. With keys, so that Overwrite doesn't take over the
           * focus from Save: pressing Enter once more would overwrite before the one on GitHub was looked at.
           */}
          {isConflicting ? (
            <button
              key="overwrite"
              type="button"
              className="picker-button danger"
              aria-disabled={!canOverwrite}
              onClick={() => {
                if (!canOverwrite) return;
                // This button is about to be removed.
                focusDetail();
                onOverwrite(latest);
              }}
            >
              {sending === "body" ? "Saving…" : "Overwrite"}
            </button>
          ) : (
            <button
              key="save"
              type="button"
              className="picker-button"
              aria-disabled={!canSave}
              title="Save (⌘Enter)"
              onClick={save}
            >
              {sending === "body" ? "Saving…" : "Save"}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
