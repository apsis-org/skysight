import { useEffect } from "react";
import type { EditField } from "../bindings";

/** How long "Undo" is offered. Must be shorter than `HOLD` in `src-tauri/src/poller.rs`, which waits for it to disappear. */
const UNDO_MS = 10_000;

/** What was just changed or created. */
export type UndoNotice = {
  message: string;
  /** ID to undo. `null` shows only the message. */
  change: number | null;
  /** The cell that `change` changed. */
  cell?: { itemId: string; field: EditField };
  /** What the message is about, offered to open on GitHub. */
  url?: string;
};

/** Message shown after a change, with a button to undo it or to open it on GitHub. Disappears by itself. */
export function UndoToast({
  notice,
  onUndo,
  onOpenUrl,
  onDismiss,
}: {
  notice: UndoNotice | null;
  onUndo: (change: number) => void;
  onOpenUrl: (url: string) => void;
  onDismiss: () => void;
}) {
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(onDismiss, UNDO_MS);
    return () => clearTimeout(timer);
  }, [notice, onDismiss]);

  const change = notice?.change ?? null;
  const url = notice?.url;
  return (
    <div className="undo-toast" role="status">
      {notice && (
        <>
          <span>{notice.message}</span>
          {change !== null && (
            <button type="button" onClick={() => onUndo(change)}>
              Undo
            </button>
          )}
          {url !== undefined && (
            <button type="button" onClick={() => onOpenUrl(url)}>
              Open on GitHub
            </button>
          )}
        </>
      )}
    </div>
  );
}
