import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { type AppError, commands } from "../bindings";
import { loadErrorMessage } from "../lib/errorMessage";
import { Markdown, followMarkdownLink } from "./Markdown";

const NOTHING = "Nothing to preview";

/** `text` as GitHub will show it. Rendered by GitHub, again when `repository` changes. */
function Preview({
  text,
  repository,
  onOpenUrl,
  onRetry,
}: {
  text: string;
  repository: string | null;
  onOpenUrl: (url: string) => void;
  /** "Try again" was pressed, which removes that button. */
  onRetry: () => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{
    key: string;
    result: { html: string } | { error: AppError };
  } | null>(null);
  const isBlank = text.trim() === "";
  const key = JSON.stringify([attempt, repository, text]);

  useEffect(() => {
    if (isBlank) return;
    let cancelled = false;
    void commands.renderMarkdown(text, repository).then((result) => {
      if (cancelled) return;
      setLoaded({
        key,
        result: result.status === "ok" ? { html: result.data } : { error: result.error },
      });
    });
    return () => {
      cancelled = true;
    };
  }, [isBlank, key, text, repository]);

  const result = loaded?.key === key ? loaded.result : null;
  let content: ReactNode;
  if (isBlank) {
    content = <p className="detail-empty-body">{NOTHING}</p>;
  } else if (!result) {
    content = (
      <p className="picker-note" role="status">
        Loading…
      </p>
    );
  } else if ("error" in result) {
    content = (
      <p className="picker-note error-text" role="alert">
        {loadErrorMessage(result.error)}{" "}
        <button
          type="button"
          className="picker-link"
          onClick={() => {
            onRetry();
            setAttempt((n) => n + 1);
          }}
        >
          Try again
        </button>
      </p>
    );
  } else {
    content = <Markdown html={result.html} empty={NOTHING} />;
  }

  return (
    <div
      className="markdown-preview"
      role="region"
      aria-label="Preview"
      onClick={(event) => {
        // The detail panel around the comment field handles links too, which would open them twice.
        event.stopPropagation();
        followMarkdownLink(event, event.currentTarget, onOpenUrl);
      }}
    >
      {content}
    </div>
  );
}

/** Field for writing Markdown, which can be switched to a preview of how GitHub will show it. */
export function MarkdownField({
  id,
  label,
  ariaLabel,
  placeholder,
  value,
  readOnly,
  repository,
  onChange,
  onKeyDown,
  onOpenUrl,
}: {
  /** ID of the text field. */
  id?: string;
  /** Shown on the left of the Write / Preview switch. */
  label?: ReactNode;
  /** Name of the text field, if it has no `label`. */
  ariaLabel?: string;
  placeholder: string;
  value: string;
  readOnly: boolean;
  /** Repository (`owner/name`) that references like `#123` point to. */
  repository: string | null;
  onChange: (value: string) => void;
  /** Keys pressed in the text field, the switch, or the preview. */
  onKeyDown?: (event: KeyboardEvent) => void;
  onOpenUrl: (url: string) => void;
}) {
  const [previewing, setPreviewing] = useState(false);
  const [lastValue, setLastValue] = useState(value);
  const fieldRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);

  if (value !== lastValue) {
    setLastValue(value);
    // Nothing can be typed in the preview, so the text was sent: start over.
    if (value === "") setPreviewing(false);
  }

  const focusField = () => fieldRef.current?.focus({ preventScroll: true });

  const write = () => {
    // The text field can take the focus only once it is shown.
    flushSync(() => setPreviewing(false));
    textRef.current?.focus({ preventScroll: true });
  };

  return (
    // Focusable, so that keys still reach `onKeyDown` after a click in the preview.
    <div className="markdown-field" ref={fieldRef} tabIndex={-1} onKeyDown={onKeyDown}>
      <div className="markdown-field-bar">
        {label}
        <div className="kind-switch markdown-switch" role="group" aria-label="Write or preview">
          <button
            type="button"
            aria-pressed={!previewing}
            className={previewing ? undefined : "selected"}
            onClick={write}
          >
            Write
          </button>
          <button
            type="button"
            aria-pressed={previewing}
            className={previewing ? "selected" : undefined}
            onClick={(event) => {
              setPreviewing(true);
              // WebKit doesn't focus a clicked button, and the text field is about to be hidden.
              if (document.activeElement !== event.currentTarget) focusField();
            }}
          >
            Preview
          </button>
        </div>
      </div>
      {/* Hidden rather than removed, which keeps the caret and the height it was resized to. */}
      <textarea
        ref={textRef}
        id={id}
        className="new-issue-body"
        aria-label={ariaLabel}
        placeholder={placeholder}
        value={value}
        readOnly={readOnly}
        hidden={previewing}
        onChange={(event) => onChange(event.target.value)}
      />
      {previewing && (
        <Preview text={value} repository={repository} onOpenUrl={onOpenUrl} onRetry={focusField} />
      )}
    </div>
  );
}
